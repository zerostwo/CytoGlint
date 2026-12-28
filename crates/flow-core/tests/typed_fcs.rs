use flow_core::typed_fcs::{BatchLimits, FcsReader};
use std::{
    cell::Cell,
    io::{Cursor, Read, Seek, SeekFrom},
    rc::Rc,
};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/../../fixtures/typed-fcs/{name}.fcs",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

#[test]
fn source_word_bits_types_order_and_duplicate_labels_survive_bounded_batches() {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../fixtures/typed-fcs/manifest.json")).unwrap();
    for (name, expected) in manifest["cases"].as_object().unwrap() {
        let mut r = FcsReader::open(
            Cursor::new(fixture(name)),
            BatchLimits {
                max_events: 2,
                buffer_bytes: 128,
            },
        )
        .unwrap();
        let count = r.descriptor().channels.len();
        assert_eq!(
            r.descriptor().channels[0].name,
            r.descriptor().channels[1].name
        );
        assert_eq!(r.descriptor().metadata["comment"], "typed | source");
        let mut columns = vec![Vec::new(); count];
        let mut events = 0;
        while let Some(b) = r.next_batch().unwrap() {
            assert_eq!(b.first_event, events);
            assert!(b.events().unwrap() <= 2);
            events += b.events().unwrap() as u64;
            for (i, c) in b.columns.iter().enumerate() {
                columns[i].extend_from_slice(c.bytes());
            }
        }
        assert_eq!(events, expected["events"].as_u64().unwrap());
        for (i, c) in columns.iter().enumerate() {
            assert_eq!(
                c.iter().map(|v| format!("{v:02x}")).collect::<String>(),
                expected["expected_le_hex"][i].as_str().unwrap()
            );
        }
        if expected["kind"] == "I" {
            assert!(r
                .descriptor()
                .channels
                .iter()
                .all(|c| c.integer_mask == Some(15)));
        }
    }
}

#[test]
fn budget_truncation_and_unsupported_encoding_fail_without_partial_success() {
    let bytes = fixture("f64-be");
    assert!(FcsReader::open(
        Cursor::new(bytes.clone()),
        BatchLimits {
            max_events: 1,
            buffer_bytes: 31
        }
    )
    .is_err());
    assert!(FcsReader::open(
        Cursor::new(bytes[..bytes.len() - 1].to_vec()),
        BatchLimits::default()
    )
    .is_err());
    let mut chained = bytes.clone();
    let at = chained
        .windows(12)
        .position(|w| w == b"$NEXTDATA|0|")
        .unwrap_or_else(|| {
            chained
                .windows(11)
                .position(|w| w == b"$NEXTDATA|0")
                .unwrap()
        });
    // Locate the numeric byte directly; changing it must reject the whole input.
    let number = at + b"$NEXTDATA|".len();
    chained[number] = b'1';
    assert!(FcsReader::open(Cursor::new(chained), BatchLimits::default()).is_err());
}

struct VirtualFile {
    prefix: Vec<u8>,
    pos: u64,
    len: u64,
    read: Rc<Cell<usize>>,
}
impl Read for VirtualFile {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        let n = (self.len - self.pos).min(out.len() as u64) as usize;
        out[..n].fill(0);
        if self.pos < self.prefix.len() as u64 {
            let copy = n.min(self.prefix.len() - self.pos as usize);
            out[..copy].copy_from_slice(&self.prefix[self.pos as usize..self.pos as usize + copy]);
        }
        self.pos += n as u64;
        self.read.set(self.read.get() + n);
        Ok(n)
    }
}
impl Seek for VirtualFile {
    fn seek(&mut self, seek: SeekFrom) -> std::io::Result<u64> {
        let p = match seek {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(n) => self.len as i128 + n as i128,
            SeekFrom::Current(n) => self.pos as i128 + n as i128,
        };
        if p < 0 || p > u64::MAX as i128 {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        self.pos = p as u64;
        Ok(self.pos)
    }
}

#[test]
fn opening_large_source_does_not_read_data_or_apply_legacy_scalar_cap() {
    let text=b"|$MODE|L|$PAR|1|$TOT|100000001|$DATATYPE|D|$BYTEORD|1,2,3,4|$P1B|64|$P1R|262144|$P1N|X|$BEGINDATA|512|$ENDDATA|800000519|";
    let mut prefix = vec![b' '; 58];
    prefix[..6].copy_from_slice(b"FCS3.1");
    for (at, n) in [(10, 58), (18, 57 + text.len()), (26, 0), (34, 0)] {
        prefix[at..at + 8].copy_from_slice(format!("{n:>8}").as_bytes());
    }
    prefix.extend_from_slice(text);
    let counter = Rc::new(Cell::new(0));
    let file = VirtualFile {
        prefix,
        pos: 0,
        len: 800000520,
        read: counter.clone(),
    };
    let mut reader = FcsReader::open(
        file,
        BatchLimits {
            max_events: 1_000_000,
            buffer_bytes: 64,
        },
    )
    .unwrap();
    assert_eq!(reader.descriptor().events, 100000001);
    assert_eq!(counter.get(), 58 + text.len());
    assert_eq!(reader.batch_events(), 4);
    assert_eq!(reader.next_batch().unwrap().unwrap().events().unwrap(), 4);
    assert_eq!(counter.get(), 58 + text.len() + 32);
}
