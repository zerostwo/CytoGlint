//! Saved instrument gain resolution. No system instrument or invented hardware
//! settings are substituted. Documented deserialization migrations are explicit.
use crate::{
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, PrimitiveType, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
const LIMIT: usize = 10_000;
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedAcquisitionInstrument {
    pub for_cyte2: SavedField<bool>,
    pub novo_cyte_type: SavedField<i32>,
    pub system_information: SavedField<Vec<Option<String>>>,
    pub pmts: SavedField<Vec<SavedInstrumentPmt>>,
    pub lasers: SavedField<Vec<SavedInstrumentLaser>>,
    pub fsc_trigger_location: SavedField<i32>,
    pub ssc_trigger_location: SavedField<i32>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedInstrumentPmt {
    pub id: SavedField<i32>,
    pub default_voltage: SavedField<f32>,
    pub default_voltages: SavedField<Vec<f32>>,
    pub minimum_voltages: SavedField<Vec<f32>>,
    pub maximum_voltages: SavedField<Vec<f32>>,
    pub a10_default_gains: SavedField<Vec<f32>>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedInstrumentLaser {
    pub id: SavedField<i32>,
    pub location: SavedField<i32>,
    pub power: SavedField<SavedInstrumentPower>,
    pub unprojected_fields: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SavedInstrumentPower {
    Finite { value: f32 },
    Nan,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedChannelGain {
    pub gain: f64,
    pub default_gain: SavedField<f64>,
    pub custom: Option<bool>,
    pub migrated_voltage: bool,
    pub diagnostics: Vec<String>,
}
fn err(s: impl std::fmt::Display) -> String {
    format!("Unsupported saved instrument: {s}")
}
fn checked(c: &Class) -> Result<&Class, String> {
    if c.metadata.member_names.len() != c.values.len()
        || c.metadata.member_types.len() != c.values.len()
        || c.metadata
            .member_names
            .iter()
            .collect::<BTreeSet<_>>()
            .len()
            != c.values.len()
    {
        return Err(err("duplicate or mismatched members"));
    }
    Ok(c)
}
fn class<'a>(d: &'a Document, v: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = checked(
        d.resolve(v)?
            .as_class()
            .ok_or_else(|| err("expected class"))?,
    )?;
    if c.metadata.name != name {
        return Err(err(format!("expected {name}")));
    }
    Ok(c)
}
fn field<T>(
    d: &Document,
    c: &Class,
    n: &str,
    f: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    let Some(v) = c.member(n) else {
        return SavedField::Missing;
    };
    match d.resolve(v) {
        Ok(Value::Null) => SavedField::Null,
        Ok(v) => match f(v) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        },
        Err(error) => SavedField::Invalid { error },
    }
}
fn int(v: &Value) -> Result<i32, String> {
    match v {
        Value::Primitive(Primitive::Int32(v)) => Ok(*v),
        _ => Err(err("expected Int32")),
    }
}
fn enumeration(d: &Document, v: &Value, name: &str) -> Result<i32, String> {
    if matches!(v, Value::Primitive(_)) {
        return int(v);
    }
    let c = class(d, v, name)?;
    if c.metadata.member_names != ["value__"] {
        return Err(err("invalid enum"));
    }
    int(d.resolve(&c.values[0])?)
}
fn enum_field(d: &Document, c: &Class, n: &str, name: &str) -> SavedField<i32> {
    field(d, c, n, |v| enumeration(d, v, name))
}
fn single(v: &Value) -> Result<f32, String> {
    match v {
        Value::Primitive(Primitive::Single(v)) if v.is_finite() => Ok(*v),
        _ => Err(err("expected finite Single")),
    }
}
fn array<'a>(v: &'a Value, item: &str) -> Result<&'a [Value], String> {
    let a = v.as_array().ok_or_else(|| err("expected array"))?;
    if a.values.len() > LIMIT
        || a.dimensions != [a.values.len()]
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
    {
        return Err(err("invalid array dimensions or count"));
    }
    let valid = match &a.element_type {
        BinaryType::Object => true,
        BinaryType::Class { name, .. } => name == item,
        BinaryType::String => item == "System.String",
        BinaryType::Primitive(PrimitiveType::Single) => item == "System.Single",
        _ => false,
    };
    if !valid {
        return Err(err("wrong array element type"));
    }
    Ok(&a.values)
}
fn floats(d: &Document, c: &Class, n: &str) -> SavedField<Vec<f32>> {
    field(d, c, n, |v| {
        array(v, "System.Single")?
            .iter()
            .map(|v| single(d.resolve(v)?))
            .collect()
    })
}
fn metadata(c: &Class, n: &[&str]) -> Vec<String> {
    c.metadata
        .member_names
        .iter()
        .filter(|s| !n.contains(&s.as_str()))
        .cloned()
        .collect()
}
fn pmt(d: &Document, v: &Value) -> Result<SavedInstrumentPmt, String> {
    let c = class(d, v, "NovoCyte.SysClass.PMTInfo")?;
    Ok(SavedInstrumentPmt {
        id: enum_field(d, c, "_id", "NovoCyte.ExpClass.DetectionChannel"),
        default_voltage: field(d, c, "_defaultVoltage", single),
        default_voltages: floats(d, c, "_defaultVoltageForCyte2"),
        minimum_voltages: floats(d, c, "_minVoltageForCyte2"),
        maximum_voltages: floats(d, c, "_maxVoltageForCyte2"),
        a10_default_gains: floats(d, c, "_defaultGainForA10"),
        unprojected_fields: metadata(
            c,
            &[
                "_id",
                "_defaultVoltage",
                "_defaultVoltageForCyte2",
                "_minVoltageForCyte2",
                "_maxVoltageForCyte2",
                "_defaultGainForA10",
            ],
        ),
    })
}
fn laser(d: &Document, v: &Value) -> Result<SavedInstrumentLaser, String> {
    let c = class(d, v, "NovoCyte.SysClass.LaserInfo")?;
    Ok(SavedInstrumentLaser {
        id: enum_field(d, c, "_id", "NovoCyte.ExpClass.Laser"),
        location: field(d, c, "_location", int),
        power: field(d, c, "_power", |v| match v {
            Value::Primitive(Primitive::Single(value)) if value.is_nan() => {
                Ok(SavedInstrumentPower::Nan)
            }
            Value::Primitive(Primitive::Single(value)) if value.is_finite() => {
                Ok(SavedInstrumentPower::Finite { value: *value })
            }
            _ => Err(err("expected finite or NaN Single laser power")),
        }),
        unprojected_fields: metadata(c, &["_id", "_location", "_power"]),
    })
}
fn instrument(d: &Document, v: &Value) -> Result<SavedAcquisitionInstrument, String> {
    let c = class(d, v, "NovoCyte.SysClass.CytometerInfo")?;
    let laser_config = c
        .member("_laserConfig")
        .and_then(|v| class(d, v, "NovoCyte.SysClass.LaserConfig").ok());
    let location = |n| {
        laser_config
            .map(|c| field(d, c, n, int))
            .unwrap_or(SavedField::Missing)
    };
    Ok(SavedAcquisitionInstrument {
        for_cyte2: field(d, c, "_forCyte2", |v| match v {
            Value::Primitive(Primitive::Boolean(v)) => Ok(*v),
            _ => Err(err("expected Boolean")),
        }),
        novo_cyte_type: enum_field(d, c, "_novoCyteType", "NovoCyte.SysClass.NovoCyteType"),
        system_information: field(d, c, "_systemInformation", |v| {
            array(v, "System.String")?
                .iter()
                .map(|v| match d.resolve(v)? {
                    Value::String(v) => Ok(Some(v.clone())),
                    Value::Null => Ok(None),
                    _ => Err(err("expected String or null")),
                })
                .collect()
        }),
        pmts: field(d, c, "_pmtConfig", |v| {
            let c = class(d, v, "NovoCyte.SysClass.PMTConfig")?;
            let v = d.resolve(c.member("_list").ok_or_else(|| err("missing PMT list"))?)?;
            array(v, "NovoCyte.SysClass.PMTInfo")?
                .iter()
                .map(|v| pmt(d, v))
                .collect()
        }),
        lasers: field(d, c, "_laserConfig", |v| {
            let c = class(d, v, "NovoCyte.SysClass.LaserConfig")?;
            let v = d.resolve(c.member("_list").ok_or_else(|| err("missing laser list"))?)?;
            array(v, "NovoCyte.SysClass.LaserInfo")?
                .iter()
                .map(|v| laser(d, v))
                .collect()
        }),
        fsc_trigger_location: location("_fscTriggerLaserLocation"),
        ssc_trigger_location: location("_sscTriggerLaserLocation"),
        unprojected_fields: metadata(
            c,
            &[
                "_forCyte2",
                "_novoCyteType",
                "_systemInformation",
                "_pmtConfig",
                "_laserConfig",
            ],
        ),
    })
}
pub fn inspect(
    d: &Document,
    root: &Class,
) -> Result<SavedField<SavedAcquisitionInstrument>, String> {
    checked(root)?;
    if root.metadata.name != "NovoCyte.ExpClass.SampleGraph" {
        return Err(err("expected SampleGraph"));
    }
    Ok(field(d, root, "_cytometerInfo", |v| instrument(d, v)))
}
pub fn inspect_graph(d: &Document) -> Result<SavedField<SavedAcquisitionInstrument>, String> {
    let root = d
        .resolve(d.root()?)?
        .as_class()
        .ok_or_else(|| err("expected SampleGraph root"))?;
    inspect(d, root)
}
fn known<'a, T>(v: &'a SavedField<T>, n: &str) -> Result<&'a T, String> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => Err(err(format!("{n}: {error}"))),
        _ => Err(err(format!("unknown {n}"))),
    }
}
pub fn effective_type(i: &SavedAcquisitionInstrument) -> Result<i32, String> {
    let n = match &i.novo_cyte_type {
        SavedField::Missing => 0,
        _ => *known(&i.novo_cyte_type, "instrument type")?,
    };
    let n = if n == 0 {
        if *known(&i.for_cyte2, "ForCyte2")? {
            2
        } else {
            1
        }
    } else {
        n
    };
    if !(1..=6).contains(&n) {
        return Err(err("unknown instrument type"));
    }
    Ok(n)
}
/// Exact saved enum mapping, independent of labels or displayed filters.
pub fn detection_channel(i: &SavedAcquisitionInstrument, id: i32) -> Result<i32, String> {
    let a10 = effective_type(i)? == 5;
    let n = if a10 {
        match id {
            114 | 208 | 318 | 411 | 519 => 32,
            113 | 207 | 317 | 410 | 518 => 31,
            112 | 206 | 316 | 409 | 517 => 30,
            111 | 205 | 315 | 408 | 516 => 29,
            24 | 110 | 314 | 407 | 515 => 28,
            20 | 25 | 109 | 313 | 514 => 27,
            7 | 18 | 108 | 312 | 513 => 26,
            6 | 17 | 22 | 311 | 512 => 25,
            16 | 19 | 310 | 511 => 24,
            5 | 15 | 309 | 510 => 23,
            4 | 14 | 23 | 509 => 22,
            3 | 21 | 33 => 21,
            2 | 13 | 32 => 20,
            1 | 12 | 31 => 19,
            11 | 30 | -1 => 18,
            10 | 29 => 17,
            9 | 28 => 16,
            8 | 27 => 15,
            -3 | 26 => 33,
            -2 => 12,
            _ => -1,
        }
    } else {
        match id {
            22 | 23 | 24 | 25 | 30 => 7,
            18 | 19 | 20 | 21 | 33 => 6,
            5 | 7 | 13 | 17 | 31 => 3,
            4 | 6 | 12 | 16 | 29 => 2,
            3 | 11 | 15 | 32 => 5,
            2 | 10 | 14 | 28 => 1,
            1 | 9 | 27 => 0,
            8 | 26 => 4,
            -1 => 13,
            -2 => 12,
            _ => -1,
        }
    };
    Ok(n)
}
fn channel_group(id: i32) -> Option<i32> {
    match id {
        1..=5 | 19 | 22 | 108..=114 => Some(1),
        6 | 7 | 20 | 24 | 205..=208 => Some(2),
        -3 | 8..=13 | 21 | 23 | 309..=318 => Some(0),
        14..=18 | 25 | 407..=411 => Some(3),
        26..=33 | 509..=519 => Some(4),
        _ => None,
    }
}
fn laser_rows(i: &SavedAcquisitionInstrument) -> Result<&[SavedInstrumentLaser], String> {
    let rows = known(&i.lasers, "laser rows")?;
    if rows.len() > LIMIT {
        return Err(err("too many lasers"));
    }
    Ok(rows)
}
fn locations(rows: &[SavedInstrumentLaser]) -> Result<Vec<i32>, String> {
    rows.iter()
        .map(|r| known(&r.location, "laser location").copied())
        .collect()
}
pub fn channel_laser(i: &SavedAcquisitionInstrument, id: i32) -> Result<i32, String> {
    if let Some(l) = channel_group(id) {
        return Ok(l);
    }
    let trigger = if effective_type(i)? == 5 {
        3
    } else {
        let field = if id == -1 {
            &i.ssc_trigger_location
        } else {
            &i.fsc_trigger_location
        };
        let n = match field {
            SavedField::Missing => 0,
            _ => *known(field, "trigger location")?,
        };
        if n > 0 {
            n
        } else {
            2
        }
    };
    let rows = laser_rows(i)?;
    let loc = locations(rows)?;
    let row = if loc.iter().any(|v| *v != 0) {
        rows.iter()
            .zip(loc)
            .find(|(_, n)| *n == trigger)
            .map(|(r, _)| r)
    } else {
        usize::try_from(trigger - 1).ok().and_then(|n| rows.get(n))
    };
    let laser = match row {
        Some(r) => *known(&r.id, "laser id")?,
        None => -1,
    };
    Ok(if laser == -1 { 1 } else { laser })
}
fn slot(i: &SavedAcquisitionInstrument, id: i32) -> Result<Option<usize>, String> {
    let laser = channel_laser(i, id)?;
    let rows = laser_rows(i)?;
    let loc = locations(rows)?;
    let mut found = None;
    for (n, row) in rows.iter().enumerate() {
        if *known(&row.id, "laser id")? == laser {
            found = Some(n);
            break;
        }
    }
    let n = found
        .map(|n| {
            if loc.iter().any(|v| *v != 0) {
                loc[n]
            } else {
                n as i32 + 1
            }
        })
        .unwrap_or(0);
    Ok(usize::try_from(n - 1).ok())
}
fn pmt_row(i: &SavedAcquisitionInstrument, id: i32) -> Result<Option<&SavedInstrumentPmt>, String> {
    let detector = detection_channel(i, id)?;
    let rows = known(&i.pmts, "PMT rows")?;
    if rows.len() > LIMIT {
        return Err(err("too many PMT rows"));
    }
    for row in rows {
        if *known(&row.id, "detector id")? == detector {
            return Ok(Some(row));
        }
    }
    Ok(None)
}
fn optional_array<'a>(v: &'a SavedField<Vec<f32>>, n: &str) -> Result<Option<&'a [f32]>, String> {
    match v {
        SavedField::Missing | SavedField::Null => Ok(None),
        _ => {
            let a = known(v, n)?;
            if a.len() > LIMIT || a.iter().any(|x| !x.is_finite()) {
                return Err(err(format!("invalid {n}")));
            }
            Ok(Some(a))
        }
    }
}
fn firmware_old(i: &SavedAcquisitionInstrument) -> Result<bool, String> {
    if effective_type(i)? != 5 {
        return Ok(false);
    }
    let info = known(&i.system_information, "firmware information")?;
    let text = info
        .get(6)
        .ok_or_else(|| err("firmware index unavailable"))?
        .as_deref()
        .unwrap_or("");
    if text.is_empty() {
        return Ok(false);
    }
    let Some(start) = text.find(|c: char| c.is_ascii_digit()) else {
        return Ok(true);
    };
    let mut s = text[start..].trim();
    if s.chars().last().is_some_and(char::is_alphabetic) {
        s = &s[..s.char_indices().last().unwrap().0]
    }
    let v: Vec<_> = s.split('.').collect();
    let target = [5, 2, 0];
    let (mut a, mut b) = (0, 0);
    for (idx, t) in target.iter().enumerate() {
        if let Some(p) = v.get(idx) {
            if let Ok(n) = p.trim().parse::<i32>() {
                a = n;
                b = *t;
                if a != b {
                    return Ok(a < b);
                }
            } else {
                // Int32.TryParse writes zero to its out argument on failure.
                a = 0;
            }
        }
    }
    if v.len() == 3 {
        return Ok(a < b);
    }
    if v.len() > 3 {
        if a < b {
            return Ok(true);
        }
        if a == b {
            return Ok(false);
        }
    }
    Ok(true)
}
/// Hardware mode used by native library Import, distinct from the saved
/// acquisition/reference IsLinearGain flags. Uses the existing exact firmware
/// comparison; no current-machine instrument is substituted.
pub fn instrument_linear_gain(i: &SavedAcquisitionInstrument) -> Result<bool, String> {
    Ok(effective_type(i)? == 5 && !firmware_old(i)?)
}
fn rounded_gain(voltage: f32, min: f32, max: f32) -> Result<f32, String> {
    let value = ((voltage - min) / (max - min) * 1000.0).round_ties_even();
    if !value.is_finite() {
        return Err(err("voltage conversion produced nonfinite gain"));
    }
    Ok(value)
}
fn range(
    row: &SavedInstrumentPmt,
    index: usize,
    count: usize,
    notes: &mut Vec<String>,
) -> Result<(f32, f32), String> {
    let min = optional_array(&row.minimum_voltages, "minimum voltages")?;
    let max = optional_array(&row.maximum_voltages, "maximum voltages")?;
    let get = |a: Option<&[f32]>, fallback, n| -> Result<f32, String> {
        match a {
            Some(a) => a
                .get(index)
                .copied()
                .ok_or_else(|| err(format!("{n} slot unavailable"))),
            None if index < count => Ok(fallback),
            None => Err(err("invalid default slot")),
        }
    };
    if min.is_none() {
        notes.push("PMT deserialization supplies minimum voltage 0".into())
    }
    if max.is_none() {
        notes.push("PMT deserialization supplies maximum voltage 10".into())
    }
    Ok((get(min, 0., "minimum")?, get(max, 10., "maximum")?))
}
fn default_gain(
    i: &SavedAcquisitionInstrument,
    id: i32,
    notes: &mut Vec<String>,
) -> Result<f32, String> {
    let Some(p) = pmt_row(i, id)? else {
        return Ok(-1.);
    };
    if effective_type(i)? == 1 {
        return Ok(*known(&p.default_voltage, "default voltage")? * 1000.);
    }
    let Some(k) = slot(i, id)? else {
        return Ok(-1.);
    };
    let dv = optional_array(&p.default_voltages, "default voltages")?;
    if effective_type(i)? == 5 && !firmware_old(i)? {
        let a = optional_array(&p.a10_default_gains, "A10 default gains")?;
        return match a {
            Some(a) => Ok(a.get(k).copied().unwrap_or(-1.)),
            None if dv.is_some_and(|a| k < a.len()) => {
                notes.push("PMT deserialization supplies A10 default gain 0".into());
                Ok(0.)
            }
            None => Ok(-1.),
        };
    }
    let Some(dv) = dv else { return Ok(-1.) };
    let Some(v) = dv.get(k) else { return Ok(-1.) };
    if *v < 0. {
        return Ok(-1.);
    }
    // The derived property leaves a short min/max slot at CLR zero.
    for a in [&p.minimum_voltages, &p.maximum_voltages] {
        if optional_array(a, "voltage range")?.is_some_and(|a| k >= a.len()) {
            notes.push("Short saved voltage range leaves native default-gain slot zero".into());
            return Ok(0.);
        }
    }
    let (min, max) = range(p, k, dv.len(), notes)?;
    rounded_gain(*v, min, max)
}
fn migrate(
    i: &SavedAcquisitionInstrument,
    id: i32,
    v: f32,
    notes: &mut Vec<String>,
) -> Result<f32, String> {
    let Some(p) = pmt_row(i, id)? else {
        return Ok(-1.);
    };
    let Some(k) = slot(i, id)? else {
        return Ok(-1.);
    };
    let Some(dv) = optional_array(&p.default_voltages, "default voltages")? else {
        return Ok(-1.);
    };
    if k >= dv.len() || v <= 0. {
        return Ok(-1.);
    }
    let (min, max) = range(p, k, dv.len(), notes)?;
    rounded_gain(v, min, max)
}
/// Resolve an acquired sample's saved PMT setting after the saved-load voltage
/// migration. `pmt_gain_in_volts` is not used by that native load path.
pub fn resolve_channel_gain(
    i: &SavedAcquisitionInstrument,
    id: i32,
    pmt: f32,
    pmt_gain_is_gain: bool,
) -> Result<ResolvedChannelGain, String> {
    if !pmt.is_finite() {
        return Err(err("nonfinite PMT setting"));
    }
    let modern = *known(&i.for_cyte2, "ForCyte2")?;
    let mut notes = vec![];
    let migrated = modern && !pmt_gain_is_gain && pmt != -1.;
    let setting = if migrated {
        notes.push("Saved-load voltage-to-gain migration applied before default resolution".into());
        migrate(i, id, pmt, &mut notes)?
    } else {
        pmt
    };
    let default = default_gain(i, id, &mut notes);
    let gain = if modern {
        if setting != -1. {
            setting
        } else {
            // GetPMTGainForNovoCyte2 branches by A10, not by type==NovoCyte.
            if effective_type(i)? == 1 {
                return Err(err("inconsistent legacy instrument marked ForCyte2"));
            }
            default.clone()?
        }
    } else if setting != 0. {
        setting * 1000.
    } else {
        match pmt_row(i, id)? {
            Some(p) => *known(&p.default_voltage, "default voltage")? * 1000.,
            None => -1000.,
        }
    };
    if !gain.is_finite() {
        return Err(err("nonfinite effective gain"));
    }
    let (default_gain, custom) = match default {
        Ok(v) if v.is_finite() => (
            SavedField::Decoded { value: v as f64 },
            Some((v - gain).abs() as f64 >= 0.0001),
        ),
        Ok(_) => (
            SavedField::Invalid {
                error: err("nonfinite default gain"),
            },
            None,
        ),
        Err(error) => {
            notes.push("Default gain unavailable; custom/default classification is unknown".into());
            (SavedField::Invalid { error }, None)
        }
    };
    Ok(ResolvedChannelGain {
        gain: gain as f64,
        default_gain,
        custom,
        migrated_voltage: migrated,
        diagnostics: notes,
    })
}

/// SampleGraph's null-settings callback, using only its saved instrument. The
/// non-A10 factory returns null. Missing power is the CLR zero field default;
/// explicit NaN is an unknown-power sentinel, not a nonfinite output number.
pub fn synthesized_laser_settings(
    i: &SavedAcquisitionInstrument,
) -> Result<Option<Vec<crate::ncf_acquisition_calibration::NcfAcquisitionLaser>>, String> {
    use crate::ncf_acquisition_calibration::NcfAcquisitionLaser;
    if effective_type(i)? != 5 {
        return Ok(None);
    }
    let mut result = vec![];
    for row in laser_rows(i)? {
        let id = *known(&row.id, "laser id")?;
        if id == -1 {
            continue;
        }
        if !(0..=4).contains(&id) {
            return Err(err("unknown laser identity"));
        }
        let power = match &row.power {
            SavedField::Decoded {
                value: SavedInstrumentPower::Finite { value },
            } if value.is_finite() => Some(*value),
            SavedField::Decoded {
                value: SavedInstrumentPower::Nan,
            }
            | SavedField::Missing => None,
            _ => return Err(err("invalid laser power")),
        };
        let known = power.filter(|v| *v > 0.);
        let max = if id == 4 {
            known
                .filter(|v| (*v - 20.).abs() > 5.)
                .map(f64::from)
                .unwrap_or(20.)
        } else {
            known.map(f64::from).unwrap_or(match id {
                0 => 130.,
                1 | 3 => 100.,
                2 => 120.,
                _ => unreachable!(),
            })
        };
        result.push(NcfAcquisitionLaser {
            row_index: result.len(),
            id: SavedField::Decoded { value: id },
            max_power: SavedField::Decoded { value: max },
            power_percentage: SavedField::Decoded { value: 1. },
            unprojected_fields: vec![],
        });
    }
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn d<T>(value: T) -> SavedField<T> {
        SavedField::Decoded { value }
    }
    fn instrument(kind: i32) -> SavedAcquisitionInstrument {
        SavedAcquisitionInstrument {
            for_cyte2: d(kind != 1),
            novo_cyte_type: d(kind),
            system_information: d(vec![
                None,
                None,
                None,
                None,
                None,
                None,
                Some("5.2.0".into()),
            ]),
            pmts: d(vec![SavedInstrumentPmt {
                id: d(if kind == 5 { 19 } else { 0 }),
                default_voltage: d(0.6),
                default_voltages: d(vec![3.]),
                minimum_voltages: d(vec![1.]),
                maximum_voltages: d(vec![9.]),
                a10_default_gains: d(vec![750.]),
                unprojected_fields: vec![],
            }]),
            lasers: d(vec![SavedInstrumentLaser {
                id: d(1),
                location: d(1),
                power: d(SavedInstrumentPower::Finite { value: 100. }),
                unprojected_fields: vec![],
            }]),
            fsc_trigger_location: d(2),
            ssc_trigger_location: d(2),
            unprojected_fields: vec![],
        }
    }
    fn pmts(i: &mut SavedAcquisitionInstrument) -> &mut Vec<SavedInstrumentPmt> {
        match &mut i.pmts {
            SavedField::Decoded { value } => value,
            _ => unreachable!(),
        }
    }
    #[test]
    fn gains_use_single_boundary_and_native_sentinels() {
        let legacy = instrument(1);
        assert_eq!(
            resolve_channel_gain(&legacy, 1, 0., true).unwrap().gain,
            600.
        );
        assert_eq!(
            resolve_channel_gain(&legacy, 1, -1., true).unwrap().gain,
            -1000.
        );
        let modern = instrument(2);
        let r = resolve_channel_gain(&modern, 1, -1., true).unwrap();
        assert_eq!(r.gain, 250.);
        assert_eq!(r.custom, Some(false));
        assert_eq!(resolve_channel_gain(&modern, 1, 0., true).unwrap().gain, 0.);
        let a10 = instrument(5);
        assert_eq!(resolve_channel_gain(&a10, 1, -1., true).unwrap().gain, 750.);
    }
    #[test]
    fn voltage_migration_precedes_default_resolution_for_every_modern_type() {
        for kind in [2, 3, 4, 5, 6] {
            let i = instrument(kind);
            let r = resolve_channel_gain(&i, 1, 5., false).unwrap();
            assert_eq!(r.gain, 500.);
            assert!(r.migrated_voltage);
        }
        let i = instrument(2);
        assert_eq!(resolve_channel_gain(&i, 1, 0., false).unwrap().gain, 250.);
        assert!(
            !resolve_channel_gain(&i, 1, -1., false)
                .unwrap()
                .migrated_voltage
        );
        // Tie-to-even with exact binary inputs, not Rust's away-from-zero round.
        assert_eq!(rounded_gain(0.5, 0., 1000.).unwrap(), 0.);
        assert_eq!(rounded_gain(1.5, 0., 1000.).unwrap(), 2.);
    }
    #[test]
    fn old_a10_firmware_and_callback_defaults_are_explicit() {
        let mut i = instrument(5);
        i.system_information = d(vec![
            None,
            None,
            None,
            None,
            None,
            None,
            Some("V5.1.9a".into()),
        ]);
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 250.);
        i.system_information = d(vec![None, None, None, None, None, None, None]);
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 750.);
        pmts(&mut i)[0].a10_default_gains = SavedField::Missing;
        let r = resolve_channel_gain(&i, 1, -1., true).unwrap();
        assert_eq!(r.gain, 0.);
        assert!(!r.diagnostics.is_empty());
        let mut i = instrument(2);
        pmts(&mut i)[0].minimum_voltages = SavedField::Null;
        pmts(&mut i)[0].maximum_voltages = SavedField::Missing;
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 300.);
        pmts(&mut i)[0].maximum_voltages = d(vec![]);
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 0.);
        assert!(resolve_channel_gain(&i, 1, 5., false).is_err());
    }
    #[test]
    fn location_mapping_is_not_array_position_when_any_explicit_location_exists() {
        let mut i = instrument(2);
        i.lasers = d(vec![
            SavedInstrumentLaser {
                id: d(0),
                location: d(2),
                power: SavedField::Missing,
                unprojected_fields: vec![],
            },
            SavedInstrumentLaser {
                id: d(1),
                location: d(1),
                power: SavedField::Missing,
                unprojected_fields: vec![],
            },
        ]);
        pmts(&mut i)[0].default_voltages = d(vec![3., 7.]);
        pmts(&mut i)[0].minimum_voltages = d(vec![1., 1.]);
        pmts(&mut i)[0].maximum_voltages = d(vec![9., 9.]);
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 250.);
        if let SavedField::Decoded { value } = &mut i.lasers {
            for row in value {
                row.location = d(0)
            }
        }
        assert_eq!(resolve_channel_gain(&i, 1, -1., true).unwrap().gain, 750.);
    }
    #[test]
    fn all_detector_groups_have_distinct_legacy_and_a10_mapping() {
        let legacy = instrument(2);
        let a10 = instrument(5);
        for (id, l, a, laser) in [
            (1, 0, 19, 1),
            (3, 5, 21, 1),
            (22, 7, 25, 1),
            (24, 7, 28, 2),
            (8, 4, 15, 0),
            (26, 4, 33, 4),
            (509, -1, 22, 4),
            (411, -1, 32, 3),
        ] {
            assert_eq!(detection_channel(&legacy, id).unwrap(), l);
            assert_eq!(detection_channel(&a10, id).unwrap(), a);
            assert_eq!(channel_laser(&a10, id).unwrap(), laser);
        }
    }
    #[test]
    fn synthesized_power_handles_nan_uv_tolerance_and_missing_clr_power() {
        let mut i = instrument(5);
        i.lasers = d(vec![
            SavedInstrumentLaser {
                id: d(0),
                location: d(1),
                power: d(SavedInstrumentPower::Nan),
                unprojected_fields: vec![],
            },
            SavedInstrumentLaser {
                id: d(4),
                location: d(2),
                power: d(SavedInstrumentPower::Finite { value: 25. }),
                unprojected_fields: vec![],
            },
            SavedInstrumentLaser {
                id: d(4),
                location: d(3),
                power: d(SavedInstrumentPower::Finite { value: 26. }),
                unprojected_fields: vec![],
            },
        ]);
        let rows = synthesized_laser_settings(&i).unwrap().unwrap();
        assert_eq!(rows[0].max_power, d(130.));
        assert_eq!(rows[1].max_power, d(20.));
        assert_eq!(rows[2].max_power, d(26.));
        assert!(synthesized_laser_settings(&instrument(2))
            .unwrap()
            .is_none());
    }
    #[test]
    fn incomplete_instrument_never_uses_system_configuration() {
        let mut i = instrument(2);
        i.pmts = SavedField::Missing;
        assert!(resolve_channel_gain(&i, 1, -1., true).is_err());
        let r = resolve_channel_gain(&i, 1, 500., true).unwrap();
        assert_eq!(r.gain, 500.);
        assert_eq!(r.custom, None);
        i.for_cyte2 = SavedField::Missing;
        assert!(resolve_channel_gain(&i, 1, 500., true).is_err());
    }
    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: std::sync::Arc::new(crate::nrbf::ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(s, _)| (*s).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn values(kind: BinaryType, v: Vec<Value>) -> Value {
        Value::Array(crate::nrbf::Array {
            dimensions: vec![v.len()],
            lower_bounds: vec![],
            element_type: kind,
            values: v,
        })
    }
    fn doc() -> Document {
        Document {
            root_id: 1,
            objects: std::collections::BTreeMap::new(),
            libraries: std::collections::BTreeMap::new(),
        }
    }
    #[test]
    fn parser_preserves_null_missing_and_field_local_errors() {
        let v = object(
            "NovoCyte.SysClass.CytometerInfo",
            vec![
                ("_forCyte2", Value::Primitive(Primitive::Boolean(false))),
                (
                    "_novoCyteType",
                    object(
                        "WrongEnum",
                        vec![("value__", Value::Primitive(Primitive::Int32(2)))],
                    ),
                ),
                (
                    "_systemInformation",
                    values(
                        BinaryType::String,
                        vec![Value::Null, Value::String("abc".into())],
                    ),
                ),
                ("_pmtConfig", Value::Null),
                ("_laserConfig", object("WrongLaserConfig", vec![])),
            ],
        );
        let actual = super::instrument(&doc(), &v).unwrap();
        assert_eq!(actual.for_cyte2, d(false));
        assert_eq!(actual.pmts, SavedField::Null);
        assert!(matches!(actual.novo_cyte_type, SavedField::Invalid { .. }));
        assert!(matches!(actual.lasers, SavedField::Invalid { .. }));
        assert_eq!(actual.fsc_trigger_location, SavedField::Missing);
        assert_eq!(actual.system_information, d(vec![None, Some("abc".into())]));
        assert_eq!(
            serde_json::from_str::<SavedAcquisitionInstrument>(
                &serde_json::to_string(&actual).unwrap()
            )
            .unwrap(),
            actual
        );
    }
    #[test]
    fn parser_rejects_wrong_numeric_arrays_and_bounds() {
        for v in [
            values(
                BinaryType::Primitive(PrimitiveType::Double),
                vec![Value::Primitive(Primitive::Double(1.))],
            ),
            values(
                BinaryType::Object,
                vec![Value::Primitive(Primitive::Single(f32::INFINITY))],
            ),
            values(
                BinaryType::Primitive(PrimitiveType::Single),
                vec![Value::Primitive(Primitive::Single(1.)); LIMIT + 1],
            ),
        ] {
            let v = object(
                "NovoCyte.SysClass.PMTInfo",
                vec![
                    ("_defaultVoltageForCyte2", v),
                    ("_defaultVoltage", Value::Primitive(Primitive::Single(0.5))),
                ],
            );
            let actual = pmt(&doc(), &v).unwrap();
            assert!(matches!(
                actual.default_voltages,
                SavedField::Invalid { .. }
            ));
            assert_eq!(actual.default_voltage, d(0.5));
        }
        let v = object(
            "NovoCyte.SysClass.PMTInfo",
            vec![("_id", Value::Null), ("_id", Value::Null)],
        );
        assert!(pmt(&doc(), &v).is_err());
    }
    #[test]
    fn parser_preserves_repeated_pmt_rows_and_nan_laser_power() {
        let mut document = doc();
        document.objects.insert(
            8,
            object(
                "NovoCyte.SysClass.PMTInfo",
                vec![("_id", Value::Primitive(Primitive::Int32(0)))],
            ),
        );
        let raw = object(
            "NovoCyte.SysClass.CytometerInfo",
            vec![(
                "_pmtConfig",
                object(
                    "NovoCyte.SysClass.PMTConfig",
                    vec![(
                        "_list",
                        values(
                            BinaryType::Object,
                            vec![Value::Reference(8), Value::Reference(8)],
                        ),
                    )],
                ),
            )],
        );
        let actual = super::instrument(&document, &raw).unwrap();
        let rows = known(&actual.pmts, "rows").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0], rows[1]);
        let v = object(
            "NovoCyte.SysClass.LaserInfo",
            vec![("_power", Value::Primitive(Primitive::Single(f32::NAN)))],
        );
        assert_eq!(
            laser(&document, &v).unwrap().power,
            d(SavedInstrumentPower::Nan)
        );
        document.objects.insert(
            1,
            object(
                "NovoCyte.ExpClass.SampleGraph",
                vec![("_cytometerInfo", raw)],
            ),
        );
        assert!(matches!(
            inspect_graph(&document).unwrap(),
            SavedField::Decoded { .. }
        ));
    }
}
