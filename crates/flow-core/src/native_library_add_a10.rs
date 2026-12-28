//! Source-backed SpectraLibraryItem.CheckLaserPowers readback callback. Pure:
//! the caller applies derived power metadata only to a catalog output clone.
use super::{known, Evidence};
use crate::{
    native_library::NativeLibraryRecord,
    ncf_acquisition_instrument::{
        self as acquisition, SavedAcquisitionInstrument, SavedInstrumentLaser,
    },
    ncf_import_instrument::{SavedImportInstrument, SavedImportInstrumentKind},
    ncf_saved_state::SavedField,
};
use std::collections::{BTreeMap, BTreeSet};

type Map = BTreeMap<String, f64>;
pub(super) type ReadbackPowers = (SavedField<Map>, SavedField<Map>);
fn adapter(
    i: &SavedImportInstrument,
    include_lasers: bool,
) -> Evidence<SavedAcquisitionInstrument> {
    let lasers = if include_lasers {
        let config = known(&i.laser_config, "A10 callback laser configuration")?;
        let rows = known(&config.rows, "A10 callback laser rows")?;
        let mut lasers = Vec::new();
        for row in rows {
            let row = known(row, "A10 callback laser row")?;
            lasers.push(SavedInstrumentLaser {
                id: row.id.clone(),
                location: row.location.clone(),
                power: row.power.clone(),
                unprojected_fields: vec![],
            });
        }
        SavedField::Decoded { value: lasers }
    } else {
        SavedField::Missing
    };
    Ok(SavedAcquisitionInstrument {
        for_cyte2: i.for_cyte2.clone(),
        novo_cyte_type: i.novo_cyte_type.clone(),
        system_information: i.system_information.clone(),
        pmts: SavedField::Missing,
        lasers,
        fsc_trigger_location: SavedField::Missing,
        ssc_trigger_location: SavedField::Missing,
        unprojected_fields: vec![],
    })
}
/// GetFLChannelID differs from Enum.Parse: legacy FL<n> is supported, while
/// numeric-only and unknown strings map to NonFL and use the trigger laser.
fn channel_id(s: &str) -> i32 {
    if let Some(n) = s.strip_prefix("FL") {
        let n = n.trim().parse::<i32>().unwrap_or(0);
        return if n > 13 { 0 } else { n };
    }
    match s {
        "VSSC" => return -3,
        "FSC" => return -2,
        "SSC" => return -1,
        "NonFL" => return 0,
        _ => {}
    }
    for (prefix, limit) in [("BL", 14), ("RL", 8), ("VL", 18), ("YL", 11), ("UV", 19)] {
        if let Some(n) = s.strip_prefix(prefix).and_then(|s| s.parse::<i32>().ok()) {
            if !(1..=limit).contains(&n) || s != format!("{prefix}{n}") {
                continue;
            }
            return match (prefix, n) {
                ("BL", 1..=5) => n,
                ("BL", 6) => 19,
                ("BL", 7) => 22,
                ("BL", _) => 100 + n,
                ("RL", 1..=2) => 5 + n,
                ("RL", 3) => 20,
                ("RL", 4) => 24,
                ("RL", _) => 200 + n,
                ("VL", 1..=6) => 7 + n,
                ("VL", 7) => 21,
                ("VL", 8) => 23,
                ("VL", _) => 300 + n,
                ("YL", 1..=5) => 13 + n,
                ("YL", 6) => 25,
                ("YL", _) => 400 + n,
                ("UV", 1..=8) => 25 + n,
                ("UV", _) => 500 + n,
                _ => 0,
            };
        }
    }
    0
}
fn has_fixed_laser(id: i32) -> bool {
    matches!(id,-3|1..=33|108..=114|205..=208|309..=318|407..=411|509..=519)
}
fn packed(map: Map) -> SavedField<Map> {
    if map.is_empty() {
        SavedField::Null
    } else {
        SavedField::Decoded { value: map }
    }
}

pub(super) fn powers(record: &NativeLibraryRecord) -> Evidence<Option<ReadbackPowers>> {
    // A non-null dictionary makes the callback a no-op, even if empty.
    if matches!(
        record.reference.calibration.laser_powers,
        SavedField::Decoded { .. }
    ) {
        return Ok(None);
    }
    let context = known(
        record
            .import_instrument
            .as_ref()
            .ok_or("Missing A10 callback instrument context")?,
        "A10 callback instrument context",
    )?;
    // This callback prefers full; library display-name matching prefers Lite.
    let (instrument, full) = match &context.full {
        SavedField::Decoded { value } => (value, true),
        SavedField::Missing | SavedField::Null => {
            (known(&context.lite, "A10 callback Lite instrument")?, false)
        }
        SavedField::Invalid { .. } => return Err("Invalid A10 callback full instrument".into()),
    };
    powers_for(record, instrument, full)
}

fn persisted_powers(record: &NativeLibraryRecord) -> Evidence<Option<ReadbackPowers>> {
    if matches!(
        record.reference.calibration.laser_powers,
        SavedField::Decoded { .. }
    ) {
        return Ok(None);
    }
    let context = known(
        record
            .import_instrument
            .as_ref()
            .ok_or("Missing A10 persistence instrument context")?,
        "A10 persistence instrument context",
    )?;
    // New reference rows store CytometerLiteInfo; DB readback sets Full=null.
    // A Full fallback is the source for CreateCytometerLiteInfo, retaining its
    // known A10 trigger-location repair but removing the old-firmware gate.
    let instrument = known(
        context.preferred(),
        "A10 persisted Lite instrument or Full source",
    )?;
    powers_for(record, instrument, false)
}

fn powers_for(
    record: &NativeLibraryRecord,
    instrument: &SavedImportInstrument,
    full: bool,
) -> Evidence<Option<ReadbackPowers>> {
    if *known(&instrument.novo_cyte_type, "A10 callback instrument type")? != 5 {
        return Ok(None);
    }
    if full && !acquisition::instrument_linear_gain(&adapter(instrument, false)?)? {
        return Ok(None);
    }
    match &record.reference.calibration.laser_powers {
        SavedField::Null => {}
        _ => return Err("Missing or invalid A10 callback source laser-powers state".into()),
    }
    let height = record
        .reference
        .height
        .as_ref()
        .ok_or("A10 callback requires source HeightRefSpectra")?;
    let area = record
        .reference
        .area
        .as_ref()
        .ok_or("A10 callback requires source AreaRefSpectra")?;
    let adapted = adapter(instrument, true)?;
    let settings = acquisition::synthesized_laser_settings(&adapted)?
        .ok_or("A10 callback factory returned no settings")?;
    let mut selected = BTreeSet::new();
    for channel in height.channels.iter().chain(&area.channels) {
        let id = channel_id(channel);
        if instrument.kind == SavedImportInstrumentKind::Lite && !has_fixed_laser(id) {
            return Err("A10 Lite callback requires saved FSC/SSC trigger locations for scatter or unknown channels; those fields are not projected".into());
        }
        selected.insert(acquisition::channel_laser(&adapted, id)?);
    }
    let names = ["nm405", "nm488", "nm640", "nm561", "nm349"];
    let mut powers = BTreeMap::new();
    let mut percentages = BTreeMap::new();
    for setting in settings {
        let id = *known(&setting.id, "A10 callback setting laser id")?;
        if !selected.contains(&id) {
            continue;
        }
        let name = *names
            .get(id as usize)
            .ok_or("Unknown A10 callback laser enum")?;
        let max = *known(&setting.max_power, "A10 callback maximum power")?;
        let pct = *known(&setting.power_percentage, "A10 callback power percentage")?;
        if powers.insert(name.to_owned(), max * pct).is_some() {
            return Err("Duplicate selected A10 laser cannot form the native dictionary".into());
        }
        percentages.insert(name.to_owned(), pct);
    }
    Ok(Some((packed(powers), packed(percentages))))
}

pub(super) fn apply(record: &mut NativeLibraryRecord) -> Evidence<()> {
    if let Some((powers, percentages)) = powers(record)? {
        record.reference.calibration.laser_powers = powers;
        record.reference.calibration.laser_power_percentages = percentages;
    }
    Ok(())
}

/// Inserts serialize the reference directly; replacements first clone the
/// SpectraLibraryItem (running its full-preferred callback). Both are then read
/// from the new Lite instrument table after persistence.
pub(super) fn apply_persistence(record: &mut NativeLibraryRecord, replacing: bool) -> Evidence<()> {
    if replacing {
        apply(record)?;
    }
    if let Some((powers, percentages)) = persisted_powers(record)? {
        record.reference.calibration.laser_powers = powers;
        record.reference.calibration.laser_power_percentages = percentages;
    }
    Ok(())
}
