//! Independent extraction oracles; these do not establish native menu enablement.
use super::*;
use crate::{
    model::{Channel, Dataset},
    ncf_acquisition_calibration::NcfAcquisitionChannels,
    ncf_library_metadata::{NativeLibrarySourceMetadata, NativeLibraryTimestamp},
};
use serde_json::json;

fn d<T>(value: T) -> SavedField<T> {
    SavedField::Decoded { value }
}
fn scene() -> Session {
    let mut s = Session::default();
    let acquisition = NcfAcquisitionCalibration {
        channels: d(NcfAcquisitionChannels {
            third_party: d(false),
            dye_source_type: SavedField::Missing,
            rows: SavedField::Missing,
            unchecked_lasers: SavedField::Missing,
            unprojected_fields: vec![],
        }),
        ..Default::default()
    };
    s.add_dataset(Dataset {
        name: "Recipient".into(),
        channels: ["BL1-H", "BL2-H", "BL1-A", "BL2-A"]
            .into_iter()
            .map(|name| Channel {
                name: name.into(),
                label: name.into(),
                range: 1000.,
            })
            .collect(),
        columns: vec![vec![1., -0.]; 4],
        unavailable_channels: BTreeMap::new(),
        metadata: BTreeMap::from([(
            "$FLOWFORGE_NCF_SNAPSHOT".into(),
            json!({"saved_acquisition_calibration": d(acquisition)}).to_string(),
        )]),
    })
    .unwrap();
    let row = |id: &str, selected: bool, unstained: bool| {
        NativeSetupRow {
        identity: NativeSetupIdentity::Control {
            sample_id: id.into(),
        },
        dye: "X".into(),
        source_name: format!("Donor {id}"),
        is_unstained: unstained,
        selected,
        origins: vec![],
        emission: SavedField::Missing,
        import_instrument: Some(serde_json::from_value(json!({"status":"decoded","value":{"full":{"status":"null"},"lite":{"status":"decoded","value":{"kind":"lite","novo_cyte_type":{"status":"decoded","value":2},"advanteon_type":{"status":"decoded","value":0},"config_name":{"status":"decoded","value":"donor"},"for_cyte2":{"status":"missing"},"system_information":{"status":"missing"},"serial_number":{"status":"decoded","value":"DONOR-1"},"laser_config":{"status":"missing"},"unprojected_fields":[]}}}})).unwrap()),
        imported_from: None,
        library_metadata: Some(d(NativeLibrarySourceMetadata {
            source_name: d(format!("Saved source {id}")),
            acquisition_time: d(
                NativeLibraryTimestamp::from_sqlite("2000-02-29 12:34:56.1234567").unwrap(),
            ),
            control_type: d(9),
            display_name: d("Display".into()),
            marker: d("CD3".into()),
            note: d("first\r\n\nlast".into()),
        })),
        reference: super::tests::refs(),
        bindings: vec![],
    }
    };
    s.samples[0].compensation_palette = Some(serde_json::from_value(json!({
        "revision":1,"origin":{"kind":"sample","id":"donor","name":"Donor"},
        "owners":[],"dyes":[],"active_owner":null,"disabled_sources":[],"available_sources":[],
        "frozen":{"detectors":[],"paired":true,"sources":[],"backgrounds":[],"selected":{},"residual_names":[],"residual_matrix":[],"calibration":null,
            "native_calibration":{"version":3,"sources":[],"backgrounds":{},"recipient":null,"recipient_provenance":null,
                "setup_inventory":[row("z-last",false,false), row("a-first",true,true)]}}
    })).unwrap());
    s
}
fn capture(s: &Session) -> NativeLibraryCapture {
    s.native_sample_add_to_library_candidates(NativeSampleLibraryCaptureRequest {
        sample_id: s.samples[0].id.clone(),
    })
    .unwrap()
}
#[test]
fn stored_sample_retains_order_unselected_signed_pulses_and_default_catalog_metadata() {
    let s = scene();
    let before = serde_json::to_vec(&s).unwrap();
    let report = capture(&s);
    assert!(report.unavailable.is_empty());
    assert_eq!(report.entries.len(), 2);
    assert!(report.scope.specimen_id.is_none());
    assert_eq!(report.entries[0].source_name, "Donor z-last");
    assert!(report.entries[1].is_unstained);
    for row in &report.entries {
        assert_eq!(
            serde_json::to_vec(&row.reference).unwrap(),
            serde_json::to_vec(&super::tests::refs()).unwrap()
        );
        assert_eq!(
            row.reference.height.as_ref().unwrap().backgrounds[0]
                .values
                .as_ref()
                .unwrap()[1]
                .to_bits(),
            (-0.0_f64).to_bits()
        );
        let SavedField::Decoded { value: m } = &row.catalog.as_ref().unwrap().source else {
            panic!()
        };
        assert_eq!(
            m.acquisition_time,
            d(NativeLibraryTimestamp::from_nrbf(0).unwrap())
        );
        assert_eq!(m.control_type, d(0));
        assert_eq!(m.note, d("first\r\n\nlast".into()));
        assert_eq!(m.display_name, d("Display".into()));
        assert_eq!(m.marker, d("CD3".into()));
        assert!(
            matches!(&m.source_name,SavedField::Decoded {value} if value.starts_with("Saved source"))
        );
    }
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
}
#[test]
fn stored_sample_preserves_imported_catalog_provenance_without_reexporting_its_defaults() {
    let mut s = scene();
    let original = capture(&s).entries.remove(0);
    let rows = s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap();
    rows[0].identity = NativeSetupIdentity::ImportedLibrary {
        instance_id: "imported-1".into(),
    };
    rows[0].imported_from = Some(Box::new(original));
    let before = serde_json::to_vec(&s).unwrap();
    let report = capture(&s);
    assert!(
        matches!(&report.entries[0].origin.identity,NativeSetupIdentity::ImportedLibrary {instance_id} if instance_id=="imported-1")
    );
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
}
#[test]
fn stored_sample_missing_metadata_is_explicitly_unavailable_without_invented_fields() {
    let mut s = scene();
    s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap()[0]
        .library_metadata = None;
    let before = serde_json::to_vec(&s).unwrap();
    let report = capture(&s);
    assert_eq!(report.entries.len(), 1);
    assert_eq!(report.unavailable[0].source_key, "control:z-last");
    assert!(report.unavailable[0]
        .reason
        .contains("metadata is unavailable"));
    assert_eq!(serde_json::to_vec(&s).unwrap(), before);
}
#[test]
fn stored_sample_rejects_control_route_and_requires_acquisition_and_complete_inventory() {
    let mut s = scene();
    s.samples[0].compensation_control = true;
    assert!(s
        .native_sample_add_to_library_candidates(NativeSampleLibraryCaptureRequest {
            sample_id: s.samples[0].id.clone()
        })
        .unwrap_err()
        .contains("specimen-owned"));
    s.samples[0].compensation_control = false;
    s.samples[0].compensation_palette = None;
    assert!(capture(&s).unavailable[0]
        .reason
        .contains("complete stored setup inventory"));
    let mut s = scene();
    s.samples[0]
        .original
        .columns
        .iter_mut()
        .for_each(Vec::clear);
    assert!(capture(&s).unavailable[0].reason.contains("acquired data"));
    let mut s = scene();
    s.samples[0].original.metadata.clear();
    assert!(capture(&s).unavailable[0]
        .reason
        .contains("acquisition provenance"));
}
#[test]
fn stored_sample_keeps_empty_rows_and_distinguishes_missing_from_empty_inventory() {
    let mut s = scene();
    let rows = s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap();
    let refs = &mut rows[0].reference;
    for p in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        p.spectra.clear();
        p.backgrounds.clear();
    }
    let report = capture(&s);
    assert_eq!(report.entries.len(), 2);
    assert!(report.unavailable.is_empty());
    s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap()
        .clear();
    let report = capture(&s);
    assert!(report.entries.is_empty() && report.unavailable.is_empty());
}

#[test]
fn source_nonempty_requires_channel_lists_but_preserves_native_background_exception() {
    let mut refs = super::tests::refs();
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        pulse.spectra[0].values = Some(vec![0., -0.]);
    }
    assert!(
        nonempty(&refs, false),
        "all-zero nonempty vectors are not empty spectra"
    );
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        pulse.channels.clear();
    }
    assert!(!nonempty(&refs, false));
    assert!(
        nonempty(&refs, true),
        "native unstained direct background test bypasses pulse channel lists"
    );
    for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
        pulse.channels = vec!["BL1".into(), "BL2".into()];
        pulse.channel_parameters.clear();
    }
    assert!(!nonempty(&refs, false));
    assert!(nonempty(&refs, true));
}

#[test]
fn stored_sample_instrument_separates_recipient_full_from_donor_lite() {
    let mut s = scene();
    let row = s.samples[0]
        .compensation_palette
        .as_ref()
        .unwrap()
        .frozen
        .as_ref()
        .unwrap()
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap()[0]
        .clone();
    let Some(SavedField::Decoded { value: donor }) = row.import_instrument else {
        panic!()
    };
    let SavedField::Decoded { value: mut owner } = donor.lite else {
        panic!()
    };
    owner.kind = crate::ncf_import_instrument::SavedImportInstrumentKind::Full;
    owner.serial_number = d("RECIPIENT-2".into());
    let mut snapshot: Value =
        serde_json::from_str(&s.samples[0].original.metadata["$FLOWFORGE_NCF_SNAPSHOT"]).unwrap();
    snapshot["saved_effective_acquisition"] = json!({"status":"decoded","value":{"context":{"import_instrument":{"status":"decoded","value":{"full":d(owner.clone()),"lite":{"status":"null"}}}}}});
    s.samples[0]
        .original
        .metadata
        .insert("$FLOWFORGE_NCF_SNAPSHOT".into(), snapshot.to_string());
    let report = capture(&s);
    let Some(SavedField::Decoded { value: context }) = &report.entries[0].import_instrument else {
        panic!()
    };
    assert_eq!(context.full, d(owner));
    let SavedField::Decoded { value: lite } = &context.lite else {
        panic!()
    };
    assert_eq!(lite.serial_number, d("DONOR-1".into()));
    let rows = s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap();
    rows[0].import_instrument = None;
    assert!(capture(&s).unavailable[0]
        .reason
        .contains("stored Lite instrument"));
}

#[test]
fn stored_sample_explicit_null_lite_preserves_null_catalog_serial() {
    let mut s = scene();
    let row = &mut s.samples[0]
        .compensation_palette
        .as_mut()
        .unwrap()
        .frozen
        .as_mut()
        .unwrap()
        .native_calibration
        .as_mut()
        .unwrap()
        .setup_inventory
        .as_mut()
        .unwrap()[0];
    let Some(SavedField::Decoded { value: context }) = &mut row.import_instrument else {
        panic!()
    };
    context.lite = SavedField::Null;
    let report = capture(&s);
    assert_eq!(
        report.entries[0].catalog.as_ref().unwrap().serial_number,
        Some(SavedField::Null)
    );
}
