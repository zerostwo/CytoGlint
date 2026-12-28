//! Acquisition evidence is transient. Neither a project field nor an FCS
//! keyword can turn a high value into a detector saturation flag.
use crate::session::Sample;

#[derive(Clone, Debug)]
pub(crate) struct AcquisitionLimits {
    events: usize,
    columns: Vec<Column>,
}

#[derive(Clone, Debug)]
struct Column {
    measured_range: bool,
    saturated: Option<Vec<u8>>,
}

impl Sample {
    pub(crate) fn saturation_bits(&self, channel: usize) -> Option<&[u8]> {
        let limits = self.acquisition_limits.as_ref()?;
        if limits.events != self.original.events() {
            return None;
        }
        limits.columns.get(channel)?.saturated.as_deref()
    }

    pub(crate) fn has_range(&self, channel: usize) -> bool {
        if let Some(limits) = &self.acquisition_limits {
            return limits.events == self.original.events()
                && limits
                    .columns
                    .get(channel)
                    .is_some_and(|c| c.measured_range);
        }
        // The NCF decoder generates a synthetic plotting range when metadata
        // is absent. Older snapshots do not say which channels used it.
        !self.original.metadata.contains_key("FLOWFORGE_NCF_SD")
    }
}

#[cfg(any(feature = "server-channels", test))]
mod source {
    use super::*;
    use crate::{fcs, model::Dataset, ncf_layout::is_height_name};
    use sha2::{Digest, Sha256};
    use std::sync::Arc;

    const INVALID: &str = "Invalid NCF acquisition flags";

    fn word(bytes: &mut &[u8]) -> Result<usize, String> {
        let (n, tail) = bytes.split_at_checked(4).ok_or(INVALID)?;
        *bytes = tail;
        Ok(u32::from_le_bytes(n.try_into().unwrap()) as usize)
    }

    // Private pipe between flow-review-source and the server computation. The
    // reader stores a bit for every source Height row, including zero flags.
    pub(crate) fn decode(
        bytes: &[u8],
        name: &str,
    ) -> Result<(Dataset, Arc<AcquisitionLimits>), String> {
        let mut rest = bytes.strip_prefix(b"FFNCF68!").ok_or(INVALID)?;
        let size = word(&mut rest)?;
        let (raw, tail) = rest.split_at_checked(size).ok_or(INVALID)?;
        let data = fcs::parse_fcs(raw, name)?;
        rest = tail;
        let events = word(&mut rest)?;
        let n = word(&mut rest)?;
        if data.events() != events
            || n != data.channels.len()
            || ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC"]
                .iter()
                .any(|&k| !data.metadata.contains_key(k))
        {
            return Err(INVALID.into());
        }
        let mut columns = Vec::with_capacity(n);
        for c in &data.channels {
            let (&flags, tail) = rest.split_first().ok_or(INVALID)?;
            if flags & !3 != 0 {
                return Err(INVALID.into());
            }
            rest = tail;
            let saturated = if flags & 2 != 0 {
                if !is_height_name(&c.name) {
                    return Err(INVALID.into());
                }
                let (mask, tail) = rest.split_at_checked(events.div_ceil(8)).ok_or(INVALID)?;
                if events % 8 != 0 && mask.last().is_some_and(|b| b >> (events % 8) != 0) {
                    return Err(INVALID.into());
                }
                rest = tail;
                Some(mask.to_vec())
            } else {
                None
            };
            columns.push(Column {
                measured_range: flags & 1 != 0,
                saturated,
            });
        }
        if !rest.is_empty() {
            return Err(INVALID.into());
        }
        Ok((data, Arc::new(AcquisitionLimits { events, columns })))
    }

    // Reopened saved wells can have an older plot layout. Bind acquisition
    // evidence to the exact ordered source columns before constructing views.
    fn identity(data: &Dataset) -> [u8; 32] {
        let mut hash = Sha256::new();
        for k in ["FLOWFORGE_NCF_SD", "FLOWFORGE_NCF_SC"] {
            let v = data.metadata.get(k).map_or("", String::as_str);
            hash.update((v.len() as u64).to_le_bytes());
            hash.update(v.as_bytes());
        }
        let mut buf = [0u8; 4096];
        for (channel, values) in data.channels.iter().zip(&data.columns) {
            hash.update((channel.name.len() as u64).to_le_bytes());
            hash.update(channel.name.as_bytes());
            hash.update(channel.range.to_le_bytes());
            hash.update((values.len() as u64).to_le_bytes());
            for batch in values.chunks(1024) {
                for (v, b) in batch.iter().zip(buf.chunks_exact_mut(4)) {
                    b.copy_from_slice(&v.to_le_bytes());
                }
                hash.update(&buf[..batch.len() * 4]);
            }
        }
        hash.finalize().into()
    }

    pub(crate) struct Staged {
        digest: [u8; 32],
        limits: Arc<AcquisitionLimits>,
    }
    impl Staged {
        pub(crate) fn new(bytes: &[u8]) -> Result<Self, String> {
            let (data, limits) = decode(bytes, "source")?;
            Ok(Self {
                digest: identity(&data),
                limits,
            })
        }
        pub(crate) fn bind(self, samples: &mut [Sample]) {
            if let [s] = samples {
                if identity(&s.original) == self.digest {
                    s.acquisition_limits = Some(self.limits);
                }
            }
        }
    }
}
#[cfg(any(feature = "server-channels", test))]
pub(crate) use source::{decode, Staged};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        fcs,
        model::{synthetic_demo, Dataset},
        session::Session,
    };

    fn fixture() -> (Dataset, Vec<u8>) {
        let mut input = synthetic_demo(128);
        input.channels[0].name = "D1-H".into();
        input.channels[1].name = "D2-A".into();
        for values in &mut input.columns {
            values.truncate(11);
        }
        input
            .metadata
            .insert("FLOWFORGE_NCF_SD".into(), "37".into());
        input.metadata.insert("FLOWFORGE_NCF_SC".into(), "3".into());
        let bytes = fcs::write_fcs(&input, None).unwrap();
        let mut stream = b"FFNCF68!".to_vec();
        stream.extend((bytes.len() as u32).to_le_bytes());
        stream.extend(&bytes);
        stream.extend(11u32.to_le_bytes());
        stream.extend((input.channels.len() as u32).to_le_bytes());
        stream.extend([3, 0b1000_0001, 4]);
        stream.extend(vec![0; input.channels.len() - 1]);
        (fcs::parse_fcs(&bytes, "test").unwrap(), stream)
    }

    #[test]
    fn source_flags_round_trip_only_with_an_independently_bound_source() {
        let (data, stream) = fixture();
        let mut session = Session::default();
        session.import_fcs_batch(vec![data]).unwrap();
        let serialized = session.export_project().unwrap();
        let mut restored = Session::default();
        restored
            .import_with_source(&serialized, Some(Staged::new(&stream).unwrap()))
            .unwrap();
        let sample = &restored.samples[0];
        assert_eq!(sample.saturation_bits(0), Some([129, 4].as_slice()));
        assert_eq!(sample.saturation_bits(1), None);
        assert!(sample.has_range(0));
        assert!(!sample.has_range(1));
        assert_eq!(restored.export_project().unwrap(), serialized);
        restored.import_project(&serialized).unwrap();
        assert_eq!(restored.samples[0].saturation_bits(0), None);
        assert!(!restored.samples[0].has_range(0));
    }

    #[test]
    fn source_flags_are_not_project_metadata_or_portable_between_wells_or_events() {
        let (data, stream) = fixture();
        let mut session = Session::default();
        session.import_fcs_batch(vec![data]).unwrap();
        for change in 0..6 {
            let mut samples = session.samples.clone();
            let d = &mut samples[0].original;
            match change {
                0 => {
                    d.metadata.insert("FLOWFORGE_NCF_SD".into(), "38".into());
                }
                1 => {
                    d.metadata.insert("FLOWFORGE_NCF_SC".into(), "9".into());
                }
                2 => d.channels[0].name = "D2-H".into(),
                3 => d.channels[0].range += 1.,
                4 => d.columns[0][1] = f32::from_bits(d.columns[0][1].to_bits() ^ 1),
                _ => samples.push(samples[0].clone()),
            }
            Staged::new(&stream).unwrap().bind(&mut samples);
            assert!(samples.iter().all(|s| s.saturation_bits(0).is_none()));
        }
    }

    #[test]
    fn malformed_source_masks_fail_before_publication() {
        let (data, stream) = fixture();
        let index = stream.len() - (data.channels.len() + 2);
        for (pos, value) in [
            (0, b'X'),
            (11, 127),
            (index - 8, 12),
            (index - 4, 0),
            (index, 5),
            (index + 2, 8),
            (index + 3, 3),
        ] {
            let mut bad = stream.clone();
            bad[pos] = value;
            assert!(decode(&bad, "test").is_err());
        }
        for n in [
            0,
            8,
            9,
            11,
            index - 1,
            index,
            index + 1,
            index + 2,
            stream.len() - 1,
        ] {
            assert!(decode(&stream[..n], "test").is_err());
        }
        let mut extra = stream;
        extra.push(0);
        assert!(Staged::new(&extra).is_err());
    }
}
