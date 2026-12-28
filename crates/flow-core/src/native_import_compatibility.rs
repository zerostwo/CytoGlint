//! Read-only native reference import preflight. Hard compatibility, optional
//! catalog filtering and gain confirmation are independent results. This never
//! adapts a reference, mutates a sample, or imports a source row.
use crate::{
    ncf_acquisition_calibration, ncf_acquisition_effective,
    ncf_acquisition_instrument::instrument_linear_gain,
    ncf_import_channels::NativeImportChannels,
    ncf_import_instrument::{
        SavedImportInstrument, SavedImportInstrumentContext, SavedImportInstrumentKind,
    },
    ncf_saved_state::SavedField,
    ncf_spectral::{SavedReferencePulse, SavedReferenceSpectra},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Map = BTreeMap<String, f64>;
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InstrumentEdition {
    Research,
    ClinicalChinese,
    ClinicalOther,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ImportOptions {
    /// None evaluates all known edition branches; a differing result is unknown.
    pub edition: Option<InstrumentEdition>,
    pub serial_number: Option<String>,
    pub exact_gains: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportCandidate {
    pub instrument: SavedField<SavedImportInstrumentContext>,
    pub reference: SavedReferenceSpectra,
    /// Decoded(None) is a known absent emission, not missing evidence.
    pub emission_channel: SavedField<Option<String>>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportTarget {
    pub instrument: SavedField<SavedImportInstrumentContext>,
    pub channels: SavedField<NativeImportChannels>,
    pub instrument_linear_gain: SavedField<bool>,
    pub laser_powers: SavedField<Map>,
    pub channel_gains: SavedField<Map>,
    pub native_import_allowed: SavedField<bool>,
    /// This API currently resolves acquired graphs only. Data-less targets need
    /// a separately verified running-system instrument context.
    pub has_data: bool,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Pass,
    Incompatible,
    Unavailable,
    FilteredOut,
    ConfirmationRequired,
    NotRequested,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportCheck {
    pub code: String,
    pub status: CheckStatus,
    pub detail: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportCompatibility {
    pub outcome: CheckStatus,
    pub checks: Vec<ImportCheck>,
    pub candidate_channels: Vec<i32>,
    pub candidate_checked_lasers: Vec<i32>,
}
fn known<'a, T>(v: &'a SavedField<T>, name: &str) -> Result<&'a T, String> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Missing => Err(format!("Missing {name}")),
        SavedField::Null => Err(format!("Null {name}")),
        SavedField::Invalid { error } => Err(format!("Invalid {name}: {error}")),
    }
}
fn saved<T>(r: Result<T, String>) -> SavedField<T> {
    match r {
        Ok(value) => SavedField::Decoded { value },
        Err(error) => SavedField::Invalid { error },
    }
}
fn clone_field<T: Clone>(v: &SavedField<T>) -> SavedField<T> {
    v.clone()
}

impl ImportTarget {
    /// Caller must establish that this graph belongs to a stored acquisition
    /// (native HasData is SampleData presence, not positive event count).
    pub fn from_acquired_graph(bytes: &[u8]) -> Result<Self, String> {
        let d = crate::nrbf::parse(bytes)?;
        let graph = d.root()?.as_class().ok_or("Expected SampleGraph")?;
        let raw = ncf_acquisition_calibration::inspect(&d, graph)?;
        let effective = ncf_acquisition_effective::resolve_graph(bytes)?;
        let native_import_allowed = saved((|| {
            let config = known(&raw.channels, "target channel configuration")?;
            let third = match &config.third_party {
                SavedField::Missing => false,
                f => *known(f, "third-party flag")?,
            };
            let unmixed = match graph
                .member("_onlyUnmixedData")
                .map(|v| d.resolve(v))
                .transpose()?
            {
                None => false,
                Some(crate::nrbf::Value::Primitive(crate::nrbf::Primitive::Boolean(value))) => {
                    *value
                }
                _ => return Err("Invalid only-unmixed input flag".into()),
            };
            Ok(!third && !unmixed)
        })());
        let laser_powers = saved((|| {
            let rows = known(&raw.laser_settings, "target laser settings")?;
            let config = known(&raw.channels, "target channel configuration")?;
            let unchecked = match &config.unchecked_lasers {
                SavedField::Missing | SavedField::Null => None,
                f => Some(known(f, "unchecked lasers")?.as_slice()),
            };
            // A known empty/fully excluded settings collection is an empty
            // dictionary for this native predicate, not a null dictionary.
            Ok(
                ncf_acquisition_effective::laser_maps(Some(rows), unchecked)?
                    .target
                    .laser_powers
                    .unwrap_or_default(),
            )
        })());
        let channel_gains = match &effective.gains {
            SavedField::Decoded { value } => SavedField::Decoded {
                value: value.channel_gains.clone(),
            },
            SavedField::Missing => SavedField::Missing,
            SavedField::Null => SavedField::Null,
            SavedField::Invalid { error } => SavedField::Invalid {
                error: error.clone(),
            },
        };
        Ok(Self {
            instrument: effective.import_instrument,
            channels: effective.import_channels,
            instrument_linear_gain: saved(
                known(&effective.instrument, "target instrument").and_then(instrument_linear_gain),
            ),
            laser_powers,
            channel_gains,
            native_import_allowed,
            has_data: true,
        })
    }
}
fn identity(i: &SavedImportInstrument) -> Result<(i32, i32), String> {
    let mut kind = *known(&i.novo_cyte_type, "instrument type")?;
    if kind == 0 && i.kind == SavedImportInstrumentKind::Full {
        kind = if *known(&i.for_cyte2, "historical ForCyte2")? {
            2
        } else {
            1
        };
    }
    if !(1..=6).contains(&kind) {
        return Err("Unknown instrument type".into());
    }
    let mut sub = if kind == 3 {
        *known(&i.advanteon_type, "instrument subtype")?
    } else {
        0
    };
    if i.kind == SavedImportInstrumentKind::Full && kind == 3 && sub == 0 {
        sub = 1
    }
    if !(0..=2).contains(&sub) {
        return Err("Unknown instrument subtype".into());
    }
    Ok((kind, sub))
}
fn family((kind, sub): (i32, i32), edition: InstrumentEdition) -> i32 {
    match (kind, edition) {
        (6, InstrumentEdition::Research | InstrumentEdition::ClinicalChinese) => 2,
        (3, InstrumentEdition::ClinicalOther) if sub == 2 => 7,
        _ => kind,
    }
}
fn config(i: &SavedImportInstrument) -> Result<String, String> {
    let value = match &i.config_name {
        SavedField::Null if i.kind == SavedImportInstrumentKind::Full => "(unnamed)",
        f => known(f, "instrument configuration")?,
    };
    let value = if value.is_empty() && i.kind == SavedImportInstrumentKind::Full {
        "(unnamed)"
    } else {
        value
    };
    Ok(if value.contains("Default") {
        "UVBYR".into()
    } else {
        value.into()
    })
}
fn instrument(
    f: &SavedField<SavedImportInstrumentContext>,
) -> Result<&SavedImportInstrument, String> {
    crate::ncf_import_instrument::validate_archive(f)?;
    known(
        known(f, "instrument context")?.preferred(),
        "preferred source instrument",
    )
}
fn physical(name: &str) -> Result<i32, String> {
    let id = crate::ncf_setup_emission::enum_id(name)
        .ok_or_else(|| format!("Unknown physical channel {name}"))?;
    if !matches!(id,1..=33|108..=114|205..=208|309..=318|407..=411|509..=519) {
        return Err(format!("Unsupported physical fluorescence channel {name}"));
    }
    Ok(id)
}
fn laser(id: i32) -> i32 {
    match id {
        1..=5 | 19 | 22 | 108..=114 => 1,
        6 | 7 | 20 | 24 | 205..=208 => 2,
        8..=13 | 21 | 23 | 309..=318 => 0,
        14..=18 | 25 | 407..=411 => 3,
        _ => 4,
    }
}
fn laser_name(id: i32) -> &'static str {
    match id {
        0 => "nm405",
        1 => "nm488",
        2 => "nm640",
        3 => "nm561",
        4 => "nm349",
        _ => "unknown",
    }
}
fn layout(r: &SavedReferenceSpectra) -> Result<Vec<i32>, String> {
    let pulse = r
        .height
        .iter()
        .chain(r.area.iter())
        .find(|p| !p.channels.is_empty() && !p.channel_parameters.is_empty());
    pulse.map_or(Ok(vec![]), |p| {
        p.channels.iter().map(|s| physical(s)).collect()
    })
}
fn finite_map<'a>(f: &'a SavedField<Map>, name: &str) -> Result<&'a Map, String> {
    let map = known(f, name)?;
    if map.len() > 10000 || map.iter().any(|(k, v)| k.len() > 4096 || !v.is_finite()) {
        return Err(format!("Invalid {name}"));
    }
    Ok(map)
}
fn check(
    checks: &mut Vec<ImportCheck>,
    code: &str,
    result: Result<bool, String>,
    negative: CheckStatus,
    detail: &str,
) {
    let (status, detail) = match result {
        Ok(true) => (CheckStatus::Pass, detail.into()),
        Ok(false) => (negative, detail.into()),
        Err(error) => (CheckStatus::Unavailable, error),
    };
    checks.push(ImportCheck {
        code: code.into(),
        status,
        detail,
    });
}
/// Does not mark a candidate importable when any required check is unknown.
/// An eligible report is still not execution of subset/adaptation or sample Apply.
pub fn evaluate(c: &ImportCandidate, t: &ImportTarget, o: &ImportOptions) -> ImportCompatibility {
    use CheckStatus::*;
    let mut checks = vec![];
    check(
        &mut checks,
        "reference_shape",
        crate::native_copied_calibration::validate_signed_layout(&c.reference).map(|_| true),
        Incompatible,
        "Reference layout and signed values are structurally valid",
    );
    check(
        &mut checks,
        "target_authority",
        if t.has_data {
            Ok(true)
        } else {
            Err("Data-less import requires verified current system instrument evidence".into())
        },
        Incompatible,
        "Target is a stored acquisition",
    );
    check(
        &mut checks,
        "target_kind",
        known(&t.native_import_allowed, "native import availability").copied(),
        Incompatible,
        "Native import excludes third-party and only-unmixed inputs",
    );
    let source = instrument(&c.instrument);
    let target = instrument(&t.instrument);
    check(
        &mut checks,
        "instrument_family",
        (|| {
            let a = identity(source.as_ref().map_err(Clone::clone)?)?;
            let b = identity(target.as_ref().map_err(Clone::clone)?)?;
            if let Some(e) = o.edition {
                return Ok(family(a, e) == family(b, e));
            }
            let results = [
                InstrumentEdition::Research,
                InstrumentEdition::ClinicalChinese,
                InstrumentEdition::ClinicalOther,
            ]
            .map(|e| family(a, e) == family(b, e));
            if results.iter().any(|r| *r != results[0]) {
                Err("Instrument equivalence depends on unspecified clinical/Chinese edition".into())
            } else {
                Ok(results[0])
            }
        })(),
        Incompatible,
        "Compare native instrument-name families",
    );
    check(
        &mut checks,
        "configuration",
        (|| {
            Ok(config(source.as_ref().map_err(Clone::clone)?)?
                == config(target.as_ref().map_err(Clone::clone)?)?)
        })(),
        Incompatible,
        "Compare source-backed normalized configurations",
    );
    let channels = layout(&c.reference);
    let lasers = channels
        .as_ref()
        .map(|ids| ids.iter().map(|id| laser(*id)).collect::<BTreeSet<_>>())
        .map_err(Clone::clone);
    check(
        &mut checks,
        "physical_lasers",
        (|| {
            let present = &known(&t.channels, "target enabled-channel evidence")?.present_laser_ids;
            Ok(lasers
                .as_ref()
                .map_err(|e| (*e).clone())?
                .iter()
                .all(|id| present.contains(id)))
        })(),
        Incompatible,
        "Every checked candidate laser must exist in target hardware",
    );
    check(
        &mut checks,
        "channel_coverage",
        (|| {
            let enabled =
                &known(&t.channels, "target enabled-channel evidence")?.enabled_channel_ids;
            Ok(enabled
                .iter()
                .all(|id| channels.as_ref().is_ok_and(|c| c.contains(id)))
                && channels.is_ok())
        })(),
        Incompatible,
        "Candidate covers every enabled target fluorescence channel",
    );
    if let Err(error) = &channels {
        checks.last_mut().unwrap().status = Unavailable;
        checks.last_mut().unwrap().detail = error.clone();
    }
    check(
        &mut checks,
        "emission",
        (|| {
            let value = known(&c.emission_channel, "candidate emission authority")?;
            let Some(name) = value.as_deref().filter(|s| !s.is_empty()) else {
                return Ok(true);
            };
            let id = physical(name)?;
            Ok(known(&t.channels, "target enabled-channel evidence")?
                .enabled_channel_ids
                .contains(&id))
        })(),
        Incompatible,
        "Nonempty candidate emission belongs to enabled target channels",
    );
    check(
        &mut checks,
        "laser_power",
        (|| {
            let target = finite_map(&t.laser_powers, "target laser powers")?;
            let source = match &c.reference.calibration.laser_powers {
                SavedField::Null => return Ok(false),
                f => finite_map(f, "candidate laser powers")?,
            };
            let checked = lasers.as_ref().map_err(|e| (*e).clone())?;
            Ok(target.iter().all(|(name, value)| {
                checked.iter().any(|id| laser_name(*id) == name)
                    && source
                        .get(name)
                        .is_some_and(|other| (*other - *value).abs() <= 0.0001)
            }))
        })(),
        Incompatible,
        "Checked source laser powers match target within 0.0001",
    );
    check(
        &mut checks,
        "linear_gain_mode",
        (|| {
            Ok(
                known(&c.reference.calibration.linear_gain, "reference gain mode")?
                    == known(&t.instrument_linear_gain, "target instrument gain mode")?,
            )
        })(),
        Incompatible,
        "Reference mode matches instrument capability mode",
    );
    if let Some(serial) = &o.serial_number {
        check(
            &mut checks,
            "serial_filter",
            source
                .as_ref()
                .map_err(Clone::clone)
                .and_then(|s| Ok(known(&s.serial_number, "source serial number")? == serial)),
            FilteredOut,
            "Match the requested serial number",
        );
    } else {
        checks.push(ImportCheck {
            code: "serial_filter".into(),
            status: NotRequested,
            detail: "All serial numbers".into(),
        })
    }
    if o.exact_gains {
        check(
            &mut checks,
            "exact_gain_filter",
            (|| {
                let source = match &c.reference.calibration.channel_gains {
                    SavedField::Null => return Ok(false),
                    f => finite_map(f, "candidate current gains")?,
                };
                if source.is_empty() {
                    return Ok(false);
                }
                let target = match &t.channel_gains {
                    SavedField::Null => return Ok(true),
                    f => finite_map(f, "target current gains")?,
                };
                Ok(target.iter().all(|(k, v)| source.get(k) == Some(v)))
            })(),
            FilteredOut,
            "Exact gain filter compares target keys against a nonempty source map",
        );
    } else {
        checks.push(ImportCheck {
            code: "exact_gain_filter".into(),
            status: NotRequested,
            detail: "Exact gain filter disabled".into(),
        })
    }
    check(
        &mut checks,
        "large_gain_difference",
        (|| {
            if matches!(t.channel_gains, SavedField::Null)
                || matches!(
                    c.reference.calibration.origin_channel_gains,
                    SavedField::Null
                )
            {
                return Ok(true);
            }
            let target = finite_map(&t.channel_gains, "target gains for warning")?;
            let origin = finite_map(
                &c.reference.calibration.origin_channel_gains,
                "source original gains for warning",
            )?;
            Ok(!target.iter().any(|(k, v)| {
                origin
                    .get(k)
                    .is_some_and(|a| *a != 0. && (*a - *v).abs() > 100. && (*a < 200. || *v < 200.))
            }))
        })(),
        ConfirmationRequired,
        "Original gain difference >100 with either gain <200 needs confirmation",
    );
    let outcome = [Incompatible, Unavailable, FilteredOut, ConfirmationRequired]
        .into_iter()
        .find(|s| checks.iter().any(|c| c.status == *s))
        .unwrap_or(Pass);
    ImportCompatibility {
        outcome,
        checks,
        candidate_channels: channels.unwrap_or_default(),
        candidate_checked_lasers: lasers.unwrap_or_default().into_iter().collect(),
    }
}

fn spectrum_emission(p: &SavedReferencePulse, dye: &str) -> Option<Option<String>> {
    let parameter = p
        .spectra
        .iter()
        .find(|s| s.dye.as_deref() == Some(dye))?
        .parameter
        .as_deref()
        .filter(|p| !p.is_empty())?;
    p.spectra
        .iter()
        .find(|s| s.parameter.as_deref() == Some(parameter))
        .map(|s| s.emission_channel.clone())
}
impl ImportCandidate {
    /// FlowForge's catalog consists of archived setup snapshots, not recovered
    /// vendor DB IDs. Like native setup-to-library conversion, a non-NonFL
    /// setup emission is an explicit override; otherwise derive from references.
    pub fn from_library(record: &crate::native_library::NativeLibraryRecord) -> Self {
        let emission_channel = if record.is_unstained {
            SavedField::Decoded { value: None }
        } else {
            saved((|| {
                let emission = known(&record.emission, "saved setup emission")?;
                if emission.channel_id != 0 {
                    return Ok(Some(crate::ncf_acquisition_selection::channel_name(
                        emission.channel_id,
                    )));
                }
                Ok(record
                    .reference
                    .height
                    .as_ref()
                    .and_then(|p| spectrum_emission(p, &record.dye))
                    .or_else(|| {
                        record
                            .reference
                            .area
                            .as_ref()
                            .and_then(|p| spectrum_emission(p, &record.dye))
                    })
                    .flatten())
            })())
        };
        Self {
            instrument: record
                .import_instrument
                .as_ref()
                .map(clone_field)
                .unwrap_or(SavedField::Missing),
            reference: record.reference.clone(),
            emission_channel,
        }
    }
}
