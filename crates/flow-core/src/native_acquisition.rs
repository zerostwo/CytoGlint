//! Source-bound acquisition evidence, independent of accepted compensation.
use crate::{
    model::Dataset,
    ncf_saved_state::SavedField,
    ncf_spectral_transition::{SavedGainTarget, SavedLaserTarget},
    spectral_native_projection::NativeSpectralContext,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub type NativeAcquisitionMap = BTreeMap<String, f64>;
pub type AssemblyQc = (Option<NativeAcquisitionMap>, Option<NativeAcquisitionMap>);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeAcquisition {
    pub detector_channels: BTreeMap<String, String>,
    pub linear_gain: SavedField<bool>,
    pub channel_gains: SavedField<NativeAcquisitionMap>,
    pub height_qc: SavedField<NativeAcquisitionMap>,
    pub area_qc: SavedField<NativeAcquisitionMap>,
    pub laser_powers: SavedField<NativeAcquisitionMap>,
    pub laser_power_percentages: SavedField<NativeAcquisitionMap>,
    pub provenance: Value,
}

fn map(
    field: &SavedField<NativeAcquisitionMap>,
    name: &str,
) -> Result<Option<NativeAcquisitionMap>, String> {
    match field {
        SavedField::Null => Ok(None),
        SavedField::Decoded { value } => Ok(Some(value.clone())),
        SavedField::Missing => Err(format!("Native recipient acquisition is missing {name}")),
        SavedField::Invalid { error } => Err(format!(
            "Native recipient acquisition has invalid {name}: {error}"
        )),
    }
}

impl NativeAcquisition {
    /// Raw QC for CreateRefSpectras: a nonempty dictionary is split even if
    /// incomplete; an empty/absent dictionary permits setup-row fallback.
    /// None denotes an older NCF record that did not preserve this distinction.
    pub(crate) fn assembly_qc(&self) -> Result<Option<AssemblyQc>, String> {
        let raw = match self.provenance.get("kind").and_then(Value::as_str) {
            Some("fcs_native_acquisition_v1") => {
                let Some(value) = self.provenance.get("source_qc") else {
                    return Err("Native source assembly QC evidence is unavailable".into());
                };
                serde_json::from_value::<Option<NativeAcquisitionMap>>(value.clone())
                    .map_err(|_| "Native source assembly QC record is invalid")?
            }
            _ if self.provenance.get("recipe").and_then(Value::as_str)
                == Some("ncf-native-acquisition-v1") =>
            {
                let Some(value) = self.provenance.get("source_qc") else {
                    return Ok(None);
                };
                let field =
                    serde_json::from_value::<SavedField<NativeAcquisitionMap>>(value.clone())
                        .map_err(|_| "Native source assembly QC record is invalid")?;
                map(&field, "source assembly QC")?
            }
            _ => return Err("Native source assembly QC provenance is unavailable".into()),
        };
        let Some(raw) = raw.filter(|values| !values.is_empty()) else {
            return Ok(Some((None, None)));
        };
        if raw.len() > 10_000
            || raw
                .iter()
                .any(|(key, value)| key.is_empty() || key.len() > 4096 || !value.is_finite())
        {
            return Err("Native source assembly QC record is invalid".into());
        }
        let family = |suffix: &str| {
            Some(
                raw.iter()
                    .filter(|(key, _)| {
                        key.ends_with(suffix) && self.detector_channels.contains_key(*key)
                    })
                    .map(|(key, value)| (key.clone(), *value))
                    .collect(),
            )
        };
        Ok(Some((family("-H"), family("-A"))))
    }

    pub(crate) fn validate(&self, data: &Dataset) -> Result<(), String> {
        if self.detector_channels.len() > 1024
            || self.detector_channels.iter().any(|(parameter, channel)| {
                parameter.is_empty()
                    || channel.is_empty()
                    || channel.len() > 4096
                    || !data.channels.iter().any(|c| &c.name == parameter)
            })
        {
            return Err(
                "Native acquisition detector identities do not match the original sample".into(),
            );
        }
        for field in [
            &self.channel_gains,
            &self.height_qc,
            &self.area_qc,
            &self.laser_powers,
            &self.laser_power_percentages,
        ] {
            match field {
                SavedField::Decoded { value }
                    if value.len() > 10000
                        || value
                            .iter()
                            .any(|(k, v)| k.is_empty() || k.len() > 4096 || !v.is_finite()) =>
                {
                    return Err("Native acquisition maps require bounded finite values".into())
                }
                SavedField::Invalid { error } if error.is_empty() || error.len() > 16384 => {
                    return Err("Native acquisition diagnostic is invalid".into())
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub(crate) fn resolve(&self, detectors: &[String]) -> Result<NativeSpectralContext, String> {
        if detectors
            .iter()
            .any(|name| !self.detector_channels.contains_key(name))
        {
            return Err("Native recipient acquisition detector layout is incomplete".into());
        }
        let linear_gain = match &self.linear_gain {
            SavedField::Decoded { value } => *value,
            _ => return Err("Native recipient acquisition gain mode is unavailable".into()),
        };
        Ok(NativeSpectralContext {
            gains: SavedGainTarget {
                linear_gain,
                channel_gains: map(&self.channel_gains, "channel gains")?,
                height_qc: map(&self.height_qc, "height QC")?,
                area_qc: map(&self.area_qc, "area QC")?,
            },
            lasers: SavedLaserTarget {
                laser_powers: map(&self.laser_powers, "laser powers")?,
                laser_power_percentages: map(
                    &self.laser_power_percentages,
                    "laser power percentages",
                )?,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn record() -> NativeAcquisition {
        NativeAcquisition {
            detector_channels: BTreeMap::from([("C1-H".into(), "C1".into())]),
            linear_gain: SavedField::Decoded { value: true },
            channel_gains: SavedField::Null,
            height_qc: SavedField::Null,
            area_qc: SavedField::Null,
            laser_powers: SavedField::Null,
            laser_power_percentages: SavedField::Null,
            provenance: serde_json::json!({}),
        }
    }
    #[test]
    fn known_null_is_not_missing_invalid_or_fabricated_identity() {
        let mut source = record();
        let detectors = vec!["C1-H".into()];
        let resolved = source.resolve(&detectors).unwrap();
        assert_eq!(resolved.gains.channel_gains, None);
        assert_eq!(resolved.lasers.laser_power_percentages, None);
        source.height_qc = SavedField::Missing;
        assert!(source
            .resolve(&detectors)
            .unwrap_err()
            .contains("missing height QC"));
        source.height_qc = SavedField::Invalid {
            error: "incomplete acquisition".into(),
        };
        assert!(source
            .resolve(&detectors)
            .unwrap_err()
            .contains("invalid height QC"));
        source.height_qc = SavedField::Decoded {
            value: BTreeMap::new(),
        };
        assert_eq!(
            source.resolve(&detectors).unwrap().gains.height_qc,
            Some(BTreeMap::new())
        );
        assert!(source.resolve(&["C2-H".into()]).is_err());
    }

    #[test]
    fn source_assembly_qc_distinguishes_empty_partial_and_historical_evidence() {
        let mut source = record();
        source.provenance =
            serde_json::json!({"kind":"fcs_native_acquisition_v1","source_qc":{"C1-H":2.}});
        assert_eq!(
            source.assembly_qc().unwrap(),
            Some((
                Some(BTreeMap::from([("C1-H".into(), 2.)])),
                Some(BTreeMap::new())
            ))
        );
        // A nonempty raw dictionary outside the selected panel means empty
        // split maps, not permission to substitute an alternative's QC.
        source.provenance["source_qc"] = serde_json::json!({"other-H":3.});
        assert_eq!(
            source.assembly_qc().unwrap(),
            Some((Some(BTreeMap::new()), Some(BTreeMap::new())))
        );
        for raw in [serde_json::json!(null), serde_json::json!({})] {
            source.provenance["source_qc"] = raw;
            assert_eq!(source.assembly_qc().unwrap(), Some((None, None)));
        }
        source.provenance = serde_json::json!({"recipe":"ncf-native-acquisition-v1"});
        assert_eq!(source.assembly_qc().unwrap(), None);
        source.provenance["source_qc"] =
            serde_json::json!({"status":"decoded","value":{"C1-H":4.}});
        assert_eq!(
            source.assembly_qc().unwrap().unwrap().0.unwrap()["C1-H"],
            4.
        );
        source.provenance["source_qc"] =
            serde_json::json!({"status":"invalid","error":"unreadable"});
        assert!(source.assembly_qc().is_err());
    }
}
