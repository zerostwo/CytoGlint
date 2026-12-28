//! Acquisition evidence for native FCS recipients, independent of whether the
//! file carries reference spectra. Original metadata is the replay authority.
use crate::{
    fcs_native_acquisition as acquisition,
    model::Dataset,
    native_acquisition::{NativeAcquisition, NativeAcquisitionMap},
    ncf_saved_state::SavedField,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

fn optional<T>(value: Option<T>) -> SavedField<T> {
    value.map_or(SavedField::Null, |value| SavedField::Decoded { value })
}

pub(crate) fn inspect(data: &Dataset) -> Option<NativeAcquisition> {
    // A detector-like name or PnV alone is not a native acquisition record.
    if !(acquisition::keyword(data, "NCCytometerInfo").is_some()
        || data.metadata.contains_key("#NCStatusLaser1")
        || acquisition::keyword(data, "NCFLConfig").is_some())
        || crate::fcs_unmixed::is_only_unmixed(data)
    {
        return None;
    }
    let mut out = NativeAcquisition {
        detector_channels: BTreeMap::new(),
        linear_gain: SavedField::Missing,
        channel_gains: SavedField::Missing,
        height_qc: SavedField::Missing,
        area_qc: SavedField::Missing,
        laser_powers: SavedField::Missing,
        laser_power_percentages: SavedField::Missing,
        provenance: json!({"kind":"fcs_native_acquisition_v1"}),
    };
    let names = match crate::fcs_native_identity::channel_names(data) {
        Ok(names) => names.unwrap_or_else(|| crate::fcs_native_identity::port_names(data)),
        Err(error) => {
            out.channel_gains = SavedField::Invalid { error };
            return Some(out);
        }
    };
    let known: BTreeSet<_> = (1..=519)
        .filter_map(crate::quick_pulse_identity::native_name)
        .collect();
    for parameter in names {
        if let Some(physical) = parameter
            .strip_suffix("-H")
            .or_else(|| parameter.strip_suffix("-A"))
        {
            if known.contains(physical) {
                out.detector_channels
                    .insert(parameter.clone(), physical.into());
            }
        }
    }
    let physical = out.detector_channels.values().cloned().collect();
    match acquisition::decode(data, &physical) {
        Ok(Some(record)) => {
            out.linear_gain = SavedField::Decoded {
                value: record.linear,
            };
            out.channel_gains = SavedField::Decoded {
                value: record.gains,
            };
            out.laser_powers = optional(record.laser_powers);
            out.laser_power_percentages = optional(record.laser_power_percentages);
            out.provenance["instrument_path"] = json!(record.source_kind);
            out.provenance["acquisition"] = record.provenance;
        }
        Ok(None) => {}
        Err(error) => {
            // Decoding failure is evidence unavailability, not permission to
            // substitute a generic instrument or equal source/target settings.
            out.linear_gain = SavedField::Invalid {
                error: error.clone(),
            };
            out.channel_gains = SavedField::Invalid {
                error: error.clone(),
            };
            out.laser_powers = SavedField::Invalid {
                error: error.clone(),
            };
            out.laser_power_percentages = SavedField::Invalid { error };
        }
    }
    let qc = crate::fcs_spectral_calibration::parse_qc(
        data.metadata
            .contains_key("#NCQcGainCoefInfo")
            .then(|| acquisition::keyword(data, "NCQcGainCoefInfo"))
            .flatten(),
    );
    match qc {
        Ok(values) => {
            // Native GetFlChannelParaQcGainCoefs checks the entire H/A roster
            // before splitting. Keep the incomplete source table in provenance;
            // both effective null maps trigger the later reference fallback.
            let complete = values
                .as_ref()
                .filter(|map| out.detector_channels.keys().all(|p| map.contains_key(p)));
            let family = |suffix: &str| -> SavedField<NativeAcquisitionMap> {
                optional(complete.map(|map| {
                    out.detector_channels
                        .keys()
                        .filter(|p| p.ends_with(suffix))
                        .map(|p| (p.clone(), map[p]))
                        .collect()
                }))
            };
            out.height_qc = family("-H");
            out.area_qc = family("-A");
            out.provenance["source_qc"] = json!(values);
            out.provenance["qc_complete"] = json!(complete.is_some());
        }
        Err(error) => {
            out.height_qc = SavedField::Invalid {
                error: error.clone(),
            };
            out.area_qc = SavedField::Invalid { error };
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw() -> Dataset {
        let mut data = crate::fcs::parse_fcs(
            include_bytes!("../../../fixtures/instrument/instrument-fcs-a10.fcs"),
            "raw recipient",
        )
        .unwrap();
        data.metadata.retain(|key, _| {
            !key.starts_with("#NCSpectra")
                && key != "#NCCompMatrixForUnmixed"
                && key != "#NCUnmixType"
        });
        data
    }
    fn decoded<T>(field: &SavedField<T>) -> &T {
        let SavedField::Decoded { value } = field else {
            panic!("expected decoded source field")
        };
        value
    }
    #[test]
    fn raw_native_recipient_has_gain_and_separate_laser_records_without_spectra() {
        let mut data = raw();
        data.metadata.insert(
            "#NCLaserPowerSettings".into(),
            "ID,MaxPower,PowerPercentage\n488nm,200,0.4".into(),
        );
        let context = inspect(&data).unwrap();
        assert_eq!(decoded(&context.channel_gains)["BL1"], 600.);
        assert_eq!(decoded(&context.channel_gains)["BL2"], 502.);
        assert_eq!(decoded(&context.laser_powers)["nm488"], 80.);
        assert_eq!(decoded(&context.laser_power_percentages)["nm488"], 0.4);
        assert_eq!(context.detector_channels["BL1-A"], "BL1");
        assert!(matches!(context.height_qc, SavedField::Null));
        data.metadata
            .insert("#NCUncheckedLaser".into(), "nm488".into());
        let context = inspect(&data).unwrap();
        assert!(matches!(context.laser_powers, SavedField::Null));
        assert!(matches!(context.laser_power_percentages, SavedField::Null));
    }
    #[test]
    fn incomplete_qc_is_not_invented_and_malformed_qc_is_not_absent() {
        let mut data = raw();
        data.metadata.insert(
            "#NCQcGainCoefInfo".into(),
            "QcLotId,test\nQcTime,test\nChannelPara,Gain,Mfi,LotRatio\nBL1-H,2,6,1".into(),
        );
        let context = inspect(&data).unwrap();
        assert!(matches!(context.height_qc, SavedField::Null));
        assert!(matches!(context.area_qc, SavedField::Null));
        assert_eq!(context.provenance["source_qc"]["BL1-H"], 3.);
        data.metadata
            .insert("#NCQcGainCoefInfo".into(), "bad".into());
        assert!(matches!(
            inspect(&data).unwrap().height_qc,
            SavedField::Invalid { .. }
        ));
    }
    #[test]
    fn complete_qc_is_split_by_pulse_without_reference_fallback() {
        let mut data = raw();
        let mut table = "QcLotId,test\nQcTime,test\nChannelPara,Gain,Mfi,LotRatio".to_owned();
        for pulse in ["H", "A"] {
            for detector in 1..=3 {
                table.push_str(&format!(
                    "\nBL{detector}-{pulse},2,{},1",
                    if pulse == "H" { 6 } else { 10 }
                ));
            }
        }
        data.metadata.insert("#NCQcGainCoefInfo".into(), table);
        let context = inspect(&data).unwrap();
        assert_eq!(decoded(&context.height_qc).len(), 3);
        assert_eq!(decoded(&context.area_qc).len(), 3);
        assert_eq!(decoded(&context.height_qc)["BL1-H"], 3.);
        assert_eq!(decoded(&context.area_qc)["BL1-A"], 5.);
        assert_eq!(context.provenance["qc_complete"], true);
    }
    #[test]
    fn malformed_native_carrier_is_not_a_default_instrument() {
        let mut data = raw();
        data.metadata
            .insert("#NCCytometerInfo".into(), "opaque".into());
        let context = inspect(&data).unwrap();
        assert!(matches!(context.linear_gain, SavedField::Invalid { .. }));
        assert!(matches!(context.channel_gains, SavedField::Invalid { .. }));
    }
    #[test]
    fn ordinary_generic_fcs_and_only_unmixed_do_not_authorize_native_calibration() {
        let mut data = raw();
        data.metadata.retain(|key, _| !key.contains("NC"));
        assert!(inspect(&data).is_none());
        let mut data = raw();
        data.metadata.insert("#NCUnmixed".into(), "True".into());
        assert!(inspect(&data).is_none());
    }
}
