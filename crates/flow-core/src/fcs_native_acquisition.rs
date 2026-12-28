//! Reconstruct acquisition coordinates from an inert instrument snapshot and
//! ordered FCS parameter records. No vendor code or deserialization is executed.
use crate::{fcs_instrument::InstrumentSnapshot, model::Dataset};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct Acquisition {
    pub gains: BTreeMap<String, f64>,
    pub linear: bool,
    pub laser_powers: Option<BTreeMap<String, f64>>,
    pub laser_power_percentages: Option<BTreeMap<String, f64>>,
    pub provenance: Value,
    pub source_kind: &'static str,
}

pub(crate) struct InstrumentSource {
    pub instrument: InstrumentSnapshot,
    pub kind: &'static str,
    pub provenance: Value,
}

pub(crate) fn keyword<'a>(data: &'a Dataset, name: &str) -> Option<&'a str> {
    [format!("${name}"), format!("#{name}"), name.into()]
        .iter()
        .find_map(|k| data.metadata.get(k).map(String::as_str))
}

pub(crate) fn instrument_source(data: &Dataset) -> Result<Option<InstrumentSource>, String> {
    let has_legacy = data.metadata.contains_key("#NCStatusLaser1");
    let mut snapshot_error = None;
    if let Some(carrier) = keyword(data, "NCCytometerInfo").filter(|s| !s.trim().is_empty()) {
        match crate::fcs_instrument::decode(carrier) {
            Ok(instrument) => {
                return Ok(Some(InstrumentSource {
                    instrument,
                    kind: "decoded_native_snapshot",
                    provenance: json!({"kind":"decoded_native_snapshot"}),
                }))
            }
            Err(error) if has_legacy => snapshot_error = Some(error),
            Err(error) => return Err(error),
        }
    }
    if !has_legacy {
        return Ok(None);
    }
    let mut fields = vec![];
    let mut parse = |name: String| {
        let raw = keyword(data, &name);
        let value = raw.and_then(|s| number_text(s).and_then(|s| s.parse::<f64>().ok()));
        let state = match value {
            None if raw.is_none() => "absent",
            None => "unparseable",
            Some(v) if v == f64::NEG_INFINITY => "not_present",
            Some(v) if v.is_nan() => "unknown_present",
            Some(v) if v.is_infinite() => "invalid_infinite",
            Some(_) => "finite",
        };
        fields.push(
            json!({"keyword":name,"raw":raw,"state":state,"value":value.filter(|v|v.is_finite())}),
        );
        value.unwrap_or(f64::NEG_INFINITY)
    };
    let lasers = std::array::from_fn(|i| parse(format!("NCStatusLaser{}", i + 1)));
    let pmts = std::array::from_fn(|i| parse(format!("NCStatusPMT{}", i + 1)));
    let instrument = crate::fcs_instrument::from_legacy_status(lasers, pmts)?;
    Ok(Some(InstrumentSource {
        instrument,
        kind: "legacy_scalar_status",
        provenance: json!({"kind":"legacy_scalar_status","fields":fields,"snapshot_error":snapshot_error}),
    }))
}

pub(crate) fn decode(
    data: &Dataset,
    physical: &BTreeSet<String>,
) -> Result<Option<Acquisition>, String> {
    let Some(source) = instrument_source(data)? else {
        if keyword(data, "NCFLConfig").is_some_and(|s| !s.trim().is_empty()) {
            return Err("Unsupported spectral acquisition calibration: native configuration without an instrument snapshot".into());
        }
        return Ok(None);
    };
    let instrument = source.instrument;
    let native = crate::quick_pulse_identity::native_config(data)?;
    for name in physical {
        instrument.check_availability(name)?;
    }
    let parameter_names = crate::fcs_native_identity::channel_names(data)?
        .unwrap_or_else(|| crate::fcs_native_identity::port_names(data));
    let mut settings: BTreeMap<_, _> = physical
        .iter()
        .map(|n| (n.clone(), if instrument.for_cyte2 { -1_f32 } else { 0_f32 }))
        .collect();
    let mut records = vec![];
    for (index, parameter) in parameter_names.iter().enumerate() {
        // PnV gates even the explicit native gain carrier.
        let voltage_key = format!("$P{}V", index + 1);
        let Some(text) = data.metadata.get(&voltage_key) else {
            continue;
        };
        let voltage = match parse_number(text) {
            Ok(value) if value.is_finite() => value,
            Ok(_) => return Err(format!("Non-finite acquisition voltage {voltage_key}")),
            Err(_) => continue,
        };
        let id_key = format!("#NCP{index}C");
        let (name, coupled, setting) = if native && data.metadata.contains_key(&id_key) {
            let id: i32 = data.metadata[&id_key]
                .trim()
                .parse()
                .map_err(|_| "Invalid native gain detector ID")?;
            if id == 0 {
                continue;
            }
            let name = crate::quick_pulse_identity::native_name(id)
                .ok_or("Unknown native gain detector ID")?;
            if instrument.for_cyte2 && !settings.contains_key(&name) {
                continue;
            }
            let gain_key = format!("#NCP{}G", index + 1);
            let gain = instrument
                .for_cyte2
                .then(|| {
                    data.metadata
                        .get(&gain_key)
                        .and_then(|v| parse_number(v).ok())
                })
                .flatten();
            if gain.is_some_and(|g| !g.is_finite()) {
                return Err("Non-finite native acquisition gain".into());
            }
            let direct = instrument.for_cyte2 && (gain.is_some() || instrument.is_linear_gain);
            let value = if instrument.for_cyte2 {
                gain.unwrap_or(voltage)
            } else {
                voltage
            };
            let previous = settings
                .get(&name)
                .copied()
                .unwrap_or(if instrument.for_cyte2 { -1. } else { 0. });
            let Some(setting) = native_setting(&instrument, &name, previous, value, direct)? else {
                continue;
            };
            (name, !instrument.for_cyte2, setting)
        } else {
            let name = parameter
                .strip_suffix("-H")
                .or_else(|| parameter.strip_suffix("-A"))
                .or_else(|| parameter.strip_suffix("-W"))
                .unwrap_or(parameter)
                .to_owned();
            if !settings.contains_key(&name) {
                continue;
            }
            (name, false, voltage)
        };
        let affected: Vec<_> = if coupled {
            let detection = instrument.detection_id(&name)?;
            physical
                .iter()
                .filter_map(|n| match instrument.detection_id(n) {
                    Ok(id) if id == detection => Some(Ok(n.clone())),
                    Ok(_) => None,
                    Err(error) => Some(Err(error)),
                })
                .collect::<Result<_, _>>()?
        } else {
            vec![name.clone()]
        };
        for n in &affected {
            settings.insert(n.clone(), setting);
        }
        records.push(json!({"parameter_index":index,"voltage_keyword":voltage_key,"physical_channel":name,"stored_setting":setting,"affected_detectors":affected}));
    }
    let gains = settings
        .iter()
        .map(|(n, v)| Ok((n.clone(), instrument.effective_gain(n, *v)?)))
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    let lasers = selected_laser_context(data, &instrument, native)?;
    Ok(Some(Acquisition {
        gains,
        linear: instrument.is_linear_gain,
        laser_powers: lasers.laser_powers,
        laser_power_percentages: lasers.laser_power_percentages,
        provenance: json!({"instrument":instrument,"instrument_source":source.provenance,"native_configuration":native,"gain_records":records,"stored_settings":settings}),
        source_kind: source.kind,
    }))
}

fn native_setting(
    instrument: &InstrumentSnapshot,
    name: &str,
    previous: f32,
    value: f32,
    direct: bool,
) -> Result<Option<f32>, String> {
    // Default equality is resolved before rejection: even a negative default
    // resets all coupled settings to zero. A genuinely ignored negative must
    // not propagate an unrelated channel's previous setting to its peers.
    if !instrument.for_cyte2 && value < 0. && value != instrument.default_voltage(name)? {
        return Ok(None);
    }
    instrument
        .apply_setting(name, previous, value, direct)
        .map(Some)
}

fn parse_number(text: &str) -> Result<f32, std::num::ParseFloatError> {
    number_text(text).unwrap_or_default().parse()
}

/// Source parsers use en-US NumberStyles.Any. Keep the normalized decimal text
/// so PnV rounds directly to f32 while legacy status first parses as f64.
fn number_text(text: &str) -> Option<String> {
    let mut body = text.trim();
    if matches!(body, "NaN" | "Infinity" | "-Infinity") {
        return Some(body.into());
    }
    let accounting = body.starts_with('(') && body.ends_with(')');
    if accounting {
        body = body[1..body.len() - 1].trim();
    }
    let mut negative = accounting;
    let mut sign = false;
    let mut currency = false;
    loop {
        if body.starts_with('$') || body.ends_with('$') {
            if currency {
                return None;
            }
            currency = true;
            body = if let Some(s) = body.strip_prefix('$') {
                s
            } else {
                body.strip_suffix('$')?
            }
            .trim();
        } else if body.starts_with(['+', '-']) || body.ends_with(['+', '-']) {
            if accounting || sign {
                return None;
            }
            sign = true;
            let prefix = body.starts_with(['+', '-']);
            negative = if prefix {
                body.starts_with('-')
            } else {
                body.ends_with('-')
            };
            body = if prefix {
                &body[1..]
            } else {
                &body[..body.len() - 1]
            }
            .trim();
        } else {
            break;
        }
    }
    let (mantissa, exponent) = body
        .find(['e', 'E'])
        .map_or((body, None), |i| (&body[..i], Some(&body[i + 1..])));
    if let Some(exponent) = exponent {
        let digits = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    let (integer, fraction) = mantissa
        .split_once('.')
        .map_or((mantissa, None), |(a, b)| (a, Some(b)));
    if integer.starts_with(',')
        || !integer.bytes().all(|b| b.is_ascii_digit() || b == b',')
        || fraction.is_some_and(|s| !s.bytes().all(|b| b.is_ascii_digit()))
        || !mantissa.bytes().any(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(format!(
        "{}{}",
        if negative { "-" } else { "" },
        body.replace(',', "")
    ))
}

fn laser_id(text: &str) -> Option<i32> {
    match text.trim() {
        "nm405" => Some(0),
        "nm488" => Some(1),
        "nm640" => Some(2),
        "nm561" => Some(3),
        "nm349" => Some(4),
        "NotExist" => Some(-1),
        "Count" => Some(5),
        value => value.parse().ok(),
    }
}
fn laser_description(text: &str) -> i32 {
    // The source's generic description lookup returns enum default (405) when
    // no DescriptionAttribute matches. Preserve this distinct legacy rule.
    match text.replace("637", "640").as_str() {
        "405nm" => 0,
        "488nm" => 1,
        "640nm" => 2,
        "561nm" => 3,
        "349nm" => 4,
        _ => 0,
    }
}
fn laser_name(id: i32) -> Option<&'static str> {
    match id {
        0 => Some("nm405"),
        1 => Some("nm488"),
        2 => Some("nm640"),
        3 => Some("nm561"),
        4 => Some("nm349"),
        _ => None,
    }
}

fn selected_laser_context(
    data: &Dataset,
    instrument: &InstrumentSnapshot,
    native: bool,
) -> Result<crate::ncf_spectral_transition::SavedLaserTarget, String> {
    use crate::ncf_spectral_transition::SavedLaserTarget;
    let absent = || SavedLaserTarget {
        laser_powers: None,
        laser_power_percentages: None,
    };
    // Snapshot optical powers do not form an acquisition laser map on non-A10.
    if !instrument.is_a10() {
        return Ok(absent());
    }
    let unchecked: BTreeSet<_> = if native {
        keyword(data, "NCUncheckedLaser")
            .unwrap_or("")
            .split(',')
            .filter_map(laser_id)
            .collect()
    } else {
        BTreeSet::new()
    };
    let mut values: BTreeMap<String, f64> = BTreeMap::new();
    let mut percentages = BTreeMap::new();
    if let Some(table) = keyword(data, "NCLaserPowerSettings")
        .filter(|_| data.metadata.contains_key("#NCLaserPowerSettings"))
    {
        if table.is_empty() {
            return Ok(absent());
        }
        let mut lines = table.lines();
        let header: Vec<_> = lines
            .next()
            .ok_or("Missing laser table header")?
            .split(',')
            .collect();
        let position = |name| {
            header
                .iter()
                .position(|h| *h == name)
                .ok_or("Missing laser table column")
        };
        let id = position("ID")?;
        let max = position("MaxPower")?;
        let percent = position("PowerPercentage")?;
        if header.iter().collect::<BTreeSet<_>>().len() != header.len() {
            return Err("Duplicate laser table column".into());
        }
        for (index, line) in lines.enumerate() {
            if index >= 128 {
                return Err("Too many laser settings".into());
            }
            let cells: Vec<_> = line.split(',').collect();
            if cells.len() != header.len() {
                return Err("Malformed laser setting row".into());
            }
            let id = laser_description(cells[id]);
            let max: f64 = cells[max]
                .trim()
                .parse()
                .map_err(|_| "Invalid laser maximum power")?;
            let percent: f64 = cells[percent]
                .trim()
                .parse()
                .map_err(|_| "Invalid laser power fraction")?;
            let power = max * percent;
            if !max.is_finite()
                || max < 0.
                || !percent.is_finite()
                || percent < 0.
                || !power.is_finite()
            {
                return Err("Invalid acquisition laser power".into());
            }
            if let Some(name) = laser_name(id) {
                if values.insert(name.into(), power).is_some() {
                    return Err("Duplicate acquisition laser identity".into());
                }
                percentages.insert(name.into(), percent);
            }
        }
    } else {
        for laser in &instrument.lasers {
            let Some(name) = laser_name(laser.id) else {
                continue;
            };
            let power = laser.power;
            let known = power.filter(|v| *v > 0.);
            let value = if laser.id == 4 {
                known.filter(|v| (*v - 20.).abs() > 5.).unwrap_or(20.) as f64
            } else {
                known.map(f64::from).unwrap_or(match laser.id {
                    0 => 130.,
                    1 | 3 => 100.,
                    2 => 120.,
                    _ => unreachable!(),
                })
            };
            if values.insert(name.into(), value).is_some() {
                return Err("Duplicate instrument laser identity".into());
            }
            percentages.insert(name.into(), 1.);
        }
    }
    values.retain(|name, _| !unchecked.contains(&laser_id(name).unwrap()));
    percentages.retain(|name, _| values.contains_key(name));
    Ok(SavedLaserTarget {
        laser_powers: (!values.is_empty()).then_some(values),
        laser_power_percentages: (!percentages.is_empty()).then_some(percentages),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(legacy: bool) -> Dataset {
        crate::fcs::parse_fcs(
            if legacy {
                include_bytes!("../../../fixtures/instrument/instrument-fcs-legacy.fcs")
            } else {
                include_bytes!("../../../fixtures/instrument/instrument-fcs-a10.fcs")
            },
            "synthetic",
        )
        .unwrap()
    }
    fn physical() -> BTreeSet<String> {
        ["BL1", "BL2", "BL3"].map(String::from).into()
    }

    #[test]
    fn later_unrequested_native_channel_fans_out_but_fallback_does_not() {
        let mut d = fixture(true);
        d.channels[7].name = "VL2-W".into();
        d.metadata.insert("$P8N".into(), "VL2-W".into());
        d.metadata.insert("#NCP7C".into(), "9".into());
        d.metadata.insert("$P8V".into(), "0.9004".into());
        let a = decode(&d, &physical()).unwrap().unwrap();
        assert_eq!(a.gains["BL1"], 900.);
        assert_eq!(a.gains["BL2"], 701.);
        d.metadata.insert("$P8V".into(), "-0.9".into());
        assert_eq!(decode(&d, &physical()).unwrap().unwrap().gains["BL1"], 650.);
        d.metadata.insert("$P8V".into(), "0.9004".into());
        d.metadata.remove("#NCFLConfig");
        assert_eq!(
            decode(&d, &physical()).unwrap().unwrap().gains["BL1"],
            (0.6504_f32 * 1000.) as f64
        );
    }

    #[test]
    fn legacy_ignores_gain_carrier_and_resolves_default_before_negative_rejection() {
        let mut d = fixture(true);
        d.metadata.insert("#NCP1G".into(), "NaN".into());
        assert_eq!(decode(&d, &physical()).unwrap().unwrap().gains["BL1"], 650.);
        let mut instrument =
            crate::fcs_instrument::decode(keyword(&d, "NCCytometerInfo").unwrap()).unwrap();
        instrument
            .pmts
            .iter_mut()
            .find(|p| p.id == 0)
            .unwrap()
            .default_voltage = Some(-1.);
        assert_eq!(
            native_setting(&instrument, "BL1", 0.7, -1., false).unwrap(),
            Some(0.)
        );
        assert_eq!(
            native_setting(&instrument, "VL2", 0., -0.9, false).unwrap(),
            None
        );
    }

    #[test]
    fn empty_laser_carrier_is_distinct_from_absent_and_non_hash_carriers() {
        let mut d = fixture(false);
        let baseline = decode(&d, &physical())
            .unwrap()
            .unwrap()
            .laser_powers
            .unwrap();
        assert_eq!(baseline["nm488"], 100.);
        d.metadata.insert(
            "$NCLaserPowerSettings".into(),
            "ID,MaxPower,PowerPercentage\r\n488nm,80,1".into(),
        );
        assert_eq!(
            decode(&d, &physical())
                .unwrap()
                .unwrap()
                .laser_powers
                .unwrap(),
            baseline
        );
        d.metadata.remove("$NCLaserPowerSettings");
        d.metadata
            .insert("#NCLaserPowerSettings".into(), String::new());
        assert!(decode(&d, &physical())
            .unwrap()
            .unwrap()
            .laser_powers
            .is_none());
    }

    #[test]
    fn laser_description_and_unchecked_enum_have_separate_parsing_rules() {
        let mut d = fixture(false);
        d.metadata.insert(
            "#NCLaserPowerSettings".into(),
            "ID,MaxPower,PowerPercentage\r\n637nm,200,0.5\r\nnm488,80,1".into(),
        );
        let powers = decode(&d, &physical())
            .unwrap()
            .unwrap()
            .laser_powers
            .unwrap();
        assert_eq!(
            powers,
            BTreeMap::from([("nm640".into(), 100.), ("nm405".into(), 80.)])
        );
        d.metadata
            .insert("#NCUncheckedLaser".into(), "640nm".into());
        assert_eq!(
            decode(&d, &physical())
                .unwrap()
                .unwrap()
                .laser_powers
                .unwrap(),
            powers
        );
        d.metadata
            .insert("#NCUncheckedLaser".into(), "nm640,0".into());
        assert!(decode(&d, &physical())
            .unwrap()
            .unwrap()
            .laser_powers
            .is_none());
    }

    #[test]
    fn unknown_snapshot_power_uses_a10_defaults_without_marking_it_observed() {
        let d = fixture(false);
        let mut instrument =
            crate::fcs_instrument::decode(keyword(&d, "NCCytometerInfo").unwrap()).unwrap();
        for laser in &mut instrument.lasers {
            laser.power = None;
        }
        assert_eq!(
            selected_laser_context(&d, &instrument, true)
                .unwrap()
                .laser_powers
                .unwrap(),
            BTreeMap::from([
                ("nm405".into(), 130.),
                ("nm488".into(), 100.),
                ("nm640".into(), 120.)
            ])
        );
        assert!(instrument.lasers.iter().all(|l| l.power.is_none()));
    }

    #[test]
    fn en_us_voltage_numbers_keep_f32_precision_and_accounting_signs() {
        for (text, expected) in [
            ("1,234.5", 1234.5),
            ("(0.5)", -0.5),
            ("0.5-", -0.5),
            ("$ 600.5", 600.5),
            (" 1e2 ", 100.),
        ] {
            assert_eq!(parse_number(text).unwrap(), expected);
        }
        assert!(parse_number("unknown").is_err());
        for invalid in ["¤600.5", "1$2", "--1", "(-1)", "1.2,3", "1e1,0", "$$1"] {
            assert!(parse_number(invalid).is_err(), "{invalid}");
        }
        assert_eq!(parse_number("-0").unwrap().to_bits(), (-0_f32).to_bits());
    }

    fn scalar_fixture() -> Dataset {
        crate::fcs::parse_fcs(
            include_bytes!("../../../fixtures/legacy-status/legacy-status-source.fcs"),
            "scalar",
        )
        .unwrap()
    }

    #[test]
    fn scalar_status_requires_hash_presence_then_obeys_keyword_precedence() {
        let mut d = scalar_fixture();
        d.metadata.insert("$NCStatusPMT1".into(), "$0.75".into());
        let a = decode(&d, &physical()).unwrap().unwrap();
        assert_eq!(a.gains["BL1"], 750.);
        assert_eq!(a.source_kind, "legacy_scalar_status");
        d.metadata.insert("$NCStatusLaser1".into(), "130".into());
        d.metadata.remove("#NCStatusLaser1");
        assert!(instrument_source(&d).unwrap().is_none());
        assert!(decode(&d, &physical()).is_err());
    }

    #[test]
    fn scalar_status_keeps_parse_failure_unknown_and_missing_distinct() {
        let mut d = scalar_fixture();
        d.metadata.insert("#NCStatusLaser1".into(), "NaN".into());
        d.metadata.insert("#NCStatusPMT3".into(), "unknown".into());
        d.metadata.remove("#NCStatusPMT4");
        d.metadata
            .insert("#NCStatusLaser5".into(), "Infinity".into());
        let s = instrument_source(&d).unwrap().unwrap();
        assert!(s.instrument.lasers[0].power.is_none());
        let fields = s.provenance["fields"].as_array().unwrap();
        let state = |name: &str| {
            fields.iter().find(|f| f["keyword"] == name).unwrap()["state"]
                .as_str()
                .unwrap()
        };
        assert_eq!(state("NCStatusLaser1"), "unknown_present");
        assert_eq!(state("NCStatusPMT3"), "unparseable");
        assert_eq!(state("NCStatusPMT4"), "absent");
        assert!(!fields.iter().any(|f| f["keyword"] == "NCStatusLaser5"));
        assert_eq!(s.instrument.pmts[2].id, -1);
        assert_eq!(s.instrument.pmts[3].id, -1);
    }

    #[test]
    fn scalar_status_parses_double_before_instrument_float_conversion() {
        let mut d = scalar_fixture();
        d.metadata
            .insert("#NCStatusPMT1".into(), "0.6500000000000001".into());
        let s = instrument_source(&d).unwrap().unwrap();
        assert_eq!(s.instrument.pmts[0].default_voltage, Some(0.65_f32));
        let field = s.provenance["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["keyword"] == "NCStatusPMT1")
            .unwrap();
        assert_eq!(field["value"].as_f64().unwrap(), 0.6500000000000001_f64);
        assert_ne!(field["value"].as_f64().unwrap(), 0.65_f32 as f64);
    }
}
