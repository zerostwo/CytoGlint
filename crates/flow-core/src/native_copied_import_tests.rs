//! Authored numeric and structural import oracles, not vendor-runtime parity.
use super::{
    inventory::{self, NativeSetupBinding, NativeSetupIdentity, NativeSetupRow},
    lifecycle_tests, remove,
    tests::{d, target},
};
use crate::{
    native_copied_import::{import_rows, ImportedRecord},
    native_import_preparation::{ImportPreparationTarget, ImportPulseLayout},
    native_library::{NativeLibraryOrigin, NativeLibraryRecord},
    ncf_saved_state::SavedField,
    ncf_setup_emission::{SavedEmissionChannel, SavedEmissionMap, SavedSetupEmission},
    spectral_specimen::SourceSelection,
};
fn fixture() -> (
    crate::frozen_references::FrozenReferenceSetup,
    crate::copy_palette::CompensationPalette,
    crate::compensation::CompensationState,
) {
    let (mut setup, palette, model) = lifecycle_tests::fixture();
    let alt = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .alternative_setup
        .as_ref()
        .unwrap();
    let rows = alt
        .native_calibration
        .as_ref()
        .unwrap()
        .sources
        .iter()
        .map(|r| NativeSetupRow {
            identity: NativeSetupIdentity::Control {
                sample_id: r.option_id.clone(),
            },
            dye: "X".into(),
            source_name: r.option_id.clone(),
            is_unstained: false,
            selected: r.option_id == "first",
            origins: vec![SourceSelection::Control {
                sample_id: r.option_id.clone(),
            }],
            emission: d(SavedSetupEmission {
                channel_id: 1,
                channels: SavedEmissionMap {
                    missing_is_null: true,
                    rows: vec![
                        SavedEmissionChannel {
                            id: 1,
                            display_name: Some("C1".into()),
                        },
                        SavedEmissionChannel {
                            id: 2,
                            display_name: Some("C2".into()),
                        },
                    ],
                },
            }),
            import_instrument: None,
            library_metadata: None,
            imported_from: None,
            reference: r.reference.clone(),
            bindings: vec![NativeSetupBinding {
                source_name: r.source_name.clone(),
                option_id: r.option_id.clone(),
            }],
        })
        .collect::<Vec<_>>();
    let cache = inventory::cache(&rows, alt).unwrap();
    let context = setup.native_calibration.as_mut().unwrap();
    context.version = 3;
    context.setup_inventory = Some(rows);
    context.alternative_setup = Some(Box::new(cache));
    (setup, palette, model)
}
fn preparation() -> ImportPreparationTarget {
    ImportPreparationTarget {
        has_data: true,
        is_control: false,
        enabled_channels: vec!["C1".into(), "C2".into()],
        height: ImportPulseLayout {
            channels: vec!["C1".into(), "C2".into()],
            channel_parameters: vec!["C1-H".into(), "C2-H".into()],
        },
        area: ImportPulseLayout {
            channels: vec![],
            channel_parameters: vec![],
        },
        gains: target().gains,
    }
}
fn record(
    setup: &crate::frozen_references::FrozenReferenceSetup,
    dye: &str,
) -> NativeLibraryRecord {
    let row = &setup
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap()[0];
    let mut reference = row.reference.clone();
    let spectrum = &mut reference.height.as_mut().unwrap().spectra[0];
    spectrum.dye = Some(dye.into());
    spectrum.parameter = Some(format!("{dye}-H"));
    spectrum.values = Some(vec![0.2, 1.]);
    spectrum.normalize_channel = Some("C2".into());
    let mut emission = row.emission.clone();
    if let SavedField::Decoded { value } = &mut emission {
        value.channel_id = 2;
    }
    NativeLibraryRecord {
        id: "catalog-record".into(),
        revision: 7,
        title: "Catalog reference".into(),
        dye: dye.into(),
        source_name: "Library source".into(),
        is_unstained: false,
        reference,
        emission,
        instrument: SavedField::Missing,
        import_instrument: None,
        catalog: None,
        origin: NativeLibraryOrigin {
            sample_id: Some("original-donor".into()),
            sample_name: Some("Original donor".into()),
            specimen: None,
            identity: row.identity.clone(),
            owner_acquisition: None,
        },
    }
}
fn entry(id: &str, r: &NativeLibraryRecord) -> (ImportedRecord, NativeLibraryRecord) {
    (
        ImportedRecord {
            instance_id: id.into(),
            record_json: serde_json::to_string(r).unwrap(),
        },
        r.clone(),
    )
}
#[test]
fn new_dye_has_independent_numeric_matrix_identity_residual_and_immutable_catalog() {
    let (mut setup, mut palette, model) = fixture();
    let r = record(&setup, "Y");
    let bytes = serde_json::to_vec(&r).unwrap();
    import_rows(
        &mut setup,
        &mut palette,
        vec![entry("i1", &r)],
        &preparation(),
    )
    .unwrap();
    let next = setup.rebuild(&palette, &model).unwrap();
    // X [1,.5] gains [2,1] normal C1 => [1,.25]. Y [.2,1]
    // gains [2,1] normal C2 => [.4,1]. Independent linear-gain oracle.
    assert_eq!(next.matrix, vec![vec![1., 0.4], vec![0.25, 1.]]);
    assert_eq!(setup.residual_matrix, vec![vec![1., 0.], vec![0., 1.]]);
    assert_eq!(next.source_channels.as_ref().unwrap()[1].range, 16777216.);
    palette.set_available(&next);
    setup.validate(&palette, &next).unwrap();
    let imported = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap()
        .iter()
        .find(|r| r.dye == "Y")
        .unwrap();
    assert_eq!(
        serde_json::to_vec(imported.imported_from.as_ref().unwrap()).unwrap(),
        bytes
    );
    assert_eq!(
        imported.reference.height.as_ref().unwrap().spectra[0].values,
        Some(vec![0.4, 1.])
    );
    let reopened: crate::frozen_references::FrozenReferenceSetup =
        serde_json::from_slice(&serde_json::to_vec(&setup).unwrap()).unwrap();
    reopened.validate(&palette, &next).unwrap();
    assert_eq!(
        serde_json::to_vec(&reopened).unwrap(),
        serde_json::to_vec(&setup).unwrap()
    );
}
#[test]
fn duplicate_catalog_records_are_distinct_unselected_instances() {
    let (mut setup, mut palette, model) = fixture();
    let r = record(&setup, "X");
    import_rows(
        &mut setup,
        &mut palette,
        vec![entry("i1", &r), entry("i2", &r)],
        &preparation(),
    )
    .unwrap();
    let rows = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap();
    let imports = rows
        .iter()
        .filter(|r| r.imported_from.is_some())
        .collect::<Vec<_>>();
    assert_eq!(imports.len(), 2);
    assert!(!imports[0].selected && !imports[1].selected);
    assert_ne!(imports[0].identity, imports[1].identity);
    assert_eq!(imports[1].source_name, "Library source(1)");
    assert_eq!(setup.selected["X-H"], "first");
    let next = setup.rebuild(&palette, &model).unwrap();
    assert_eq!(next.matrix, vec![vec![1.], vec![0.25]]);
    palette.set_available(&next);
    setup.validate(&palette, &next).unwrap();
}
#[test]
fn empty_master_then_import_reseeds_frame_and_replaces_vacant_declaration() {
    let (mut setup, mut palette, model) = fixture();
    let r = record(&setup, "X");
    // Equivalent fully vacant state with retained X declaration, prepared via the
    // normal removal transition to ensure gain fields/residual are truly cleared.
    for id in ["first", "second"] {
        remove::remove_row(
            &mut setup,
            &mut palette,
            &NativeSetupIdentity::Control {
                sample_id: id.into(),
            },
        )
        .unwrap();
    }
    assert!(setup
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap()
        .is_empty());
    import_rows(
        &mut setup,
        &mut palette,
        vec![entry("after-empty", &r)],
        &preparation(),
    )
    .unwrap();
    assert!(setup
        .native_calibration
        .as_ref()
        .unwrap()
        .vacant_sources
        .is_empty());
    assert_eq!(setup.sources[0].options.len(), 1);
    let next = setup.rebuild(&palette, &model).unwrap();
    assert_eq!(next.matrix, vec![vec![0.4], vec![1.]]);
    palette.set_available(&next);
    setup.validate(&palette, &next).unwrap();
}
#[test]
fn unstained_owner_and_af_collisions_rename_both_payload_and_declarations() {
    let (mut setup, mut palette, model) = fixture();
    let mut r = record(&setup, "cells");
    r.is_unstained = true;
    r.reference = super::tests::refs();
    r.reference.unstained_controls = std::collections::BTreeMap::from([("cells".into(), 1)]);
    let spectrum = &mut r.reference.height.as_mut().unwrap().spectra[0];
    spectrum.dye = Some("X".into());
    spectrum.parameter = Some("X-H".into());
    spectrum.auto_fluorescence = Some(true);
    spectrum.unstained_owner = Some("cells".into());
    spectrum.values = Some(vec![0.2, 1.]);
    spectrum.normalize_channel = Some("C2".into());
    import_rows(
        &mut setup,
        &mut palette,
        vec![entry("bg1", &r), entry("bg2", &r)],
        &preparation(),
    )
    .unwrap();
    assert_eq!(
        palette
            .owners
            .iter()
            .map(|o| o.name.as_str())
            .collect::<Vec<_>>(),
        vec!["cells", "cells(1)"]
    );
    assert_eq!(palette.owners[0].af, vec!["X(1)-H"]);
    assert_eq!(palette.owners[1].af, vec!["X(2)-H"]);
    assert_eq!(palette.active_owner, None);
    let rows = setup
        .native_calibration
        .as_ref()
        .unwrap()
        .setup_inventory
        .as_ref()
        .unwrap();
    let second = rows.iter().find(|r| r.dye == "cells(1)").unwrap();
    let bg = &second.reference.height.as_ref().unwrap().backgrounds[0];
    assert_eq!(bg.name.as_deref(), Some("Bg-cells(1)"));
    assert_eq!(bg.parameter.as_deref(), Some("Bg-cells(1)-H"));
    assert_eq!(bg.values, Some(vec![-4., 3.]));
    let next = setup.rebuild(&palette, &model).unwrap();
    palette.set_available(&next);
    setup.validate(&palette, &next).unwrap();
    assert!(second
        .imported_from
        .as_ref()
        .unwrap()
        .same_content(&r)
        .unwrap());
}
#[test]
fn imported_snapshot_authority_and_signed_background_cannot_be_forged_on_reopen() {
    let (mut setup, mut palette, model) = fixture();
    let r = record(&setup, "Y");
    import_rows(
        &mut setup,
        &mut palette,
        vec![entry("i1", &r)],
        &preparation(),
    )
    .unwrap();
    let next = setup.rebuild(&palette, &model).unwrap();
    palette.set_available(&next);
    let value = serde_json::to_value(&setup).unwrap();
    let index = value["native_calibration"]["setup_inventory"]
        .as_array()
        .unwrap()
        .iter()
        .position(|r| r["imported_from"].is_object())
        .unwrap();
    let mut bad = value.clone();
    bad["native_calibration"]["setup_inventory"][index]["imported_from"]["reference"]["height"]
        ["new_numeric_field"] = serde_json::json!([1, 2]);
    assert!(serde_json::from_value::<crate::frozen_references::FrozenReferenceSetup>(bad).is_err());
    let mut bad = value;
    bad["native_calibration"]["setup_inventory"][index]
        .as_object_mut()
        .unwrap()
        .remove("imported_from");
    let invalid: crate::frozen_references::FrozenReferenceSetup =
        serde_json::from_value(bad).unwrap();
    assert!(invalid
        .validate(&palette, &next)
        .unwrap_err()
        .contains("exact catalog snapshot"));
}
#[test]
fn child_confirmation_adds_ordinary_before_unstained_even_when_user_added_background_first() {
    let (mut setup, mut palette, model) = fixture();
    let ordinary = record(&setup, "Q");
    let mut unstained = record(&setup, "cells");
    unstained.is_unstained = true;
    unstained.reference = super::tests::refs();
    let spectrum = &mut unstained.reference.height.as_mut().unwrap().spectra[0];
    spectrum.dye = Some("Q".into());
    spectrum.parameter = Some("Q-H".into());
    spectrum.unstained_owner = Some("cells".into());
    spectrum.auto_fluorescence = Some(true);
    spectrum.values = Some(vec![0.2, 1.]);
    spectrum.normalize_channel = Some("C2".into());
    import_rows(
        &mut setup,
        &mut palette,
        vec![
            entry("background-first", &unstained),
            entry("ordinary-second", &ordinary),
        ],
        &preparation(),
    )
    .unwrap();
    assert_eq!(palette.owners[0].af, vec!["Q(1)-H"]);
    let next = setup.rebuild(&palette, &model).unwrap();
    assert_eq!(next.matrix, vec![vec![1., 0.4], vec![0.25, 1.]]);
    palette.set_available(&next);
    setup.validate(&palette, &next).unwrap();
}
