use crate::Result;
use arrow_array::*;
use arrow_ipc::{reader::FileReader, writer::FileWriter};
use arrow_schema::{DataType, Field, Schema};
use flow_core::typed_events::{ColumnBlock, ScalarType};
use std::{collections::HashMap, io::Cursor, sync::Arc};

pub(crate) const MAX_RAW: usize = 8 * 1024 * 1024;
pub(crate) const MAX_IPC: usize = MAX_RAW + MAX_RAW / 8 + 65536;

// Check allocation-relevant IPC lengths and reject compression/dictionaries
// before FileReader allocates bodies. Only our one-column primitive profile is
// accepted, even if an attacker recomputes the outer non-authenticating hash.
fn preflight(bytes: &[u8], count: usize, width: usize) -> Result<()> {
    if bytes.len() < 18 || !bytes.starts_with(b"ARROW1") || !bytes.ends_with(b"ARROW1") {
        return Err("Invalid IPC file marker".into());
    }
    let footer_len = i32::from_le_bytes(bytes[bytes.len() - 10..bytes.len() - 6].try_into()?);
    if !(1..=65536).contains(&footer_len) {
        return Err("IPC footer exceeds profile".into());
    }
    let footer_start = bytes
        .len()
        .checked_sub(10 + footer_len as usize)
        .ok_or("Invalid IPC footer length")?;
    let footer = arrow_ipc::root_as_footer(&bytes[footer_start..bytes.len() - 10])
        .map_err(|e| e.to_string())?;
    if footer.dictionaries().is_some_and(|v| !v.is_empty()) {
        return Err("IPC dictionaries unsupported".into());
    }
    let batches = footer
        .recordBatches()
        .ok_or("Missing IPC block directory")?;
    if batches.len() != 1 {
        return Err("IPC profile requires one batch".into());
    }
    let block = batches.get(0);
    let at = usize::try_from(block.offset())?;
    let metadata = usize::try_from(block.metaDataLength())?;
    let body = usize::try_from(block.bodyLength())?;
    let metadata_end = at.checked_add(metadata).ok_or("IPC block overflow")?;
    let body_end = metadata_end.checked_add(body).ok_or("IPC body overflow")?;
    if metadata > 65536
        || body > MAX_RAW + MAX_RAW / 8 + 128
        || at < 8
        || body_end > footer_start
        || metadata < 8
    {
        return Err("IPC block outside profile bounds".into());
    }
    let message_bytes = &bytes[at..metadata_end];
    let prefix = if message_bytes.starts_with(&[255; 4]) {
        8
    } else {
        4
    };
    let message =
        arrow_ipc::root_as_message(&message_bytes[prefix..]).map_err(|e| e.to_string())?;
    if message.bodyLength() != body as i64 {
        return Err("IPC body length mismatch".into());
    }
    let batch = message
        .header_as_record_batch()
        .ok_or("Not an IPC record batch")?;
    if batch.compression().is_some() || batch.length() != count as i64 {
        return Err("Unsupported IPC compression or row count".into());
    }
    let nodes = batch.nodes().ok_or("Missing IPC nodes")?;
    let buffers = batch.buffers().ok_or("Missing IPC buffers")?;
    if nodes.len() != 1
        || nodes.get(0).length() != count as i64
        || nodes.get(0).null_count() != 0
        || buffers.len() != 2
    {
        return Err("IPC node profile mismatch".into());
    }
    for buffer in buffers.iter() {
        let start = usize::try_from(buffer.offset())?;
        let len = usize::try_from(buffer.length())?;
        if start.checked_add(len).is_none_or(|n| n > body) {
            return Err("IPC buffer outside body".into());
        }
    }
    let validity = buffers.get(0);
    let validity_len = usize::try_from(validity.length())?;
    if (validity_len != 0 && validity_len != count.div_ceil(8))
        || buffers.get(1).length() != count.checked_mul(width).ok_or("IPC word overflow")? as i64
    {
        return Err("IPC primitive buffer size mismatch".into());
    }
    if validity_len != 0 {
        let start = metadata_end + usize::try_from(validity.offset())?;
        let bits = &bytes[start..start + validity_len];
        if bits[..count / 8].iter().any(|b| *b != 255)
            || (!count.is_multiple_of(8)
                && bits[count / 8] & ((1 << (count % 8)) - 1) != ((1 << (count % 8)) - 1))
        {
            return Err("Null source values are unsupported".into());
        }
    }
    Ok(())
}

fn arrow_type(t: ScalarType) -> DataType {
    match t {
        ScalarType::U8 => DataType::UInt8,
        ScalarType::U16 => DataType::UInt16,
        ScalarType::U32 => DataType::UInt32,
        ScalarType::U64 => DataType::UInt64,
        ScalarType::I32 => DataType::Int32,
        ScalarType::I64 => DataType::Int64,
        ScalarType::F32 => DataType::Float32,
        ScalarType::F64 => DataType::Float64,
    }
}

pub(crate) fn identity(
    stream: &str,
    channel: usize,
    first: u64,
    count: usize,
) -> HashMap<String, String> {
    [
        ("flowforge.stream", stream.to_owned()),
        ("flowforge.channel", channel.to_string()),
        ("flowforge.first_event", first.to_string()),
        ("flowforge.event_count", count.to_string()),
    ]
    .into_iter()
    .map(|(k, v)| (k.into(), v))
    .collect()
}

pub(crate) fn encode(block: &ColumnBlock, meta: HashMap<String, String>) -> Result<Vec<u8>> {
    if block.bytes().len() > MAX_RAW || block.is_empty() {
        return Err("Invalid chunk byte budget".into());
    }
    macro_rules! array {
        ($array:ty,$number:ty) => {
            Arc::new(<$array>::from_iter_values(
                block
                    .bytes()
                    .chunks_exact(std::mem::size_of::<$number>())
                    .map(|b| <$number>::from_le_bytes(b.try_into().unwrap())),
            )) as ArrayRef
        };
    }
    let a = match block.dtype() {
        ScalarType::U8 => array!(UInt8Array, u8),
        ScalarType::U16 => array!(UInt16Array, u16),
        ScalarType::U32 => array!(UInt32Array, u32),
        ScalarType::U64 => array!(UInt64Array, u64),
        ScalarType::I32 => array!(Int32Array, i32),
        ScalarType::I64 => array!(Int64Array, i64),
        ScalarType::F32 => array!(Float32Array, f32),
        ScalarType::F64 => array!(Float64Array, f64),
    };
    let schema = Arc::new(Schema::new_with_metadata(
        vec![Field::new("source_word", arrow_type(block.dtype()), false)],
        meta,
    ));
    let batch = RecordBatch::try_new(schema.clone(), vec![a])?;
    let mut output = Vec::new();
    {
        let mut writer = FileWriter::try_new(&mut output, &schema)?;
        writer.write(&batch)?;
        writer.finish()?;
    }
    if output.len() > MAX_IPC {
        return Err("Encoded chunk exceeds byte budget".into());
    }
    Ok(output)
}

pub(crate) fn decode(
    bytes: Vec<u8>,
    dtype: ScalarType,
    meta: HashMap<String, String>,
    count: usize,
) -> Result<ColumnBlock> {
    if bytes.len() > MAX_IPC || count.checked_mul(dtype.width()).is_none_or(|n| n > MAX_RAW) {
        return Err("Chunk exceeds decoding budget".into());
    }
    preflight(&bytes, count, dtype.width())?;
    let mut reader = FileReader::try_new(Cursor::new(bytes), None)?;
    let schema = reader.schema();
    if schema.metadata() != &meta
        || schema.fields().len() != 1
        || schema.field(0).data_type() != &arrow_type(dtype)
        || schema.field(0).is_nullable()
        || schema.field(0).name() != "source_word"
        || reader.num_batches() != 1
    {
        return Err("IPC schema, identity or batch count mismatch".into());
    }
    let batch = reader.next().ok_or("Missing IPC batch")??;
    if batch.num_rows() != count || batch.column(0).null_count() != 0 {
        return Err("IPC row count/null mismatch".into());
    }
    let mut raw = Vec::with_capacity(count * dtype.width());
    macro_rules! values {
        ($array:ty) => {
            for value in batch
                .column(0)
                .as_any()
                .downcast_ref::<$array>()
                .ok_or("IPC type mismatch")?
                .values()
                .iter()
            {
                raw.extend_from_slice(&value.to_le_bytes());
            }
        };
    }
    match dtype {
        ScalarType::U8 => values!(UInt8Array),
        ScalarType::U16 => values!(UInt16Array),
        ScalarType::U32 => values!(UInt32Array),
        ScalarType::U64 => values!(UInt64Array),
        ScalarType::I32 => values!(Int32Array),
        ScalarType::I64 => values!(Int64Array),
        ScalarType::F32 => values!(Float32Array),
        ScalarType::F64 => values!(Float64Array),
    }
    Ok(ColumnBlock::new(dtype, raw)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_words_preserve_nan_payloads_and_signed_integer_extremes() {
        for (dtype, words) in [
            (
                ScalarType::F64,
                vec![0x7ff0123456789abc_u64, 0x8000000000000000, 1],
            ),
            (
                ScalarType::I64,
                vec![0x8000000000000000, u64::MAX, 0x7fffffffffffffff],
            ),
            (ScalarType::U64, vec![u64::MAX, 9007199254740993, 1]),
        ] {
            let raw = ColumnBlock::new(dtype, words.iter().flat_map(|v| v.to_le_bytes()).collect())
                .unwrap();
            let meta = identity("stream", 2, 7, 3);
            let payload = encode(&raw, meta.clone()).unwrap();
            assert_eq!(decode(payload.clone(), dtype, meta, 3).unwrap(), raw);
            assert!(decode(payload, dtype, identity("other-stream", 2, 7, 3), 3).is_err());
        }
    }

    #[test]
    fn forged_ipc_allocation_lengths_fail_before_body_reading() {
        let raw = ColumnBlock::new(ScalarType::F64, vec![0; 24]).unwrap();
        let meta = identity("stream", 0, 0, 3);
        let bytes = encode(&raw, meta.clone()).unwrap();
        let footer_len =
            i32::from_le_bytes(bytes[bytes.len() - 10..bytes.len() - 6].try_into().unwrap())
                as usize;
        let start = bytes.len() - 10 - footer_len;
        let footer = arrow_ipc::root_as_footer(&bytes[start..bytes.len() - 10]).unwrap();
        let block = footer.recordBatches().unwrap().get(0).0;
        let at = start + bytes[start..].windows(24).position(|b| b == block).unwrap();
        let mut forged = bytes.clone();
        forged[at + 16..at + 24].copy_from_slice(&i64::MAX.to_le_bytes());
        assert!(decode(forged, raw.dtype(), meta.clone(), 3)
            .unwrap_err()
            .to_string()
            .contains("profile bounds"));
        let mut oversized_footer = bytes.clone();
        let len = oversized_footer.len();
        oversized_footer[len - 10..len - 6].copy_from_slice(&i32::MAX.to_le_bytes());
        assert!(decode(oversized_footer, raw.dtype(), meta.clone(), 3).is_err());
        // Corrupting bounded metadata/body must return a result, never panic.
        for i in (0..bytes.len()).step_by(13) {
            let mut corrupted = bytes.clone();
            corrupted[i] ^= 255;
            assert!(
                std::panic::catch_unwind(|| decode(corrupted, raw.dtype(), meta.clone(), 3))
                    .is_ok()
            );
        }
    }
}
