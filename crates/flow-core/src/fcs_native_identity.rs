//! Ordinary FCS detector identity mapping, independent of editable models.
//! Exact zero-based keys follow the parameter import path, not keyword aliases.
use crate::model::Dataset;
use std::collections::HashSet;

pub(crate) fn port_names(data: &Dataset) -> Vec<String> {
    data.channels
        .iter()
        .map(|c| {
            if c.name.eq_ignore_ascii_case("Time") {
                "Time".into()
            } else {
                c.name.clone()
            }
        })
        .collect()
}

pub(crate) fn channel_names(data: &Dataset) -> Result<Option<Vec<String>>, String> {
    let mut names = port_names(data);
    let mut present = false;
    for (index, name) in names.iter_mut().enumerate() {
        // The vendor parameter builder requires exact keys and does not call
        // its $/#/bare keyword accessor for detector identity.
        if !data.metadata.contains_key(&format!("$P{}R", index + 1)) {
            continue;
        }
        let Some(value) = data.metadata.get(&format!("#NCP{index}C")) else {
            continue;
        };
        present = true;
        let id = value
            .trim()
            .parse::<i32>()
            .map_err(|_| "Native detector identity must be a signed 32-bit integer")?;
        if id == 0 {
            continue;
        }
        if let Some(detector) = crate::quick_pulse_identity::native_name(id) {
            let suffix = ["-A", "-H", "-W"]
                .into_iter()
                .find(|s| name.ends_with(s))
                .unwrap_or("");
            *name = format!("{detector}{suffix}");
        }
        // Unknown integer IDs keep their port names. Do not invent a detector.
    }
    if !present {
        return Ok(None);
    }
    let mut unique = HashSet::new();
    if names.iter().any(|name| !unique.insert(name)) {
        return Err("Native detector mapping produces duplicate parameter identities".into());
    }
    Ok(Some(names))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        fcs_compensation::{inspect, FcsCompensationStatus},
        model::Channel,
    };
    use std::collections::BTreeMap;

    fn source(names: &[&str]) -> Dataset {
        let mut metadata = BTreeMap::from([("$DATATYPE".into(), "F".into())]);
        for i in 1..=names.len() {
            metadata.insert(format!("$P{i}R"), "1000".into());
        }
        Dataset {
            name: "native identity fixture".into(),
            channels: names
                .iter()
                .map(|name| Channel {
                    name: (*name).into(),
                    label: format!("marker {name}"),
                    range: 1000.,
                })
                .collect(),
            columns: vec![vec![10., 20.]; names.len()],
            metadata,
            unavailable_channels: BTreeMap::new(),
        }
    }
    fn mapped(name: &str, id: &str) -> Result<String, String> {
        let mut data = source(&[name]);
        data.metadata.insert("#NCP0C".into(), id.into());
        Ok(channel_names(&data)?.unwrap().remove(0))
    }

    #[test]
    fn every_enum_id_maps_to_its_observed_detector_name() {
        // Explicit IDs transcribed as an independent expectation from the
        // retained FLChannelID enum, including its noncontiguous later ranges.
        let expected = [
            (-3, "VSSC"),
            (-2, "FSC"),
            (-1, "SSC"),
            (1, "BL1"),
            (2, "BL2"),
            (3, "BL3"),
            (4, "BL4"),
            (5, "BL5"),
            (6, "RL1"),
            (7, "RL2"),
            (8, "VL1"),
            (9, "VL2"),
            (10, "VL3"),
            (11, "VL4"),
            (12, "VL5"),
            (13, "VL6"),
            (14, "YL1"),
            (15, "YL2"),
            (16, "YL3"),
            (17, "YL4"),
            (18, "YL5"),
            (19, "BL6"),
            (20, "RL3"),
            (21, "VL7"),
            (22, "BL7"),
            (23, "VL8"),
            (24, "RL4"),
            (25, "YL6"),
            (26, "UV1"),
            (27, "UV2"),
            (28, "UV3"),
            (29, "UV4"),
            (30, "UV5"),
            (31, "UV6"),
            (32, "UV7"),
            (33, "UV8"),
            (108, "BL8"),
            (109, "BL9"),
            (110, "BL10"),
            (111, "BL11"),
            (112, "BL12"),
            (113, "BL13"),
            (114, "BL14"),
            (205, "RL5"),
            (206, "RL6"),
            (207, "RL7"),
            (208, "RL8"),
            (309, "VL9"),
            (310, "VL10"),
            (311, "VL11"),
            (312, "VL12"),
            (313, "VL13"),
            (314, "VL14"),
            (315, "VL15"),
            (316, "VL16"),
            (317, "VL17"),
            (318, "VL18"),
            (407, "YL7"),
            (408, "YL8"),
            (409, "YL9"),
            (410, "YL10"),
            (411, "YL11"),
            (509, "UV9"),
            (510, "UV10"),
            (511, "UV11"),
            (512, "UV12"),
            (513, "UV13"),
            (514, "UV14"),
            (515, "UV15"),
            (516, "UV16"),
            (517, "UV17"),
            (518, "UV18"),
            (519, "UV19"),
        ];
        for id in -5..=521 {
            let wanted = expected
                .iter()
                .find(|(value, _)| *value == id)
                .map_or_else(|| "original-A".to_owned(), |(_, name)| format!("{name}-A"));
            assert_eq!(
                mapped("original-A", &id.to_string()).unwrap(),
                wanted,
                "ID {id}"
            );
        }
        assert_eq!(
            mapped("original-H", &i32::MIN.to_string()).unwrap(),
            "original-H"
        );
        assert_eq!(
            mapped("original-W", &i32::MAX.to_string()).unwrap(),
            "original-W"
        );
    }

    #[test]
    fn exact_zero_based_hash_keys_do_not_use_generic_aliases() {
        for key in [
            "$NCP0C", "NCP0C", "#ncp0c", "#Ncp0C", "#NCP00C", "#NCP1C", "#NCP-1C",
        ] {
            let mut data = source(&["FITC-A"]);
            data.metadata.insert(key.into(), "not an integer".into());
            assert_eq!(channel_names(&data).unwrap(), None, "{key}");
        }
        let mut data = source(&["FITC-A", "PE-A"]);
        data.metadata.insert("#NCP1C".into(), "2".into());
        data.metadata.insert("$NCP1C".into(), "1".into());
        data.metadata.insert("#ncp1c".into(), "3".into());
        assert_eq!(
            channel_names(&data).unwrap().unwrap(),
            vec!["FITC-A", "BL2-A"]
        );
    }

    #[test]
    fn original_parameter_range_key_is_required_and_case_sensitive() {
        for replacement in ["$p1r", "#P1R", "P1R"] {
            let mut data = source(&["FITC-A"]);
            data.metadata.remove("$P1R");
            data.metadata.insert(replacement.into(), "1000".into());
            data.metadata.insert("#NCP0C".into(), "invalid".into());
            assert_eq!(channel_names(&data).unwrap(), None);
        }
    }

    #[test]
    fn signed_integer_values_and_exact_short_suffixes_are_preserved() {
        assert_eq!(mapped("FITC-A", "  +1  ").unwrap(), "BL1-A");
        assert_eq!(mapped("FITC-H", "-2").unwrap(), "FSC-H");
        assert_eq!(mapped("FITC-W", "3").unwrap(), "BL3-W");
        for name in [
            "FITC-Area",
            "FITC_Height",
            "FITC-h",
            "FITC-w",
            "FITC-A ",
            "FITC",
        ] {
            assert_eq!(mapped(name, "1").unwrap(), "BL1", "{name}");
        }
        for id in [
            "",
            " ",
            "1.0",
            "1e0",
            "NaN",
            "1,000",
            "2147483648",
            "-2147483649",
        ] {
            assert!(mapped("FITC-A", id).is_err(), "{id}");
        }
    }

    #[test]
    fn collisions_fail_without_changing_source_and_time_ports_are_canonical() {
        let mut data = source(&["FITC-A", "BL1-A"]);
        data.metadata.insert("#NCP0C".into(), "1".into());
        let before = serde_json::to_value(&data).unwrap();
        assert!(channel_names(&data).unwrap_err().contains("duplicate"));
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
        let mut time = source(&["time", "TIME"]);
        time.metadata.insert("#NCP0C".into(), "0".into());
        assert_eq!(port_names(&time), vec!["Time", "Time"]);
        assert!(channel_names(&time).is_err());
        assert_eq!(mapped("tImE", "0").unwrap(), "Time");
        assert_eq!(mapped("tImE", "999").unwrap(), "Time");
        assert_eq!(mapped("tImE", "-1").unwrap(), "SSC");
    }

    #[test]
    fn matrix_port_lookup_precedes_canonical_fallback_and_checks_duplicate_selection() {
        let mut data = source(&["BL2-A", "FITC-A"]);
        data.metadata.insert("#NCP0C".into(), "1".into());
        data.metadata.insert("#NCP1C".into(), "2".into());
        data.metadata
            .insert("$SPILLOVER".into(), "2,BL2-A,FITC-A,1,0.2,0.3,1".into());
        let model = inspect(&data).model.unwrap();
        assert_eq!(model.channels, vec![0, 1]);
        data.metadata
            .insert("$SPILLOVER".into(), "1,BL1-A,1".into());
        assert_eq!(
            crate::fcs_compensation::inspect_legacy(&data)
                .model
                .unwrap()
                .channels,
            vec![0]
        );
        let expanded = inspect(&data).model.unwrap();
        assert_eq!(expanded.channels, vec![0, 1]);
        assert_eq!(expanded.matrix, vec![vec![1., 0.], vec![0., 1.]]);
        data.metadata
            .insert("$SPILLOVER".into(), "2,BL1-A,BL2-A,1,0,0,1".into());
        assert_eq!(
            inspect(&data).report.unwrap().status,
            FcsCompensationStatus::Invalid
        );
    }

    #[test]
    fn ambiguous_source_port_names_are_rejected_even_when_canonical_names_differ() {
        let mut data = source(&["FITC-A", "FITC-A"]);
        data.metadata.insert("#NCP0C".into(), "1".into());
        data.metadata.insert("#NCP1C".into(), "2".into());
        assert_eq!(
            channel_names(&data).unwrap().unwrap(),
            vec!["BL1-A", "BL2-A"]
        );
        data.metadata
            .insert("$SPILLOVER".into(), "1,FITC-A,1".into());
        let inspected = inspect(&data);
        assert!(inspected.model.is_none());
        assert!(inspected.report.unwrap().message.contains("ambiguous"));
    }

    #[test]
    fn identity_only_integer_data_keeps_event_bits_and_does_not_remix() {
        let mut data = source(&["FITC-A"]);
        data.metadata.insert("$DATATYPE".into(), "I".into());
        data.metadata.insert("#NCP0C".into(), "1".into());
        data.metadata
            .insert("$SPILLOVER".into(), "1,FITC-A,2".into());
        data.columns[0] = vec![-0., f32::from_bits(0x4b000001)];
        let before = serde_json::to_value(&data).unwrap();
        let result = inspect(&data);
        let recipe = result.basis.unwrap();
        assert_eq!(recipe.version, 2);
        assert_eq!(recipe.channel_names.as_ref().unwrap(), &vec!["BL1-A"]);
        assert!(recipe.remix_matrix.is_none());
        let rebuilt = recipe.rebuild(&data).unwrap();
        assert_eq!(
            rebuilt.columns[0]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>(),
            data.columns[0]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        );
        assert_eq!(rebuilt.channels[0].label, "marker FITC-A");
        assert_eq!(rebuilt.metadata["#NCP0C"], "1");
        assert_eq!(serde_json::to_value(&data).unwrap(), before);
    }
}
