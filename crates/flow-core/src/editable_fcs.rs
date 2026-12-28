//! Optional FlowForge recovery data in FCS 3.1. Other readers see final DATA.
//! The extension contains only the exported rows and their adjustment settings.
//! Never derive original f32 values by inverting a rounded processed measurement.
use crate::{
    compensation::CompensationState,
    editable_wire, fcs,
    fcs_compensation::{FcsCompensationImport, FcsCompensationStatus, ImportCompensation},
    model::{Channel, Dataset},
    post_gain,
    session::{Sample, Session},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const CARRIER: &str = "FLOWFORGE_EDITABLE";
const INCOMPATIBLE: &str =
    "Editable FCS needs ordinary original channels and a matrix or post gain";
const INVALID: &str = "Invalid editable FCS. Original and final measurements do not agree";
const TOO_LARGE: &str = "Editable FCS is too large";
const MAX_RAW: usize = 128 * 1024 * 1024;
pub(crate) const OPTIONS: &str =
    "Editable FCS requires FCS 3.1, current values and original parameter names";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    // Acquisition ranges in the measurement domain, not the output's suggested display ranges.
    channels: Vec<Channel>,
    gains: Option<Vec<f64>>,
    matrix: Option<Ordinary>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ordinary {
    channels: Vec<usize>,
    matrix: Vec<Vec<f64>>,
}
impl Ordinary {
    fn state(self) -> CompensationState {
        CompensationState {
            method: "compensation".into(),
            channels: self.channels,
            matrix: self.matrix,
            weights: None,
            event_weight_models: None,
            source_channels: None,
            residual_matrix: None,
            residual_full_matrix: false,
            spectral_background: None,
            spectral_bases: None,
        }
    }
}
pub(crate) fn restored(s: &Sample) -> bool {
    s.fcs_compensation_import
        .as_ref()
        .is_some_and(|r| r.keyword == CARRIER && r.status == FcsCompensationStatus::Applied)
}
pub(crate) fn available(s: &Sample) -> bool {
    !s.has_import_basis()
        && !s.is_only_unmixed()
        && !s.legacy_working
        && !s.compensation_control
        && s.ordinary_control.is_none()
        && s.spectral_control.is_none()
        && s.declared_spectral_channels.is_empty()
        && s.original.unavailable_channels.is_empty()
        && s.original.channels == s.ungained_data().channels
        && s.original.events() == s.ungained_data().events()
        && !s.original.metadata.contains_key("FLOWFORGE_NCF_SD")
        && !s.original.metadata.contains_key("FLOWFORGE_INPUT_STAGE")
        && !s.original.metadata.contains_key("FLOWFORGE_PROCESSING")
        && s.compensation_state
            .as_ref()
            .is_none_or(|m| m.method == "compensation")
        && s.working.is_some() == s.compensation_state.is_some()
}

pub(crate) fn write(
    sample: &Sample,
    mask: Option<&[bool]>,
    gains: Option<&[f64]>,
    options: &fcs::Output,
) -> Result<Vec<u8>, String> {
    if !available(sample) || options.aliases || options.legacy {
        return Err(INCOMPATIBLE.into());
    }
    let gains = gains.filter(|g| g.iter().any(|v| *v != 1.));
    let original = &sample.original;
    let rows = mask.map_or_else(|| original.events(), |m| m.iter().filter(|x| **x).count());
    if rows
        .saturating_mul(original.channels.len())
        .saturating_mul(4)
        > MAX_RAW
    {
        return Err(TOO_LARGE.into());
    }
    let matrix = sample.compensation_state.as_ref().map(|m| Ordinary {
        channels: m.channels.clone(),
        matrix: m.matrix.clone(),
    });
    if matrix.is_none() && gains.is_none() {
        return Err(INCOMPATIBLE.into());
    }
    let manifest = Manifest {
        version: 1,
        channels: original.channels.clone(),
        gains: gains.map(|g| g.to_vec()),
        matrix,
    };
    let metadata = match gains {
        Some(g) => post_gain::metadata(sample, g),
        None => [
            (
                "FLOWFORGE_INPUT_STAGE".to_owned(),
                "final_values".to_owned(),
            ),
            ("FLOWFORGE_PROCESSING".to_owned(), "compensation".to_owned()),
        ]
        .into_iter()
        .collect(),
    };
    // Carry only explicit keyword/annotation additions, never arbitrary input metadata.
    for i in 1..=original.channels.len() {
        if let Some(v) = fcs::get(&original.metadata, &format!("$P{i}E")) {
            let numbers = v
                .split(',')
                .map(|x| x.trim().parse::<f64>())
                .collect::<Result<Vec<_>, _>>();
            if !numbers.is_ok_and(|v| v == [0., 0.]) {
                return Err(INCOMPATIBLE.into());
            }
        }
    }
    let output = fcs::write_configured(sample.ungained_data(), mask, &metadata, gains, options)?;
    let manifest = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    editable_wire::pack(output, &manifest, original, mask)
}

struct Restore {
    model: Option<CompensationState>,
    gains: Option<Vec<f64>>,
    expected: [u8; 32],
}
pub(crate) struct Staged {
    pub data: Dataset,
    restore: Option<Box<Restore>>,
}
impl From<Dataset> for Staged {
    fn from(data: Dataset) -> Self {
        Self {
            data,
            restore: None,
        }
    }
}

fn value_hash(data: &Dataset) -> [u8; 32] {
    let mut h = Sha256::new();
    for c in &data.columns {
        for values in c.chunks(1024) {
            let mut block = [0u8; 4096];
            for (dst, v) in block.chunks_exact_mut(4).zip(values) {
                dst.copy_from_slice(&v.to_le_bytes())
            }
            h.update(&block[..values.len() * 4]);
        }
    }
    h.finalize().into()
}

impl Staged {
    pub(crate) fn parse(name: &str, bytes: &[u8]) -> Result<Self, String> {
        let other = editable_wire::unpack(bytes)?;
        let mut data = fcs::parse_fcs(bytes, name)?;
        let Some((spec, raw)) = other else {
            // A third-party rewrite that dropped OTHER cannot claim recovery.
            if data.metadata.keys().any(|k| editable_wire::reserved(k)) {
                return Err("Invalid or damaged editable FCS".into());
            }
            return Ok(data.into());
        };
        if raw.len() > MAX_RAW {
            return Err(TOO_LARGE.into());
        }
        let m: Manifest = serde_json::from_slice(spec).map_err(|_| INVALID)?;
        let n = data.channels.len();
        if m.version != 1
            || m.channels.len() != n
            || data.events() == 0
            || raw.len() != data.events() * n * 4
            || !data
                .channels
                .iter()
                .zip(&m.channels)
                .all(|(a, b)| a.name == b.name && a.label == b.label)
            || m.matrix.is_none() && m.gains.is_none()
            || m.gains.as_ref().is_some_and(|g| {
                g.len() != n
                    || g.iter().all(|v| *v == 1.)
                    || g.iter().any(|v| !v.is_finite() || *v <= 0.)
            })
            || fcs::get(&data.metadata, "FLOWFORGE_INPUT_STAGE") != Some("final_values")
            || fcs::get(&data.metadata, "FLOWFORGE_PROCESSING")
                != Some(if m.gains.is_some() {
                    "post_gain"
                } else {
                    "compensation"
                })
            || fcs::get(&data.metadata, "FLOWFORGE_POST_GAIN")
                .map(|v| serde_json::from_str::<Vec<f64>>(v))
                .transpose()
                .map_err(|_| INVALID)?
                != m.gains
        {
            return Err(INVALID.into());
        }
        let model = m.matrix.map(Ordinary::state);
        if let Some(ref state) = model {
            state.validate(n)?;
        }
        let expected = value_hash(&data);
        data.channels = m.channels;
        // The ordinary parser has already enforced the global dimension limits.
        // Reuse its allocations and restore every original bit in DATA row order.
        for (row, bytes) in raw.chunks_exact(n * 4).enumerate() {
            for (column, chunk) in data.columns.iter_mut().zip(bytes.chunks_exact(4)) {
                column[row] = f32::from_le_bytes(chunk.try_into().unwrap());
            }
        }
        data.metadata.retain(|k, _| {
            let k = crate::fcs_compensation::normalized_key(k);
            !k.starts_with(CARRIER)
                && !matches!(
                    k.as_str(),
                    "FLOWFORGE_PROCESSING"
                        | "FLOWFORGE_INPUT_STAGE"
                        | "FLOWFORGE_POST_GAIN"
                        | "BEGINDATA"
                        | "ENDDATA"
                )
        });
        for (idx, c) in data.channels.iter().enumerate() {
            let p = idx + 1;
            data.metadata.insert(format!("$P{p}R"), c.range.to_string());
            data.metadata.remove(&format!("$P{p}D"));
        }
        data.validate()?;
        Ok(Self {
            data,
            restore: Some(Box::new(Restore {
                model,
                gains: m.gains,
                expected,
            })),
        })
    }
    pub(crate) fn is_editable(&self) -> bool {
        self.restore.is_some()
    }
    // Always called inside Session's append checkpoint. A failed comparison
    // rolls back every staged sample, including earlier files in the batch.
    pub(crate) fn append(
        self,
        session: &mut Session,
        destination: Option<&str>,
    ) -> Result<(), String> {
        let Some(r) = self.restore else {
            let incoming = crate::fcs_compensation::inspect(&self.data);
            return session.add_dataset_at(self.data, Some(incoming), destination);
        };
        let incoming = ImportCompensation {
            report: Some(FcsCompensationImport {
                keyword: CARRIER.into(),
                status: FcsCompensationStatus::Applied,
                message: "Restored the original selected events and editable FlowForge adjustments"
                    .into(),
            }),
            model: r.model,
            ..Default::default()
        };
        session.add_dataset_at(self.data, Some(incoming), destination)?;
        let id = session.samples.last().unwrap().id.clone();
        session.replace_post_gain(&id, r.gains)?;
        let sample = session.samples.last().unwrap();
        if !restored(sample) || !available(sample) || value_hash(sample.data()) != r.expected {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::synthetic_demo;
    use serde_json::{json, Value};
    fn sample() -> (Session, Value) {
        let mut s = Session::default();
        let mut data = synthetic_demo(33);
        data.metadata
            .insert("PrivateName".into(), "never include this".into());
        data.columns[0][1] = -0.;
        let id = s.add_dataset(data).unwrap()["active_id"].clone();
        s.dispatch(
            "compensate",
            json!({"channels":[3,2],"matrix":[[1.,0.037],[0.16,1.]],"method":"compensation"}),
        )
        .unwrap();
        (
            s,
            json!({"sample_id":id,"channel":2,"gains":[1.,1.,1.372,0.991,1.,1.],"gate_id":null,"format":"fcs","editable":true}),
        )
    }
    fn bits(d: &Dataset) -> Vec<Vec<u32>> {
        d.columns
            .iter()
            .map(|col| col.iter().map(|v| v.to_bits()).collect())
            .collect()
    }
    #[test]
    fn ordinary_selected_raw_rows_and_exact_settings_are_recovered() {
        let (s, req) = sample();
        let a = &s.samples[0];
        let original = s.export_project().unwrap();
        let f = s.export_post_gain_events(req.clone()).unwrap();
        assert!(!f.windows(18).any(|v| v == b"never include this"));
        let portable = fcs::parse_fcs(&f, "portable").unwrap();
        assert!(!portable.metadata.contains_key("$SPILLOVER"));
        let mut other = Session::default();
        let view = other.import_fcs("editable.fcs", &f).unwrap();
        assert_eq!(view["samples"][0]["editable_fcs_restored"], true);
        let b = other.active().unwrap();
        assert_eq!(b.compensation_state, a.compensation_state);
        assert_eq!(json!(b.post_gain), req["gains"]);
        assert_eq!(bits(&b.original), bits(&a.original));
        assert_eq!(b.original.channels, a.original.channels);
        assert_eq!(bits(b.data()), bits(&portable));
        let exported = other.export_project().unwrap();
        let mut reopened = Session::default();
        reopened.import_project(&exported).unwrap();
        assert_eq!(bits(reopened.active().unwrap().data()), bits(&portable));
        let sid = reopened.active().unwrap().id.clone();
        reopened.replace_post_gain(&sid, None).unwrap();
        assert_eq!(
            bits(reopened.active().unwrap().data()),
            bits(a.ungained_data())
        );
        for raw in [true, false] {
            let new = if raw {
                reopened.export_raw_events("fcs", false)
            } else {
                reopened.export_events("fcs", false)
            }
            .unwrap();
            assert!(editable_wire::unpack(&new).unwrap().is_none());
        }
        assert_eq!(s.export_project().unwrap(), original);
    }
    #[test]
    fn editable_mask_omits_every_excluded_original_and_includes_negative_zero() {
        let (s, _) = sample();
        let m = (0..33).map(|i| i % 4 == 1).collect::<Vec<_>>();
        let a = &s.samples[0];
        let bytes = write(a, Some(&m), None, &fcs::Output::default()).unwrap();
        let mut other = Session::default();
        other.import_fcs("mask", &bytes).unwrap();
        let restored = &other.samples[0];
        assert!(restored.post_gain.is_none());
        assert_eq!(restored.original.events(), 8);
        for (input, output) in a.original.columns.iter().zip(&restored.original.columns) {
            assert_eq!(
                input
                    .iter()
                    .skip(1)
                    .step_by(4)
                    .map(|v| v.to_bits())
                    .collect::<Vec<_>>(),
                output.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
            );
        }
    }
    #[test]
    fn final_value_mismatch_rejects_whole_batch_even_with_a_valid_container() {
        let (a, request) = sample();
        let f = a.export_post_gain_events(request).unwrap();
        let (manifest, _) = editable_wire::unpack(&f).unwrap().unwrap();
        let mut wrong = a.samples[0].original.clone();
        wrong.columns[3][11] *= 2.;
        let plain=a.export_post_gain_events(json!({"sample_id":a.samples[0].id,"channel":2,"gains":[1.,1.,1.372,0.991,1.,1.],"gate_id":null,"format":"fcs"})).unwrap();
        let modified = editable_wire::pack(plain, manifest, &wrong, None).unwrap();
        let mut target = Session::default();
        target.add_dataset(synthetic_demo(16)).unwrap();
        let before = target.export_project().unwrap();
        let import = target.import_staged(
            vec![
                Staged::parse("good", &f).unwrap(),
                Staged::parse("bad", &modified).unwrap(),
            ],
            true,
        );
        assert_eq!(import.unwrap_err(), INVALID);
        assert_eq!(before, target.export_project().unwrap());
    }
    #[test]
    fn explicit_edits_only_and_selected_data_range_preserved() {
        let (s, _) = sample();
        let mut args = json!({"sample_id":s.samples[0].id,"gate_id":null,"expected_count":33,"format":"fcs31","range":"auto","aliases":false,"raw":false,"editable":true});
        let f = s.export_event_selection(args.clone()).unwrap();
        let mut target = Session::default();
        target
            .import_staged_with_placement(
                vec![Staged::parse("file", &f).unwrap()],
                Some(serde_json::from_value(json!({"paths":[[]]})).unwrap()),
            )
            .unwrap();
        assert_eq!(bits(target.samples[0].data()), bits(s.samples[0].data()));
        assert_eq!(
            target.samples[0].original.channels,
            s.samples[0].original.channels
        );
        assert!(target.samples[0].post_gain.is_none());
        for (key, value) in [
            ("raw", json!(true)),
            ("format", json!("csv")),
            ("format", json!("fcs30")),
            ("aliases", json!(true)),
        ] {
            let mut invalid = args.clone();
            invalid[key] = value;
            assert!(s.export_event_selection(invalid).is_err());
        }
        args["editable"] = json!(false);
        let plain = s.export_event_selection(args).unwrap();
        assert!(editable_wire::unpack(&plain).unwrap().is_none());
    }
}
