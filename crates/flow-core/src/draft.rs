//! Autosave and large library revisions store the event columns separately
//! from the changing analysis. This codec is scoped to one synchronous serde
//! call. Ordinary projects never emit or accept references into a draft.
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, collections::BTreeMap};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Block {
    offset: usize,
    lengths: Vec<usize>,
}

struct Reader {
    data: Vec<u8>,
    used: BTreeMap<usize, usize>,
    remaining: usize,
}

thread_local! {
    static OUTPUT: RefCell<Option<Vec<u8>>> = const { RefCell::new(None) };
    static INPUT: RefCell<Option<Reader>> = const { RefCell::new(None) };
}

struct Reset;
impl Drop for Reset {
    fn drop(&mut self) {
        OUTPUT.take();
        INPUT.take();
    }
}

pub(crate) fn export(
    serialize: impl FnOnce() -> Result<String, String>,
) -> Result<Vec<u8>, String> {
    let _reset = Reset;
    OUTPUT.set(Some(Vec::new()));
    let text = serialize()?;
    let len = u32::try_from(text.len()).map_err(|_| "Draft too large")?;
    let mut bytes = OUTPUT.take().unwrap();
    bytes
        .try_reserve_exact(text.len() + 4)
        .map_err(|_| "Draft too large")?;
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend_from_slice(&len.to_le_bytes());
    Ok(bytes)
}

pub(crate) fn write(columns: &[Vec<f32>]) -> Option<Block> {
    OUTPUT.with_borrow_mut(|out| {
        let bytes = out.as_mut()?;
        let block = Block {
            offset: bytes.len(),
            lengths: columns.iter().map(Vec::len).collect(),
        };
        // Leave room for the header of a typical single-well revision.
        // Doubling a full 400 MB buffer for a few KB of JSON can exhaust
        // the engine even when the acquisition itself fits comfortably.
        let size = columns.iter().map(|c| c.len() * 4).sum::<usize>();
        if bytes.is_empty() {
            bytes.reserve_exact(size + 64 * 1024);
        } else {
            bytes.reserve(size);
        }
        for column in columns {
            for value in column {
                bytes.extend_from_slice(&value.to_le_bytes());
            }
        }
        Some(block)
    })
}

/// The server already inflated and verified the complete frame in WASM
/// memory. Keep that allocation for the columns and copy only the JSON.
#[cfg(any(feature = "server-channels", test))]
pub(crate) fn unpack(mut frame: Vec<u8>) -> Result<(String, Vec<u8>), String> {
    const INVALID: &str = "Invalid event frame";
    if !frame.ends_with(b"FFREV001") {
        return Err(INVALID.into());
    }
    frame.truncate(frame.len() - 8);
    let end = frame.len().checked_sub(4).ok_or(INVALID)?;
    let length = u32::from_le_bytes(frame[end..].try_into().unwrap()) as usize;
    let start = end.checked_sub(length).ok_or(INVALID)?;
    if start == 0 || start % 4 != 0 || length == 0 {
        return Err(INVALID.into());
    }
    let text = std::str::from_utf8(&frame[start..end])
        .map_err(|_| INVALID)?
        .to_owned();
    frame.truncate(start);
    Ok((text, frame))
}

pub(crate) fn writing() -> bool {
    OUTPUT.with_borrow(Option::is_some)
}

pub(crate) fn import<T>(
    data: Vec<u8>,
    load: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _reset = Reset;
    INPUT.set(Some(Reader {
        remaining: data.len(),
        data,
        used: BTreeMap::new(),
    }));
    let result = load()?;
    if INPUT.take().unwrap().remaining != 0 {
        return Err("Unexpected event data in draft".into());
    }
    Ok(result)
}

pub(crate) fn reading() -> bool {
    INPUT.with_borrow(Option::is_some)
}

pub(crate) fn read(block: Block) -> Option<Vec<Vec<f32>>> {
    INPUT.with_borrow_mut(|input| {
        let r = input.as_mut()?;
        let start = block.offset;
        let count = block
            .lengths
            .iter()
            .try_fold(0usize, |n, &len| n.checked_add(len))?;
        let size = count.checked_mul(4)?;
        let end = start.checked_add(size)?;
        let bytes = r.data.get(start..end)?;
        if block.lengths.len() > super::model::MAX_CHANNELS || count > super::model::MAX_VALUES {
            return None;
        }
        if size > 0 {
            // serde may read datasets in a different field order. Require exact
            // coverage without allowing one small block to be replayed.
            if r.used
                .range(..end)
                .next_back()
                .is_some_and(|(_, &last)| last > start)
            {
                return None;
            }
            r.used.insert(start, end);
            r.remaining -= size;
        }
        let mut values = bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()));
        Some(
            block
                .lengths
                .into_iter()
                .map(|len| values.by_ref().take(len).collect())
                .collect(),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Dataset;
    #[test]
    fn scoped_round_trip() {
        let dataset = Dataset {
            columns: vec![vec![-0., f32::INFINITY, f32::from_bits(0x7fa01234)], vec![]],
            channels: vec![],
            name: "test".into(),
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        };
        let encode = || serde_json::to_string(&dataset).map_err(|e| e.to_string());
        let expected = encode().unwrap();
        let bytes = export(encode).unwrap();
        assert!(unpack(bytes.clone()).is_err());
        let mut revision = bytes.clone();
        revision.extend_from_slice(b"FFREV001");
        let (json, words) = unpack(revision.clone()).unwrap();
        assert_eq!(words, bytes[..12]);
        assert_eq!(json.as_bytes(), &bytes[12..bytes.len() - 4]);
        let footer = revision.len() - 12;
        revision[footer..footer + 4].fill(0xff);
        assert!(unpack(revision).is_err());
        let head = std::str::from_utf8(&bytes[12..bytes.len() - 4]).unwrap();
        let decode = || serde_json::from_str::<Dataset>(head).map_err(|e| e.to_string());
        assert!(decode().is_err());
        assert!(import(bytes[..8].to_vec(), decode).is_err());
        assert!(import(bytes[..16].to_vec(), decode).is_err());
        assert!(import(bytes[..12].to_vec(), || {
            decode()?;
            decode()
        })
        .is_err());
        let loaded = import(bytes[..12].to_vec(), decode).unwrap();
        assert_eq!(serde_json::to_string(&loaded).unwrap(), expected);
        assert!(export(|| Err("cancel".into())).is_err());
        assert_eq!(encode().unwrap(), expected);
        assert!(decode().is_err());
    }
}
