//! Bounded sequential FCS source-word reader for native project conversion.
//! This deliberately does not pass through Dataset's f32 interpretation.
use crate::fcs::{get, parse_text, required};
use crate::typed_events::{ColumnBlock, EventBatch, ScalarType};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom};

const MAX_TEXT: u64 = 16 * 1024 * 1024;
const MAX_CHANNELS: usize = 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceChannel {
    pub source_index: usize,
    pub name: String,
    pub label: String,
    pub dtype: ScalarType,
    pub storage_bits: usize,
    pub range: f64,
    /// Interpretation metadata only; the source words are NOT masked.
    pub integer_mask: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FcsDescriptor {
    pub version: String,
    pub events: u64,
    pub source_bytes: u64,
    pub data_start: u64,
    pub data_end: u64,
    pub little_endian: bool,
    pub channels: Vec<SourceChannel>,
    pub metadata: BTreeMap<String, String>,
}

/// The budget covers input + transposed source-word buffers, not process RSS.
/// Downstream encoders must reserve their own bounded working space.
#[derive(Clone, Copy, Debug)]
pub struct BatchLimits {
    pub max_events: usize,
    pub buffer_bytes: usize,
}
impl Default for BatchLimits {
    fn default() -> Self {
        Self {
            max_events: 65_536,
            buffer_bytes: 32 * 1024 * 1024,
        }
    }
}

pub struct FcsReader<R> {
    reader: R,
    descriptor: FcsDescriptor,
    header: [u8; 58],
    text: Vec<u8>,
    row_bytes: usize,
    next: u64,
    batch_events: usize,
}

fn uint(text: &str, key: &str) -> Result<u64, String> {
    text.trim()
        .parse()
        .map_err(|_| format!("Invalid nonnegative integer in {key}"))
}
fn offset(header: &[u8], at: usize) -> Result<u64, String> {
    let s = std::str::from_utf8(&header[at..at + 8]).map_err(|_| "Non-ASCII FCS offset")?;
    if s.trim().is_empty() {
        Ok(0)
    } else {
        uint(s, "HEADER offset")
    }
}
fn resolved(
    header: &[u8],
    at: usize,
    meta: &BTreeMap<String, String>,
    key: &str,
) -> Result<u64, String> {
    let h = offset(header, at)?;
    let t = get(meta, key)
        .map(|s| uint(s, key))
        .transpose()?
        .unwrap_or(0);
    if h != 0 && t != 0 && h != t {
        return Err(format!("HEADER/TEXT disagreement for {key}"));
    }
    Ok(if h != 0 { h } else { t })
}

impl<R: Read + Seek> FcsReader<R> {
    pub fn open(mut reader: R, limits: BatchLimits) -> Result<Self, String> {
        let size = reader.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
        reader.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let mut header = [0; 58];
        reader
            .read_exact(&mut header)
            .map_err(|_| "FCS header is truncated")?;
        if !matches!(&header[..6], b"FCS2.0" | b"FCS3.0" | b"FCS3.1") {
            return Err("Expected FCS2.0, FCS3.0 or FCS3.1".into());
        }
        let start = offset(&header, 10)?;
        let end = offset(&header, 18)?;
        let text_len = end
            .checked_sub(start)
            .and_then(|n| n.checked_add(1))
            .ok_or("Invalid TEXT interval")?;
        if start < 58 || end >= size || text_len > MAX_TEXT {
            return Err("Invalid or oversized TEXT segment".into());
        }
        reader
            .seek(SeekFrom::Start(start))
            .map_err(|e| e.to_string())?;
        let mut text = vec![0; text_len as usize];
        reader.read_exact(&mut text).map_err(|e| e.to_string())?;
        let meta = parse_text(&text)?;
        if required(&meta, "$MODE")? != "L" {
            return Err("Only list mode is supported".into());
        }
        for key in ["$NEXTDATA", "$BEGINSTEXT", "$ENDSTEXT"] {
            if get(&meta, key)
                .map(|s| uint(s, key))
                .transpose()?
                .unwrap_or(0)
                != 0
            {
                return Err(format!(
                    "Unsupported nonzero {key}; no partial dataset import"
                ));
            }
        }
        if get(&meta, "$UNICODE").is_some() {
            return Err("Legacy $UNICODE is unsupported".into());
        }
        let count = uint(required(&meta, "$PAR")?, "$PAR")?;
        if count == 0 || count > MAX_CHANNELS as u64 {
            return Err("Unsupported channel count".into());
        }
        let events = uint(required(&meta, "$TOT")?, "$TOT")?;
        if events > i64::MAX as u64 {
            return Err("Event count exceeds project ordinal range".into());
        }
        let kind = required(&meta, "$DATATYPE")?;
        let little = match required(&meta, "$BYTEORD")?.replace(' ', "").as_str() {
            "1" | "1,2" | "1,2,3,4" | "1,2,3,4,5,6,7,8" => true,
            "2,1" | "4,3,2,1" | "8,7,6,5,4,3,2,1" => false,
            _ => return Err("Unsupported byte permutation".into()),
        };
        let mut channels = Vec::with_capacity(count as usize);
        for p in 1..=count {
            if get(&meta, &format!("$P{p}DATATYPE")).is_some_and(|s| s != kind) {
                return Err("Mixed DATA types unsupported".into());
            }
            let bits = uint(required(&meta, &format!("$P{p}B"))?, "parameter bits")?;
            let dtype = match (kind, bits) {
                ("F", 32) => ScalarType::F32,
                ("D", 64) => ScalarType::F64,
                ("I", 8) => ScalarType::U8,
                ("I", 16) => ScalarType::U16,
                ("I", 24 | 32) => ScalarType::U32,
                _ => return Err(format!("Unsupported DATA type/width {kind}/{bits}")),
            };
            let range: f64 = required(&meta, &format!("$P{p}R"))?
                .parse()
                .map_err(|_| "Invalid parameter range")?;
            if !range.is_finite() || range <= 0. {
                return Err("Invalid parameter range".into());
            }
            let integer_mask = if kind == "I" {
                if range.fract() != 0. || range > 2_f64.powi(bits as i32) {
                    return Err("Integer range exceeds storage width".into());
                }
                let significant = range.log2().ceil() as u32;
                Some(if significant == 32 {
                    u32::MAX
                } else {
                    (1_u32 << significant) - 1
                })
            } else {
                None
            };
            channels.push(SourceChannel {
                source_index: p as usize - 1,
                name: required(&meta, &format!("$P{p}N"))?.into(),
                label: get(&meta, &format!("$P{p}S")).unwrap_or("").into(),
                dtype,
                storage_bits: bits as usize,
                range,
                integer_mask,
            });
        }
        let data_start = resolved(&header, 26, &meta, "$BEGINDATA")?;
        let data_end = resolved(&header, 34, &meta, "$ENDDATA")?;
        let row_bytes = channels.iter().map(|c| c.storage_bits / 8).sum::<usize>();
        let decoded_row = channels.iter().map(|c| c.dtype.width()).sum::<usize>();
        let needed = events
            .checked_mul(row_bytes as u64)
            .ok_or("DATA size overflow")?;
        if needed > 0 {
            if data_start <= end
                || data_end >= size
                || data_end
                    .checked_sub(data_start)
                    .and_then(|n| n.checked_add(1))
                    .is_none_or(|n| n < needed)
            {
                return Err("Invalid, overlapping or truncated DATA".into());
            }
        } else if !((data_start == 0 && data_end == 0)
            || (data_start > end
                && data_start <= size
                && data_end.checked_add(1) == Some(data_start)))
        {
            return Err("Invalid empty DATA interval".into());
        }
        let batch_events = limits
            .max_events
            .min(limits.buffer_bytes / (row_bytes + decoded_row));
        if batch_events == 0 {
            return Err("Batch budget cannot hold one complete event".into());
        }
        let descriptor = FcsDescriptor {
            version: String::from_utf8_lossy(&header[..6]).into(),
            events,
            source_bytes: size,
            data_start,
            data_end,
            little_endian: little,
            channels,
            metadata: meta,
        };
        reader
            .seek(SeekFrom::Start(data_start))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            reader,
            descriptor,
            header,
            text,
            row_bytes,
            next: 0,
            batch_events,
        })
    }
    pub fn descriptor(&self) -> &FcsDescriptor {
        &self.descriptor
    }
    pub fn source_header(&self) -> &[u8] {
        &self.header
    }
    pub fn source_text(&self) -> &[u8] {
        &self.text
    }
    pub fn batch_events(&self) -> usize {
        self.batch_events
    }

    pub fn next_batch(&mut self) -> Result<Option<EventBatch>, String> {
        let remaining = self.descriptor.events - self.next;
        if remaining == 0 {
            return Ok(None);
        }
        let count = remaining.min(self.batch_events as u64) as usize;
        let mut input = vec![0; count * self.row_bytes];
        self.reader
            .read_exact(&mut input)
            .map_err(|e| format!("Truncated event batch: {e}"))?;
        let mut columns: Vec<Vec<u8>> = self
            .descriptor
            .channels
            .iter()
            .map(|c| Vec::with_capacity(count * c.dtype.width()))
            .collect();
        for row in input.chunks_exact(self.row_bytes) {
            let mut at = 0;
            for (c, bytes) in self.descriptor.channels.iter().zip(&mut columns) {
                let width = c.storage_bits / 8;
                let word = &row[at..at + width];
                if self.descriptor.little_endian {
                    bytes.extend_from_slice(word);
                } else {
                    bytes.extend(word.iter().rev());
                }
                if width == 3 {
                    bytes.push(0);
                }
                at += width;
            }
        }
        let batch = EventBatch {
            first_event: self.next,
            columns: columns
                .into_iter()
                .zip(&self.descriptor.channels)
                .map(|(b, c)| ColumnBlock::new(c.dtype, b))
                .collect::<Result<_, _>>()?,
        };
        self.next += count as u64;
        Ok(Some(batch))
    }
}
