//! Independently authored membership checks against retained static evidence:
//! FluorochromeLibraryHelper.GetSampleEnableFLChannelIds and FLChannel
//! Enable/IsFL/Name/GetLaser. These synthetic tests do not establish runtime parity.
use flow_core::{
    ncf_acquisition_calibration::{
        NcfAcquisitionCalibration, NcfAcquisitionChannel, NcfAcquisitionChannels,
    },
    ncf_acquisition_instrument::{SavedAcquisitionInstrument, SavedInstrumentLaser},
    ncf_import_channels::{resolve, ImportChannelReason},
    ncf_saved_state::SavedField,
};

fn d<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn bad<T>() -> SavedField<T> {
    SavedField::Invalid {
        error: "authored malformed evidence".into(),
    }
}
fn row(index: usize, id: i32, name: &str, h: bool, a: bool) -> NcfAcquisitionChannel {
    NcfAcquisitionChannel {
        row_index: index,
        id: d(id),
        name: d(name.into()),
        source_type: d(0),
        pmt_gain: SavedField::Missing,
        enable_height: d(h),
        enable_area: d(a),
        skip: d(false),
        unprojected_fields: vec![],
    }
}
fn acquisition(rows: Vec<NcfAcquisitionChannel>) -> NcfAcquisitionCalibration {
    NcfAcquisitionCalibration {
        channels: d(NcfAcquisitionChannels {
            third_party: d(false),
            dye_source_type: d(false),
            rows: d(rows),
            unchecked_lasers: d(vec![]),
            unprojected_fields: vec![],
        }),
        ..Default::default()
    }
}
fn instrument(ids: &[i32]) -> SavedAcquisitionInstrument {
    SavedAcquisitionInstrument {
        for_cyte2: SavedField::Missing,
        novo_cyte_type: SavedField::Missing,
        system_information: SavedField::Missing,
        pmts: SavedField::Missing,
        lasers: d(ids
            .iter()
            .map(|&id| SavedInstrumentLaser {
                id: d(id),
                location: SavedField::Missing,
                power: SavedField::Missing,
                unprojected_fields: vec![],
            })
            .collect()),
        fsc_trigger_location: SavedField::Missing,
        ssc_trigger_location: SavedField::Missing,
        unprojected_fields: vec![],
    }
}
fn cfg(raw: &mut NcfAcquisitionCalibration) -> &mut NcfAcquisitionChannels {
    match &mut raw.channels {
        SavedField::Decoded { value } => value,
        _ => panic!("fixture config"),
    }
}
fn rows(raw: &mut NcfAcquisitionCalibration) -> &mut Vec<NcfAcquisitionChannel> {
    match &mut cfg(raw).rows {
        SavedField::Decoded { value } => value,
        _ => panic!("fixture rows"),
    }
}

#[test]
fn either_pulse_enables_membership_without_gain_or_plot_information() {
    let raw = acquisition(vec![
        row(8, 1, "BL1", true, false),
        row(3, 6, "RL1", false, true),
        row(1, 8, "VL1", false, false),
    ]);
    let actual = resolve(&raw, &d(instrument(&[0, 1, 2]))).unwrap();
    assert_eq!(actual.enabled_channel_ids, [1, 6]);
    assert_eq!(
        actual
            .rows
            .iter()
            .map(|r| r.config_row_index)
            .collect::<Vec<_>>(),
        [8, 3, 1]
    );
    assert_eq!(actual.rows[2].reason, ImportChannelReason::Disabled);
}

#[test]
fn physical_laser_membership_uses_ids_not_channel_names_or_laser_locations() {
    // Deliberately misleading display names and absent unrelated gain metadata.
    let raw = acquisition(vec![
        row(0, 114, "Red detector", true, false),
        row(1, 208, "Blue detector", true, false),
    ]);
    let actual = resolve(&raw, &d(instrument(&[1]))).unwrap();
    assert_eq!(actual.enabled_channel_ids, [114]);
    assert_eq!(actual.rows[1].reason, ImportChannelReason::LaserAbsent);
    assert!(resolve(&raw, &d(instrument(&[])))
        .unwrap()
        .enabled_channel_ids
        .is_empty());
}

#[test]
fn every_physical_family_including_extended_enum_endpoints_maps_independently() {
    // Authored from the FLChannelID and GetLaser evidence, never the Rust mapper.
    let groups: &[(i32, &[i32])] = &[
        (0, &[8, 13, 21, 23, 309, 318]),
        (1, &[1, 5, 19, 22, 108, 114]),
        (2, &[6, 7, 20, 24, 205, 208]),
        (3, &[14, 18, 25, 407, 411]),
        (4, &[26, 33, 509, 519]),
    ];
    let raw = acquisition(
        groups
            .iter()
            .flat_map(|(_, ids)| ids.iter())
            .enumerate()
            .map(|(i, &id)| row(i, id, "detector", true, false))
            .collect(),
    );
    for &(laser, expected) in groups {
        assert_eq!(
            resolve(&raw, &d(instrument(&[laser])))
                .unwrap()
                .enabled_channel_ids,
            expected
        );
    }
}

#[test]
fn name_exclusions_have_native_case_prefix_and_space_boundaries() {
    for name in [
        "FS",
        "FS A",
        "SS width",
        "FSC-extra",
        "SSC",
        "BSSC-H",
        "VSSC-A",
        "time",
        "TiMeExtra",
        "LightLoss (Imaging) extra",
        "LightLoss (Violet)",
    ] {
        let actual = resolve(
            &acquisition(vec![row(0, 1, name, true, true)]),
            &d(instrument(&[1])),
        )
        .unwrap();
        assert_eq!(
            actual.rows[0].reason,
            ImportChannelReason::NonFluorescence,
            "{name}"
        );
    }
    for name in [
        "FSX",
        "FS\tA",
        "ss",
        "fsc",
        "lightLoss (Imaging)",
        " LightLoss (Violet)",
        "β detector",
    ] {
        assert_eq!(
            resolve(
                &acquisition(vec![row(0, 1, name, true, true)]),
                &d(instrument(&[1]))
            )
            .unwrap()
            .enabled_channel_ids,
            [1],
            "{name}"
        );
    }
    for id in [-3, -2, -1, 0] {
        assert_eq!(
            resolve(
                &acquisition(vec![row(0, id, "ordinary detector", true, true)]),
                &d(instrument(&[0, 1, 2, 3, 4]))
            )
            .unwrap()
            .rows[0]
                .reason,
            ImportChannelReason::NonFluorescence
        );
    }
}

#[test]
fn source_type_skip_unchecked_flags_and_gain_failures_are_not_membership_filters() {
    let mut raw = acquisition(vec![row(0, 1, "BL1", false, true)]);
    cfg(&mut raw).third_party = bad();
    cfg(&mut raw).dye_source_type = SavedField::Null;
    cfg(&mut raw).unchecked_lasers = d(vec![1]);
    rows(&mut raw)[0].source_type = bad();
    rows(&mut raw)[0].skip = d(true);
    rows(&mut raw)[0].pmt_gain = bad();
    let before = serde_json::to_vec(&raw).unwrap();
    let i = d(instrument(&[1]));
    let before_i = serde_json::to_vec(&i).unwrap();
    let actual = resolve(&raw, &i).unwrap();
    assert_eq!(actual.enabled_channel_ids, [1]);
    assert_eq!(serde_json::to_vec(&raw).unwrap(), before);
    assert_eq!(serde_json::to_vec(&i).unwrap(), before_i);
    cfg(&mut raw).unchecked_lasers = bad();
    rows(&mut raw)[0].skip = bad();
    assert_eq!(resolve(&raw, &i).unwrap().enabled_channel_ids, [1]);
}

#[test]
fn names_restore_from_enums_and_missing_scalars_record_clr_defaults() {
    for name in [SavedField::Missing, SavedField::Null, d(String::new())] {
        let mut raw = acquisition(vec![row(7, 108, "unused", false, true)]);
        rows(&mut raw)[0].name = name;
        rows(&mut raw)[0].enable_height = SavedField::Missing;
        let actual = resolve(&raw, &d(instrument(&[1]))).unwrap();
        assert_eq!(actual.enabled_channel_ids, [108]);
        assert_eq!(actual.rows[0].name, "BL8");
        assert_eq!(actual.restored_fields, ["channels[7]._name:enum_fallback"]);
        assert_eq!(actual.defaulted_fields, ["channels[7]._enableHeight"]);
    }
    let mut raw = acquisition(vec![row(2, 1, "BL1", false, false)]);
    rows(&mut raw)[0].enable_height = SavedField::Missing;
    rows(&mut raw)[0].enable_area = SavedField::Missing;
    let actual = resolve(&raw, &d(instrument(&[1]))).unwrap();
    assert_eq!(actual.rows[0].reason, ImportChannelReason::Disabled);
    assert_eq!(actual.defaulted_fields.len(), 2);
    rows(&mut raw)[0].id = SavedField::Missing;
    let actual = resolve(&raw, &d(instrument(&[1]))).unwrap();
    assert_eq!(actual.rows[0].id, 0);
    assert_eq!(actual.rows[0].reason, ImportChannelReason::NonFluorescence);
}

#[test]
fn missing_null_malformed_structural_evidence_never_means_empty_compatible_set() {
    for state in [SavedField::Missing, SavedField::Null, bad()] {
        let mut raw = acquisition(vec![]);
        raw.channels = state;
        assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    }
    for state in [SavedField::Missing, SavedField::Null, bad()] {
        let mut raw = acquisition(vec![]);
        cfg(&mut raw).rows = state;
        assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    }
    for state in [SavedField::Missing, SavedField::Null, bad()] {
        assert!(resolve(&acquisition(vec![]), &state).is_err());
    }
    for state in [SavedField::Missing, SavedField::Null, bad()] {
        let mut i = instrument(&[]);
        i.lasers = state;
        assert!(resolve(&acquisition(vec![]), &d(i)).is_err());
    }
}

#[test]
fn malformed_required_fields_reject_but_native_short_circuit_ignores_unused_enables() {
    for state in [SavedField::Null, bad()] {
        let mut raw = acquisition(vec![row(0, 1, "BL1", false, true)]);
        rows(&mut raw)[0].enable_height = state;
        assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    }
    let mut raw = acquisition(vec![row(0, 1, "BL1", true, false)]);
    rows(&mut raw)[0].enable_area = bad();
    assert_eq!(
        resolve(&raw, &d(instrument(&[1])))
            .unwrap()
            .enabled_channel_ids,
        [1]
    );
    rows(&mut raw)[0].enable_height = d(false);
    assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    rows(&mut raw)[0].name = d("FSC".into());
    rows(&mut raw)[0].enable_height = bad();
    assert_eq!(
        resolve(&raw, &d(instrument(&[1]))).unwrap().rows[0].reason,
        ImportChannelReason::NonFluorescence
    );
    rows(&mut raw)[0].name = bad();
    assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    rows(&mut raw)[0].id = SavedField::Null;
    assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
}

#[test]
fn unsupported_enabled_enums_reject_without_fabricated_physical_lasers() {
    for id in [-4, 34, 107, 115, 204, 209, 308, 319, 406, 412, 508, 520] {
        let raw = acquisition(vec![row(0, id, "detector", true, false)]);
        assert!(resolve(&raw, &d(instrument(&[0, 1, 2, 3, 4])))
            .unwrap_err()
            .contains("unknown enabled physical channel"));
    }
    assert!(resolve(
        &acquisition(vec![row(0, 999, "unused", false, false)]),
        &d(instrument(&[]))
    )
    .is_ok());
    for id in [-2, 5, 999] {
        assert!(resolve(&acquisition(vec![]), &d(instrument(&[id]))).is_err());
    }
}

#[test]
fn membership_set_deduplicates_without_destroying_diagnostic_row_order() {
    let raw = acquisition(vec![
        row(9, 6, "RL1", true, false),
        row(4, 1, "BL1", false, true),
        row(1, 6, "RL1 copy", false, true),
    ]);
    let actual = resolve(&raw, &d(instrument(&[2, -1, 1, 2]))).unwrap();
    assert_eq!(actual.enabled_channel_ids, [1, 6]);
    assert_eq!(actual.present_laser_ids, [1, 2]);
    assert_eq!(
        actual
            .rows
            .iter()
            .map(|r| r.config_row_index)
            .collect::<Vec<_>>(),
        [9, 4, 1]
    );
}

#[test]
fn bounds_apply_to_both_physical_rows_and_laser_evidence() {
    let raw = acquisition(vec![row(0, 1, "BL1", true, false); 10_001]);
    assert!(resolve(&raw, &d(instrument(&[1]))).is_err());
    assert!(resolve(&acquisition(vec![]), &d(instrument(&vec![1; 10_001]))).is_err());
}

// Minimal independently authored NRBF carrier. This fixture has no event/plot
// parameter list: enabled physical membership must still be inspectable.
enum Wire {
    Class(&'static str, Vec<(&'static str, Wire)>),
    Array(Vec<Wire>),
    Int(i32),
    Bool(bool),
    Text(&'static str),
}
fn text(out: &mut Vec<u8>, value: &str) {
    let mut len = value.len();
    while len >= 128 {
        out.push((len as u8 & 127) | 128);
        len >>= 7;
    }
    out.push(len as u8);
    out.extend_from_slice(value.as_bytes());
}
fn i32_bytes(out: &mut Vec<u8>, value: i32) {
    out.extend_from_slice(&value.to_le_bytes());
}
fn wire(out: &mut Vec<u8>, next: &mut i32, value: Wire) {
    match value {
        Wire::Class(name, members) => {
            let id = *next;
            *next += 1;
            out.push(5);
            i32_bytes(out, id);
            text(out, name);
            i32_bytes(out, members.len() as i32);
            for (name, _) in &members {
                text(out, name);
            }
            out.extend(std::iter::repeat_n(2, members.len()));
            i32_bytes(out, 1);
            for (_, value) in members {
                wire(out, next, value);
            }
        }
        Wire::Array(values) => {
            let id = *next;
            *next += 1;
            out.push(16);
            i32_bytes(out, id);
            i32_bytes(out, values.len() as i32);
            for value in values {
                wire(out, next, value);
            }
        }
        Wire::Int(value) => {
            out.extend([8, 8]);
            i32_bytes(out, value);
        }
        Wire::Bool(value) => out.extend([8, 1, u8::from(value)]),
        Wire::Text(value) => {
            let id = *next;
            *next += 1;
            out.push(6);
            i32_bytes(out, id);
            text(out, value);
        }
    }
}
fn graph_bytes(area: Wire) -> Vec<u8> {
    let mut bytes = vec![0];
    for value in [1, -1, 1, 0] {
        i32_bytes(&mut bytes, value);
    }
    bytes.push(12);
    i32_bytes(&mut bytes, 1);
    text(&mut bytes, "AuthoredFixture");
    let channel = Wire::Class(
        "NovoCyte.ExpClass.FLChannel",
        vec![
            ("_id", Wire::Int(6)),
            ("_enableHeight", Wire::Bool(false)),
            ("_enableWidth", area),
            ("_skip", Wire::Bool(true)),
        ],
    );
    let laser = Wire::Class("NovoCyte.SysClass.LaserInfo", vec![("_id", Wire::Int(2))]);
    let root = Wire::Class(
        "NovoCyte.ExpClass.SampleGraph",
        vec![
            (
                "_flChannelConfig",
                Wire::Class(
                    "NovoCyte.ExpClass.FLChannelConfig",
                    vec![
                        ("_list", Wire::Class("System.Collections.Generic.List`1[[NovoCyte.ExpClass.FLChannel, AuthoredFixture]]", vec![("_size", Wire::Int(1)), ("_items", Wire::Array(vec![channel]))])),
                        ("_unCheckedLasers", Wire::Class("System.Collections.Generic.List`1[[NovoCyte.ExpClass.Laser, AuthoredFixture]]", vec![("_size", Wire::Int(1)), ("_items", Wire::Array(vec![Wire::Int(2)]))])),
                    ],
                ),
            ),
            (
                "_cytometerInfo",
                Wire::Class(
                    "NovoCyte.SysClass.CytometerInfo",
                    vec![(
                        "_laserConfig",
                        Wire::Class(
                            "NovoCyte.SysClass.LaserConfig",
                            vec![("_list", Wire::Array(vec![laser]))],
                        ),
                    )],
                ),
            ),
        ],
    );
    wire(&mut bytes, &mut 1, root);
    bytes.push(11);
    bytes
}

#[test]
fn effective_report_projects_physical_membership_independently_of_gain_selection() {
    let bytes = graph_bytes(Wire::Bool(true));
    let before = bytes.clone();
    let report = flow_core::ncf_acquisition_effective::resolve_graph(&bytes).unwrap();
    let SavedField::Decoded { value } = &report.import_channels else {
        panic!(
            "membership unexpectedly unavailable: {:?}",
            report.import_channels
        );
    };
    assert_eq!(value.enabled_channel_ids, [6]);
    assert_eq!(value.rows[0].name, "RL1");
    // Missing parameters prevent reconstruction of plotted/gain selections,
    // but do not remove the physical channel known from its source config.
    assert!(matches!(report.gains, SavedField::Invalid { .. }));
    let json = serde_json::to_value(&report).unwrap();
    assert_eq!(
        json["import_channels"]["value"]["enabled_channel_ids"],
        serde_json::json!([6])
    );
    assert_eq!(bytes, before);
}

#[test]
fn malformed_binary_pulse_flag_remains_explicitly_invalid_in_effective_report() {
    let bytes = graph_bytes(Wire::Text("not a Boolean"));
    let report = flow_core::ncf_acquisition_effective::resolve_graph(&bytes).unwrap();
    assert!(matches!(report.import_channels, SavedField::Invalid { .. }));
    assert!(matches!(report.instrument, SavedField::Decoded { .. }));
    assert_eq!(
        serde_json::to_value(&report).unwrap()["import_channels"]["status"],
        "invalid"
    );
}
