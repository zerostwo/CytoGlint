//! Acquisition evidence for ordinary compensation. Keep the five independent
//! comparisons in sync with ordinary-gain-check.ts. Never read event columns.
use crate::{model::Channel, ncf_saved_state::SavedField, session::Sample};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Reading<'a> {
    detector: Option<&'a str>,
    gain: Option<f64>,
    linear: Option<bool>,
    amplifier: Option<f64>,
    voltage: Option<f64>,
}

fn positive(x: f64) -> bool {
    x.is_finite() && x > 0.
}

// Effective gain maps can contain instrument defaults. Require an independent
// acquisition record for the physical detector and for the gain mode.
fn evidence(p: &Value) -> (HashSet<&str>, bool) {
    let mut saved = HashSet::new();
    let mode = if p["kind"] == "fcs_native_acquisition_v1" {
        for row in p["acquisition"]["gain_records"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let recorded = row["stored_setting"].as_f64().is_some_and(positive);
            for detector in row["affected_detectors"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                // A later record supersedes an earlier setting for this detector.
                if recorded {
                    saved.insert(detector);
                } else {
                    saved.remove(detector);
                }
            }
        }
        p["instrument_path"] == "decoded_native_snapshot"
    } else if p["recipe"] == "ncf-native-acquisition-v1" {
        let channels = &p["layout"]["gain_channels"];
        if channels["status"] == "decoded" {
            for row in channels["value"].as_array().into_iter().flatten() {
                let setting = &row["pmt_gain"];
                if setting["status"] == "decoded" && setting["value"].as_f64().is_some_and(positive)
                {
                    if let Some(name) = row["name"].as_str() {
                        saved.insert(name);
                    }
                }
            }
        }
        p["diagnostics"].as_array().is_some_and(|items| {
            items.iter().all(|item| {
                item.as_str()
                    .is_some_and(|text| !text.starts_with("linear gain mode:"))
            })
        })
    } else {
        false
    };
    (saved, mode)
}

fn positions(channels: &[Channel]) -> HashMap<&str, Option<usize>> {
    let mut map = HashMap::with_capacity(channels.len());
    for (i, c) in channels.iter().enumerate() {
        map.entry(c.name.as_str())
            .and_modify(|v| *v = None)
            .or_insert(Some(i + 1));
    }
    map
}

fn number(value: Option<&str>) -> Option<f64> {
    let text = value?.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    text.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn readings<'a>(s: &'a Sample, parameters: &'a [String]) -> impl Iterator<Item = Reading<'a>> + 'a {
    let file = positions(&s.original.channels);
    let restored = s
        .has_import_basis()
        .then(|| positions(&s.base_data().channels));
    let native = s.native_acquisition.as_ref();
    let (saved, mode) = native.map(|n| evidence(&n.provenance)).unwrap_or_default();

    // Match the exact visible keyword inventory returned by sample_details.
    // Two case variants of a key invalidate it even if their values agree.
    let mut tags = HashMap::new();
    for (key, value) in s
        .original
        .metadata
        .iter()
        .filter(|(k, v)| crate::sample_details::visible(k, v))
        .take(2048)
    {
        if key.starts_with("$P") || key.starts_with("$p") {
            tags.entry(key.to_ascii_uppercase())
                .and_modify(|v| *v = None)
                .or_insert(Some(value.as_str()));
        }
    }

    parameters.iter().map(move |name| {
        let mut out = Reading::default();
        let basis = restored.as_ref().unwrap_or(&file);
        if !matches!(basis.get(name.as_str()), Some(Some(_))) {
            return out;
        }
        if let Some(n) = native {
            if let Some(detector) = n.detector_channels.get(name).filter(|id| !id.is_empty()) {
                out.detector = Some(detector);
                if let SavedField::Decoded { value } = &n.linear_gain {
                    if mode {
                        out.linear = Some(*value);
                    }
                }
                if let SavedField::Decoded { value } = &n.channel_gains {
                    if saved.contains(detector.as_str()) {
                        out.gain = value.get(detector).copied().filter(|v| positive(*v));
                    }
                }
            }
        }
        // File order can differ from the restored measurement basis. $PnG and
        // $PnV are separate checks and cannot establish the detector gain.
        if let Some(Some(i)) = file.get(name.as_str()) {
            let tag = |suffix| tags.get(&format!("$P{i}{suffix}")).copied().flatten();
            if tag('N') == Some(name.as_str()) {
                out.amplifier = number(tag('G')).filter(|v| positive(*v));
                out.voltage = number(tag('V'));
            }
        }
        out
    })
}

fn differs<T: PartialEq>(a: Option<T>, b: Option<T>) -> bool {
    matches!((a, b), (Some(x), Some(y)) if x != y)
}

/// Returns (known conflict, incomplete detector gain or mode). A difference in
/// one channel must survive missing evidence in another, and vice versa.
pub(crate) fn compare(source: &Sample, target: &Sample, parameters: &[String]) -> (bool, bool) {
    if parameters.is_empty() {
        return (false, true);
    }
    let (mut conflict, mut unknown) = (false, false);
    for (a, b) in readings(source, parameters).zip(readings(target, parameters)) {
        conflict |= differs(a.detector, b.detector)
            || differs(a.gain, b.gain)
            || differs(a.linear, b.linear)
            || differs(a.amplifier, b.amplifier)
            || differs(a.voltage, b.voltage);
        unknown |= a.gain.is_none() || b.gain.is_none() || a.linear.is_none() || b.linear.is_none();
        if conflict && unknown {
            break;
        }
    }
    (conflict, unknown)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::Dataset, native_acquisition::NativeAcquisition, session::Session};
    use serde_json::json;
    use std::collections::BTreeMap;

    fn sample(names: &[&str], tags: &[(&str, &str)]) -> Sample {
        let data = Dataset {
            name: "fixture.fcs".into(),
            channels: names
                .iter()
                .map(|n| Channel {
                    name: (*n).into(),
                    label: "Same marker".into(),
                    range: 1000.,
                })
                .collect(),
            columns: vec![vec![1., 2.]; names.len()],
            unavailable_channels: BTreeMap::new(),
            metadata: tags
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect(),
        };
        let mut session = Session::default();
        let incoming = crate::fcs_compensation::inspect(&data);
        session.add_dataset_at(data, Some(incoming), None).unwrap();
        session.samples.remove(0)
    }

    fn native(detector: &str, gain: f64, linear: bool) -> NativeAcquisition {
        NativeAcquisition {
            detector_channels: BTreeMap::from([("BL1-A".into(), detector.into())]),
            linear_gain: SavedField::Decoded { value: linear },
            channel_gains: SavedField::Decoded {
                value: BTreeMap::from([(detector.into(), gain)]),
            },
            height_qc: SavedField::Null,
            area_qc: SavedField::Null,
            laser_powers: SavedField::Null,
            laser_power_percentages: SavedField::Null,
            provenance: json!({
                "recipe":"ncf-native-acquisition-v1","diagnostics":[],
                "layout":{"gain_channels":{"status":"decoded","value":[
                    {"name":detector,"pmt_gain":{"status":"decoded","value":gain}}
                ]}}
            }),
        }
    }

    fn pair() -> (Sample, Sample) {
        let mut a = sample(&["BL1-A", "BL2-H"], &[]);
        a.native_acquisition = Some(native("BL1", 400., true));
        let mut b = a.clone();
        b.id = "second".into();
        (a, b)
    }

    #[test]
    fn known_differences_and_incomplete_parameters_are_independent() {
        let (a, mut b) = pair();
        let first = ["BL1-A".into()];
        assert_eq!(compare(&a, &b, &first), (false, false));
        for other in [
            native("BL1", 401., true),
            native("BL9", 400., true),
            native("BL1", 400., false),
        ] {
            b.native_acquisition = Some(other);
            assert_eq!(compare(&a, &b, &first), (true, false));
            assert_eq!(compare(&a, &b, &["BL2-H".into()]), (false, true));
            assert_eq!(
                compare(&a, &b, &["BL2-H".into(), "BL1-A".into()]),
                (true, true)
            );
        }
        assert_eq!(compare(&a, &b, &[]), (false, true));
    }

    #[test]
    fn ncf_mode_requires_diagnostics_and_gain_requires_a_recorded_setting() {
        let (a, mut b) = pair();
        let p = ["BL1-A".into()];
        for diagnostics in [
            Value::Null,
            json!([false]),
            json!(["linear gain mode: missing"]),
        ] {
            let mut n = native("BL1", 400., false);
            n.provenance["diagnostics"] = diagnostics;
            b.native_acquisition = Some(n);
            assert_eq!(compare(&a, &b, &p), (false, true));
        }
        let mut n = native("BL1", 401., true);
        n.provenance["layout"]["gain_channels"]["value"][0]["pmt_gain"] =
            json!({"status":"missing"});
        b.native_acquisition = Some(n);
        b.post_gain = Some(vec![8., 4.]);
        assert_eq!(compare(&a, &b, &p), (false, true));
    }

    #[test]
    fn fcs_gain_record_is_explicit_and_last_assignment_wins() {
        let (a, mut b) = pair();
        let p = ["BL1-A".into()];
        let mut n = native("BL1", 401., true);
        n.provenance = json!({"kind":"fcs_native_acquisition_v1","instrument_path":"decoded_native_snapshot",
            "acquisition":{"gain_records":[{"stored_setting":401,"affected_detectors":["BL1","BL2"]}]}});
        b.native_acquisition = Some(n);
        assert_eq!(compare(&a, &b, &p), (true, false));
        let provenance = &mut b.native_acquisition.as_mut().unwrap().provenance;
        provenance["acquisition"]["gain_records"]
            .as_array_mut()
            .unwrap()
            .push(json!({"stored_setting":0,"affected_detectors":["BL1"]}));
        assert_eq!(compare(&a, &b, &p), (false, true));
        let n = b.native_acquisition.as_mut().unwrap();
        n.provenance["acquisition"]["gain_records"] = json!([]);
        n.provenance["instrument_path"] = json!("default");
        n.linear_gain = SavedField::Decoded { value: false };
        assert_eq!(compare(&a, &b, &p), (false, true));
    }

    #[test]
    fn missing_mapping_invalid_gain_and_ambiguous_names_never_infer_a_detector() {
        let (a, mut b) = pair();
        let p = ["BL1-A".into()];
        let mut n = native("BL1", 401., false);
        n.detector_channels.clear();
        b.native_acquisition = Some(n);
        assert_eq!(compare(&a, &b, &p), (false, true));
        let mut n = native("BL1", 401., true);
        n.channel_gains = SavedField::Invalid {
            error: "no verified gain".into(),
        };
        b.native_acquisition = Some(n);
        assert_eq!(compare(&a, &b, &p), (false, true));
        b.native_acquisition = Some(native("BL1", 401., true));
        b.original.channels[1].name = "BL1-A".into();
        assert_eq!(compare(&a, &b, &p), (false, true));
    }

    #[test]
    fn amplifier_and_voltage_follow_exact_file_parameter_identity() {
        let a = sample(
            &["BL1-A", "BL2-H"],
            &[("$P1N", "BL1-A"), ("$P1G", "2"), ("$P1V", "0")],
        );
        let mut b = sample(
            &["BL2-H", "BL1-A"],
            &[("$p2n", "BL1-A"), ("$p2g", "  +2.e0 "), ("$P2V", "-0")],
        );
        let p = ["BL1-A".into()];
        assert_eq!(compare(&a, &b, &p), (false, true));
        b.original.metadata.insert("$P2V".into(), "-0.5".into());
        assert_eq!(compare(&a, &b, &p), (true, true));
        b.original.metadata.remove("$P2V");
        b.original.metadata.insert("$p2g".into(), ".5".into());
        assert_eq!(compare(&a, &b, &p), (true, true));
        b.original.metadata.insert("$P2G".into(), ".5".into());
        assert_eq!(compare(&a, &b, &p), (false, true));
        b.original.metadata.remove("$P2G");
        b.original
            .metadata
            .insert("$p2n".into(), "Same marker".into());
        assert_eq!(compare(&a, &b, &p), (false, true));
    }

    #[test]
    fn restored_channel_does_not_relabel_the_files_gain_keywords() {
        let a = sample(&["BL1-A", "BL2-H"], &[("$P1N", "BL1-A"), ("$P1G", "2")]);
        let mut b = sample(
            &["Alias-A", "BL2-H"],
            &[
                ("$DATATYPE", "F"),
                ("$P1N", "Alias-A"),
                ("$P1G", "3"),
                ("$P1R", "1000"),
                ("$P2R", "1000"),
                ("#NCP0C", "1"),
            ],
        );
        assert_eq!(b.base_data().channels[0].name, "BL1-A");
        assert_eq!(b.original.channels[0].name, "Alias-A");
        assert_eq!(compare(&a, &b, &["BL1-A".into()]), (false, true));
        b.native_acquisition = Some(native("BL1", 401., true));
        let (known, _) = pair();
        assert_eq!(compare(&known, &b, &["BL1-A".into()]), (true, false));
    }

    #[test]
    fn rejected_and_hidden_fcs_fields_do_not_create_mismatches() {
        let a = sample(&["BL1-A", "BL2-H"], &[("$P1N", "BL1-A"), ("$P1G", "2")]);
        let mut b = a.clone();
        let p = ["BL1-A".into()];
        for text in [
            "0x42", "-2", "0", "infinity", "NaN", "1e500", "2_000", "3\t", "",
        ] {
            b.original.metadata.insert("$P1G".into(), text.into());
            assert_eq!(compare(&a, &b, &p), (false, true), "{text:?}");
        }
        b.original.metadata.insert("$P1G".into(), "3".into());
        assert_eq!(compare(&a, &b, &p), (true, true));
        b.original
            .metadata
            .extend((0..2048).map(|i| (format!("$A{i}"), "visible".into())));
        assert_eq!(compare(&a, &b, &p), (false, true));
    }
}
