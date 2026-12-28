//! Typed, inert projection of the source instrument snapshot carried in FCS TEXT.
//! No .NET constructors, callbacks, assemblies or object code are executed.
use crate::nrbf::{self, Document, Value};
use serde::Serialize;
use std::collections::BTreeSet;

const MAX_CARRIER: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum InstrumentType {
    NovoCyte,
    Quanteon,
    NovoCyteS,
    NovoCyte5Laser,
    A10,
    Quanteon2,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Pmt {
    pub id: i32,
    pub location: i32,
    pub default_voltage: Option<f32>,
    pub default_voltage_for_cyte2: Option<Vec<f32>>,
    pub min_voltage_for_cyte2: Option<Vec<f32>>,
    pub max_voltage_for_cyte2: Option<Vec<f32>>,
    pub default_gain_for_a10: Option<Vec<f32>>,
    pub mppc_exists: Option<Vec<bool>>,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Laser {
    pub id: i32,
    pub location: i32,
    pub power: Option<f32>,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InstrumentSnapshot {
    pub for_cyte2: bool,
    pub raw_type: Option<i32>,
    pub instrument_type: InstrumentType,
    pub firmware: Option<String>,
    pub is_linear_gain: bool,
    pub pmts: Vec<Pmt>,
    pub lasers: Vec<Laser>,
    pub pmt_layout: Option<i32>,
    pub fsc_trigger_location: Option<i32>,
    pub ssc_trigger_location: Option<i32>,
    pub diagnostics: Vec<String>,
    pub fl_enable: Option<Vec<bool>>,
    pub ch_lx: Option<Vec<i32>>,
    pub ch_fx: Option<Vec<i32>>,
    pub ordered_mppc_ids: Option<Vec<i32>>,
    pub ordered_ad_channel_ids: Option<Vec<i32>>,
    pub blocked_fl_ids: Option<Vec<i32>>,
}

fn error(message: &str) -> String {
    format!("Unsupported native instrument snapshot: {message}")
}
fn class<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<&'a Value, String> {
    let value = doc.resolve(value)?;
    let object = value
        .as_class()
        .ok_or_else(|| error("expected typed class"))?;
    if object.metadata.name != format!("NovoCyte.SysClass.{name}") {
        return Err(error(&format!("unexpected class {}", object.metadata.name)));
    }
    Ok(value)
}
fn field<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<Option<&'a Value>, String> {
    let value = doc.resolve(value)?;
    let object = value
        .as_class()
        .ok_or_else(|| error("expected class fields"))?;
    object.member(name).map(|v| doc.resolve(v)).transpose()
}
fn required<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<&'a Value, String> {
    field(doc, value, name)?.ok_or_else(|| error(&format!("missing {name}")))
}
fn integer(doc: &Document, value: &Value) -> Result<i32, String> {
    let value = doc.resolve(value)?;
    let value = if value.as_class().is_some() {
        required(doc, value, "value__")?
    } else {
        value
    };
    value
        .as_i64()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(|| error("invalid integer or enum"))
}
fn optional_integer(doc: &Document, value: &Value, name: &str) -> Result<Option<i32>, String> {
    field(doc, value, name)?
        .filter(|v| !matches!(v, Value::Null))
        .map(|v| integer(doc, v))
        .transpose()
}
fn number(value: &Value) -> Result<f32, String> {
    let number = value
        .as_f64()
        .ok_or_else(|| error("invalid PMT or laser number"))?;
    let f = number as f32;
    if !number.is_finite() || !f.is_finite() {
        return Err(error("non-finite PMT or laser number"));
    }
    Ok(f)
}
fn optional_number(doc: &Document, value: &Value, name: &str) -> Result<Option<f32>, String> {
    field(doc, value, name)?
        .filter(|v| !matches!(v, Value::Null))
        .map(number)
        .transpose()
}
fn array<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a [Value], String> {
    let array = doc
        .resolve(value)?
        .as_array()
        .ok_or_else(|| error("expected array"))?;
    if array.dimensions.len() != 1 || array.lower_bounds.iter().any(|v| *v != 0) {
        return Err(error("unsupported array dimensions or lower bound"));
    }
    Ok(&array.values)
}
fn numbers(doc: &Document, value: &Value, name: &str) -> Result<Option<Vec<f32>>, String> {
    let Some(value) = field(doc, value, name)?.filter(|v| !matches!(v, Value::Null)) else {
        return Ok(None);
    };
    let values = array(doc, value)?;
    if values.is_empty() || values.len() > 32 {
        return Err(error("invalid PMT vector length"));
    }
    values
        .iter()
        .map(|v| number(doc.resolve(v)?))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

fn bool_array(doc: &Document, value: &Value, name: &str) -> Result<Option<Vec<bool>>, String> {
    let Some(value) = field(doc, value, name)?.filter(|v| !matches!(v, Value::Null)) else {
        return Ok(None);
    };
    let values = array(doc, value)?;
    if values.len() > 4096 {
        return Err(error("oversized boolean array"));
    }
    values
        .iter()
        .map(|v| {
            doc.resolve(v)?
                .as_bool()
                .ok_or_else(|| error("invalid boolean array"))
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}
fn integers(doc: &Document, value: &Value, name: &str) -> Result<Option<Vec<i32>>, String> {
    let Some(value) = field(doc, value, name)?.filter(|v| !matches!(v, Value::Null)) else {
        return Ok(None);
    };
    let (values, size) = if let Some(class) = value.as_class() {
        if !class
            .metadata
            .name
            .starts_with("System.Collections.Generic.List`1[")
        {
            return Err(error("unsupported collection class"));
        }
        let size = integer(doc, required(doc, value, "_size")?)?;
        let values = array(doc, required(doc, value, "_items")?)?;
        if size < 0 || size as usize > values.len() {
            return Err(error("invalid collection length"));
        }
        (values, size as usize)
    } else {
        let values = array(doc, value)?;
        (values, values.len())
    };
    if size > 4096 {
        return Err(error("oversized integer vector"));
    }
    values[..size]
        .iter()
        .map(|v| integer(doc, v))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}
fn bit_array(doc: &Document, value: &Value, name: &str) -> Result<Option<Vec<bool>>, String> {
    let Some(value) = field(doc, value, name)?.filter(|v| !matches!(v, Value::Null)) else {
        return Ok(None);
    };
    if value.as_class().map(|v| v.metadata.name.as_str()) != Some("System.Collections.BitArray") {
        return Err(error("unsupported enable mask class"));
    }
    let length = integer(doc, required(doc, value, "m_length")?)?;
    if !(0..=4096).contains(&length) {
        return Err(error("invalid enable mask length"));
    }
    let words =
        integers(doc, value, "m_array")?.ok_or_else(|| error("missing enable mask data"))?;
    if words.len() < (length as usize).div_ceil(32) {
        return Err(error("truncated enable mask"));
    }
    Ok(Some(
        (0..length as usize)
            .map(|i| (words[i / 32] as u32) & (1 << (i % 32)) != 0)
            .collect(),
    ))
}
fn physical_id(name: &str) -> Result<i32, String> {
    if name == "FSC" {
        return Ok(-2);
    }
    if name == "SSC" {
        return Ok(-1);
    }
    if name == "VSSC" {
        return Ok(-3);
    }
    for (prefix, ids) in [
        (
            "BL",
            &[1, 2, 3, 4, 5, 19, 22, 108, 109, 110, 111, 112, 113, 114][..],
        ),
        (
            "VL",
            &[
                8, 9, 10, 11, 12, 13, 21, 23, 309, 310, 311, 312, 313, 314, 315, 316, 317, 318,
            ],
        ),
        ("RL", &[6, 7, 20, 24, 205, 206, 207, 208]),
        ("YL", &[14, 15, 16, 17, 18, 25, 407, 408, 409, 410, 411]),
        (
            "UV",
            &[
                26, 27, 28, 29, 30, 31, 32, 33, 509, 510, 511, 512, 513, 514, 515, 516, 517, 518,
                519,
            ],
        ),
    ] {
        if let Some(index) = channel_index(name, prefix, ids.len()) {
            return Ok(ids[index]);
        }
    }
    Err(error("unknown physical channel identity"))
}

/// Decode the modified Base64 carrier (`.` represents `/`) and project a bounded
/// NRBF graph. Missing critical identity/configuration never selects defaults.
pub fn decode(carrier: &str) -> Result<InstrumentSnapshot, String> {
    let bytes = decode_carrier(carrier)?;
    project(&nrbf::parse(&bytes)?)
}
/// Reconstruct the legacy scalar-status branch used when no serialized snapshot
/// is available. Inputs are already parsed: negative infinity means an absent
/// status field, whereas NaN means present but unknown. This branch originates
/// in a newly constructed, non-Cyte2 instrument; no current host configuration
/// or live device state participates.
pub(crate) fn from_legacy_status(
    laser_values: [f64; 4],
    pmt_values: [f64; 6],
) -> Result<InstrumentSnapshot, String> {
    let mut diagnostics = vec![
        "Instrument reconstructed from legacy scalar status; UV and modern gain modes are not encoded".into(),
    ];
    // FileManager's LaserPower object initializer leaves LaserCfgType at enum
    // zero. ReadFromInstrumentStatus consequently prioritizes the 561 slot
    // whenever Laser4 is present, even if Laser1 also reports 405.
    let laser_ids = if laser_values[3] != f64::NEG_INFINITY {
        [3, 1, 2]
    } else {
        [0, 1, 2]
    };
    let checked_float = |value: f64, field: &str| -> Result<f32, String> {
        let converted = value as f32;
        if value == f64::INFINITY || (value.is_finite() && !converted.is_finite()) {
            Err(error(&format!(
                "legacy {field} positive infinity or float overflow is unsupported"
            )))
        } else {
            Ok(converted)
        }
    };
    // Validate all provided slots, including an unused 405 slot in the special
    // 561 layout, so unsupported carriers are not silently discarded.
    for (i, value) in laser_values.iter().enumerate() {
        checked_float(*value, &format!("Laser{}", i + 1))?;
    }
    let mut lasers = Vec::with_capacity(3);
    for id in laser_ids {
        let value = laser_values[id as usize];
        let exists = value != f64::NEG_INFINITY;
        let power = if !exists {
            None
        } else if value.is_nan() {
            diagnostics.push(format!("Laser {id} power is unknown (legacy NaN sentinel)"));
            None
        } else {
            Some(checked_float(value, "laser power")?)
        };
        lasers.push(Laser {
            id: if exists { id } else { -1 },
            location: 0,
            power,
        });
    }
    let ids = [0, 1, 2, 3, 4, 5, -1, -1];
    let locations = [5, 4, 2, 1, 6, 3, 0, 0];
    let mut pmts = Vec::with_capacity(8);
    for index in 0..8 {
        let value = pmt_values.get(index).copied().unwrap_or(f64::NEG_INFINITY);
        let exists = value != f64::NEG_INFINITY;
        let default_voltage = if exists {
            let value = checked_float(value, &format!("PMT{}", index + 1))?;
            if value.is_nan() {
                diagnostics.push(format!(
                    "PMT slot {} voltage is unknown (legacy NaN converted to -1)",
                    index + 1
                ));
                -1.
            } else {
                value
            }
        } else {
            -1.
        };
        pmts.push(Pmt {
            id: if exists { ids[index] } else { -1 },
            location: locations[index],
            default_voltage: Some(default_voltage),
            default_voltage_for_cyte2: None,
            min_voltage_for_cyte2: None,
            max_voltage_for_cyte2: None,
            default_gain_for_a10: None,
            mppc_exists: None,
        });
    }
    Ok(InstrumentSnapshot {
        for_cyte2: false,
        raw_type: Some(1),
        instrument_type: InstrumentType::NovoCyte,
        firmware: Some(String::new()),
        is_linear_gain: false,
        pmts,
        lasers,
        pmt_layout: Some(0),
        fsc_trigger_location: Some(0),
        ssc_trigger_location: Some(0),
        diagnostics,
        fl_enable: None,
        ch_lx: Some(vec![0; 32]),
        ch_fx: Some(vec![0; 32]),
        ordered_mppc_ids: Some(Vec::new()),
        ordered_ad_channel_ids: Some(Vec::new()),
        blocked_fl_ids: Some(Vec::new()),
    })
}

pub fn project(doc: &Document) -> Result<InstrumentSnapshot, String> {
    let root = class(doc, doc.root()?, "CytometerInfo")?;
    let for_cyte2 = required(doc, root, "_forCyte2")?
        .as_bool()
        .ok_or_else(|| error("missing or invalid ForCyte2"))?;
    let raw_type = optional_integer(doc, root, "_novoCyteType")?;
    let mut diagnostics = Vec::new();
    let type_id = match raw_type {
        None | Some(0) => {
            diagnostics.push("Legacy type zero resolved using explicit ForCyte2".into());
            if for_cyte2 {
                2
            } else {
                1
            }
        }
        Some(v) => v,
    };
    let instrument_type = match type_id {
        1 => InstrumentType::NovoCyte,
        2 => InstrumentType::Quanteon,
        3 => InstrumentType::NovoCyteS,
        4 => InstrumentType::NovoCyte5Laser,
        5 => InstrumentType::A10,
        6 => InstrumentType::Quanteon2,
        _ => return Err(error("unknown instrument type")),
    };
    let firmware =
        match field(doc, root, "_systemInformation")?.filter(|v| !matches!(v, Value::Null)) {
            None => None,
            Some(value) => {
                let info = array(doc, value)?;
                if info.len() > 128 {
                    return Err(error("oversized system information"));
                }
                info.get(6)
                    .map(|v| doc.resolve(v))
                    .transpose()?
                    .filter(|v| !matches!(v, Value::Null))
                    .map(|v| {
                        v.as_str()
                            .map(str::to_owned)
                            .ok_or_else(|| error("invalid firmware field"))
                    })
                    .transpose()?
            }
        };
    if instrument_type == InstrumentType::A10 {
        let information = field(doc, root, "_systemInformation")?
            .filter(|v| !matches!(v, Value::Null))
            .ok_or_else(|| error("missing A10 firmware container"))?;
        if array(doc, information)?.len() < 7 {
            return Err(error("truncated A10 firmware container"));
        }
    }
    let is_linear_gain = instrument_type == InstrumentType::A10
        && firmware
            .as_deref()
            .filter(|v| !v.is_empty())
            .map(firmware_at_least_520)
            .transpose()?
            .unwrap_or(true);
    let pmt_config = class(doc, required(doc, root, "_pmtConfig")?, "PMTConfig")?;
    let pmt_layout = optional_integer(doc, pmt_config, "_layout")?;
    let pmt_values = array(doc, required(doc, pmt_config, "_list")?)?;
    if pmt_values.is_empty() || pmt_values.len() > 64 {
        return Err(error("invalid PMT list length"));
    }
    let mut pmts = Vec::new();
    let mut ids = BTreeSet::new();
    for value in pmt_values {
        let value = class(doc, value, "PMTInfo")?;
        let id = integer(doc, required(doc, value, "_id")?)?;
        if !(-1..=33).contains(&id) || id == 14 || (id != -1 && !ids.insert(id)) {
            return Err(error("unknown or duplicate PMT ID"));
        }
        let location = integer(doc, required(doc, value, "_location")?)?;
        if !(0..=64).contains(&location) {
            return Err(error("invalid PMT location"));
        }
        let pmt = Pmt {
            id,
            location,
            default_voltage: optional_number(doc, value, "_defaultVoltage")?,
            default_voltage_for_cyte2: numbers(doc, value, "_defaultVoltageForCyte2")?,
            min_voltage_for_cyte2: numbers(doc, value, "_minVoltageForCyte2")?,
            max_voltage_for_cyte2: numbers(doc, value, "_maxVoltageForCyte2")?,
            default_gain_for_a10: numbers(doc, value, "_defaultGainForA10")?,
            mppc_exists: bool_array(doc, value, "_mPPCExists")?,
        };
        let lengths = [
            &pmt.default_voltage_for_cyte2,
            &pmt.min_voltage_for_cyte2,
            &pmt.max_voltage_for_cyte2,
            &pmt.default_gain_for_a10,
        ]
        .iter()
        .filter_map(|v| v.as_ref().map(Vec::len))
        .collect::<BTreeSet<_>>();
        if lengths.len() > 1 {
            return Err(error("inconsistent PMT vector lengths"));
        }
        if let Some(v) = &pmt.default_voltage_for_cyte2 {
            for i in 0..v.len() {
                let (min, max) = pmt.limits(i)?;
                if max <= min {
                    return Err(error("PMT voltage interval is not increasing"));
                }
            }
        }
        pmts.push(pmt);
    }
    let laser_config = class(doc, required(doc, root, "_laserConfig")?, "LaserConfig")?;
    let laser_values = array(doc, required(doc, laser_config, "_list")?)?;
    if laser_values.is_empty() || laser_values.len() > 5 {
        return Err(error("invalid laser list length"));
    }
    let mut lasers = Vec::new();
    let mut ids = BTreeSet::new();
    let mut locations = BTreeSet::new();
    for value in laser_values {
        let value = class(doc, value, "LaserInfo")?;
        let id = integer(doc, required(doc, value, "_id")?)?;
        let location = integer(doc, required(doc, value, "_location")?)?;
        if !(-1..=4).contains(&id) || (id != -1 && !ids.insert(id)) {
            return Err(error("unknown or duplicate laser ID"));
        }
        if !(0..=5).contains(&location) || (location != 0 && !locations.insert(location)) {
            return Err(error("invalid or duplicate laser location"));
        }
        // LaserInfo constructs _power as NaN and IsPowerKnown explicitly
        // treats that sentinel as unknown. Other numeric fields remain strict.
        let power = match field(doc, value, "_power")? {
            Some(value) if value.as_f64().is_some_and(f64::is_nan) => {
                diagnostics.push(format!("Laser {id} power is unknown (source NaN sentinel)"));
                None
            }
            _ => optional_number(doc, value, "_power")?,
        };
        lasers.push(Laser {
            id,
            location,
            power,
        });
    }
    // The source deserialization compatibility rule explicitly selects Legacy
    // placement here, regardless of the serialized PMT layout value.
    if pmts.first().is_some_and(|p| p.location == 0) {
        if pmts.len() < 6 || lasers.len() < 2 {
            return Err(error("incomplete legacy default PMT placement"));
        }
        let positions = if lasers.len() == 3 && lasers[0].id != 3 && lasers[1].id == 3 {
            if lasers[0].id == 0 {
                [7, 4, 2, 1, 6, 3]
            } else {
                [5, 4, 2, 1, 7, 3]
            }
        } else {
            [5, 4, 2, 1, 6, 3]
        };
        for (pmt, location) in pmts.iter_mut().zip(positions) {
            pmt.location = location;
        }
        diagnostics.push(
            "Legacy zero PMT location reconstructed using source compatibility placement".into(),
        );
    }
    let mut fsc_trigger_location = optional_integer(doc, laser_config, "_fscTriggerLaserLocation")?;
    let mut ssc_trigger_location = optional_integer(doc, laser_config, "_sscTriggerLaserLocation")?;
    if [fsc_trigger_location, ssc_trigger_location]
        .iter()
        .flatten()
        .any(|v| !(0..=5).contains(v))
    {
        return Err(error("invalid trigger laser location"));
    }
    if instrument_type == InstrumentType::A10 {
        fsc_trigger_location = Some(3);
        ssc_trigger_location = Some(3);
    }
    if pmts.iter().any(|p| {
        p.default_voltage_for_cyte2.is_some()
            && (p.min_voltage_for_cyte2.is_none()
                || p.max_voltage_for_cyte2.is_none()
                || p.default_gain_for_a10.is_none())
    }) {
        diagnostics.push("Absent PMT arrays retain source absence; accessors apply observed legacy min=0, max=10 and A10 gain=0 compatibility rules".into());
    }
    let fl_enable = bit_array(doc, root, "_flEnable")?;
    let ch_lx = integers(doc, root, "_chLx")?;
    let ch_fx = integers(doc, root, "_chFx")?;
    if ch_lx.as_ref().map(Vec::len) != ch_fx.as_ref().map(Vec::len) {
        return Err(error("inconsistent channel mapping lengths"));
    }
    let ordered_mppc_ids = integers(doc, root, "_orderedMPPCID")?;
    let ordered_ad_channel_ids = integers(doc, root, "_orderedADChannelID")?;
    let blocked_fl_ids = integers(doc, root, "_blockedFLDueQCFail")?;
    for values in [&ordered_mppc_ids, &ordered_ad_channel_ids]
        .into_iter()
        .flatten()
    {
        if values.iter().any(|v| *v < 0)
            || values.iter().collect::<BTreeSet<_>>().len() != values.len()
        {
            return Err(error("invalid or duplicate ordered channel identity"));
        }
    }
    Ok(InstrumentSnapshot {
        fl_enable,
        ch_lx,
        ch_fx,
        ordered_mppc_ids,
        ordered_ad_channel_ids,
        blocked_fl_ids,
        for_cyte2,
        raw_type,
        instrument_type,
        firmware,
        is_linear_gain,
        pmts,
        lasers,
        pmt_layout,
        fsc_trigger_location,
        ssc_trigger_location,
        diagnostics,
    })
}

impl Pmt {
    fn limits(&self, index: usize) -> Result<(f32, f32), String> {
        let get = |v: &Option<Vec<f32>>, fallback: f32| -> Result<f32, String> {
            match v {
                Some(v) => v
                    .get(index)
                    .copied()
                    .ok_or_else(|| error("PMT voltage index out of range")),
                None if self.default_voltage_for_cyte2.is_some() => Ok(fallback),
                None => Err(error("missing PMT voltage bounds")),
            }
        };
        let min = get(&self.min_voltage_for_cyte2, 0.)?;
        let max = get(&self.max_voltage_for_cyte2, 10.)?;
        if max <= min {
            return Err(error("PMT voltage interval is not increasing"));
        }
        Ok((min, max))
    }
}
impl InstrumentSnapshot {
    pub fn is_a10(&self) -> bool {
        self.instrument_type == InstrumentType::A10
    }
    pub fn check_availability(&self, physical: &str) -> Result<(), String> {
        let id = self.detection_id(physical)?;
        if physical == "FSC" || (physical == "SSC" && !self.is_linear_gain) {
            return Ok(());
        }
        let laser = self.laser_id(physical)?;
        if !self.lasers.iter().any(|l| l.id == laser) || self.pmt(physical)?.is_none() {
            return Err(error("detector PMT or laser is unavailable"));
        }
        if self.for_cyte2 {
            let location = self
                .laser_location(physical)?
                .ok_or_else(|| error("detector laser location unavailable"))?;
            let pmt = self.pmt(physical)?.unwrap();
            if !pmt
                .mppc_exists
                .as_ref()
                .and_then(|v| v.get(location - 1))
                .copied()
                .unwrap_or(false)
            {
                return Err(error(
                    "detector MPPC is absent or its availability is unknown",
                ));
            }
            if self.is_a10() {
                let location_index = match physical {
                    "VSSC" => 12,
                    "SSC" => 19,
                    _ => pmt.location,
                };
                // Source A10 enable-index mapping calls GetLaser without a
                // LaserConfig argument, so SSC uses blue even when its trigger
                // laser was configured differently.
                let mapping_location = if physical == "SSC" {
                    self.laser_location("BL1")?.unwrap_or(0)
                } else {
                    location
                };
                let mapping = self
                    .ch_lx
                    .as_ref()
                    .zip(self.ch_fx.as_ref())
                    .and_then(|(lx, fx)| {
                        lx.iter().zip(fx).enumerate().find_map(|(i, (l, f))| {
                            if *l != mapping_location as i32 || *f != location_index {
                                return None;
                            }
                            self.ordered_mppc_ids
                                .as_ref()
                                .and_then(|v| v.iter().position(|id| *id == i as i32))
                                .and_then(|index| {
                                    self.ordered_ad_channel_ids
                                        .as_ref()
                                        .and_then(|v| v.get(index))
                                })
                                .copied()
                        })
                    });
                if let Some(index) = mapping {
                    if self.fl_enable.as_ref().and_then(|v| v.get(index as usize)) == Some(&false) {
                        return Err(error("detector is disabled by the instrument enable mask"));
                    }
                }
                let channel_id = physical_id(physical)?;
                if self
                    .blocked_fl_ids
                    .as_ref()
                    .is_some_and(|v| v.contains(&channel_id))
                {
                    return Err(error("detector is blocked by instrument QC"));
                }
            }
        } else {
            let layout = self
                .pmt_layout
                .ok_or_else(|| error("missing PMT layout for availability"))?;
            if !(0..=4).contains(&layout) {
                return Err(error("unknown PMT layout"));
            }
            let special_three = self.lasers.len() == 3 && self.lasers[1].id == 3;
            if (layout == 0
                && special_three
                && (physical == "BL5" || (physical == "BL2" && self.lasers[0].id == 0)))
                || (layout == 1 && physical == "BL7")
                || (layout == 2 && physical == "BL5" && self.check_availability("YL4").is_ok())
            {
                return Err(error(
                    "detector is excluded by the instrument optical layout",
                ));
            }
            if layout == 2 {
                if self.lasers.len() < 3 || self.pmts.len() < 5 {
                    return Err(error("incomplete FL16 optical layout"));
                }
                if (laser == self.lasers[1].id && id == self.pmts[4].id)
                    || (laser == self.lasers[2].id && id == self.pmts[0].id)
                {
                    return Err(error("detector is excluded by the FL16 optical layout"));
                }
            }
            let channel_id = physical_id(physical)?;
            if channel_id > 0
                && self
                    .fl_enable
                    .as_ref()
                    .and_then(|v| v.get(channel_id as usize - 1))
                    == Some(&false)
            {
                return Err(error("detector is disabled by the instrument enable mask"));
            }
        }
        Ok(())
    }
    pub fn detection_id(&self, physical: &str) -> Result<i32, String> {
        if physical == "FSC" {
            return Ok(12);
        }
        if self.instrument_type == InstrumentType::A10 {
            if physical == "SSC" {
                return Ok(18);
            }
            if physical == "VSSC" {
                return Ok(33);
            }
            let ids = [
                33, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
            ];
            for (prefix, offset, length) in [
                ("UV", 0, 19),
                ("VL", 1, 18),
                ("BL", 5, 14),
                ("YL", 8, 11),
                ("RL", 11, 8),
            ] {
                if let Some(i) = channel_index(physical, prefix, length) {
                    return Ok(ids[offset + i]);
                }
            }
        } else {
            if physical == "SSC" {
                return Ok(13);
            }
            for (prefix, ids) in [
                ("BL", &[0, 1, 5, 2, 3, 6, 7][..]),
                ("VL", &[4, 0, 1, 5, 2, 3, 6, 7]),
                ("UV", &[4, 0, 1, 2, 7, 3, 5, 6]),
                ("YL", &[1, 5, 2, 3, 6, 7]),
                ("RL", &[2, 3, 6, 7]),
            ] {
                if let Some(i) = channel_index(physical, prefix, ids.len()) {
                    return Ok(ids[i]);
                }
            }
        }
        Err(error(&format!("unsupported physical detector {physical}")))
    }
    fn laser_id(&self, physical: &str) -> Result<i32, String> {
        self.detection_id(physical)?;
        for (prefix, id) in [("UV", 4), ("VL", 0), ("BL", 1), ("YL", 3), ("RL", 2)] {
            if physical.starts_with(prefix) {
                return Ok(id);
            }
        }
        if physical == "VSSC" {
            return Ok(0);
        }
        let location = if physical == "SSC" {
            self.ssc_trigger_location
        } else {
            self.fsc_trigger_location
        }
        .filter(|v| *v > 0)
        .unwrap_or(2);
        let explicit = self.lasers.iter().any(|l| l.location != 0);
        Ok(self
            .lasers
            .iter()
            .enumerate()
            .find(|(i, l)| {
                if explicit {
                    l.location == location
                } else {
                    *i + 1 == location as usize
                }
            })
            .map(|(_, l)| l.id)
            .filter(|id| *id != -1)
            .unwrap_or(1))
    }
    /// One-based source laser location; absent/unmapped laser remains None.
    pub fn laser_location(&self, physical: &str) -> Result<Option<usize>, String> {
        let id = self.laser_id(physical)?;
        let explicit = self.lasers.iter().any(|l| l.location != 0);
        Ok(self
            .lasers
            .iter()
            .enumerate()
            .find(|(_, l)| l.id == id)
            .and_then(|(i, l)| {
                if explicit {
                    (l.location > 0).then_some(l.location as usize)
                } else {
                    Some(i + 1)
                }
            }))
    }
    fn pmt(&self, physical: &str) -> Result<Option<&Pmt>, String> {
        let id = self.detection_id(physical)?;
        Ok(self.pmts.iter().find(|p| p.id == id))
    }
    pub(crate) fn default_voltage(&self, physical: &str) -> Result<f32, String> {
        Ok(self
            .pmt(physical)?
            .and_then(|p| p.default_voltage)
            .unwrap_or(-1.))
    }
    pub fn default_gain(&self, physical: &str) -> Result<f32, String> {
        if !self.for_cyte2 {
            return Ok(self.default_voltage(physical)? * 1000.);
        }
        let Some(pmt) = self.pmt(physical)? else {
            return Ok(-1.);
        };
        let Some(index) = self.laser_location(physical)?.map(|n| n - 1) else {
            return Ok(-1.);
        };
        if self.is_linear_gain {
            return Ok(pmt
                .default_gain_for_a10
                .as_ref()
                .and_then(|v| v.get(index))
                .copied()
                .unwrap_or_else(|| {
                    if pmt
                        .default_voltage_for_cyte2
                        .as_ref()
                        .is_some_and(|v| index < v.len())
                    {
                        0.
                    } else {
                        -1.
                    }
                }));
        }
        let Some(v) = pmt
            .default_voltage_for_cyte2
            .as_ref()
            .and_then(|v| v.get(index))
            .copied()
        else {
            return Ok(-1.);
        };
        if v < 0. {
            return Ok(-1.);
        }
        let (min, max) = pmt.limits(index)?;
        finite(((v - min) / (max - min) * 1000_f32).round_ties_even())
    }
    pub fn gain_from_voltage(&self, physical: &str, voltage: f32) -> Result<f32, String> {
        finite(voltage)?;
        let Some(pmt) = self.pmt(physical)? else {
            return Ok(-1.);
        };
        let Some(index) = self.laser_location(physical)?.map(|v| v - 1) else {
            return Ok(-1.);
        };
        if voltage <= 0.
            || !pmt
                .default_voltage_for_cyte2
                .as_ref()
                .is_some_and(|v| index < v.len())
        {
            return Ok(-1.);
        }
        let (min, max) = pmt.limits(index)?;
        finite(((voltage - min) / (max - min) * 1000_f32).round_ties_even())
    }
    /// Apply one PnV setter. Callers propagate non-Cyte2 results to every channel
    /// with the same detection ID, preserving original parameter write order.
    pub fn apply_setting(
        &self,
        physical: &str,
        previous: f32,
        value: f32,
        value_is_gain: bool,
    ) -> Result<f32, String> {
        finite(value)?;
        finite(previous)?;
        self.detection_id(physical)?;
        if !self.for_cyte2 {
            let value = if value == self.default_voltage(physical)? {
                0.
            } else {
                value
            };
            return Ok(if value < 0. {
                previous
            } else {
                ((value as f64 * 1000.).round_ties_even() / 1000.) as f32
            });
        }
        if value_is_gain {
            let value = if value == self.default_gain(physical)? {
                -1.
            } else {
                value
            };
            Ok(if value < -1. {
                previous
            } else {
                value.round_ties_even()
            })
        } else {
            let pmt = self.pmt(physical)?;
            let index = self.laser_location(physical)?.map(|v| v - 1);
            let default = index
                .and_then(|i| {
                    pmt.and_then(|p| p.default_voltage_for_cyte2.as_ref())
                        .and_then(|v| v.get(i))
                })
                .copied();
            let value = if default == Some(value) { -1. } else { value };
            if value < -1. {
                Ok(previous)
            } else {
                self.gain_from_voltage(physical, value)
            }
        }
    }
    pub fn effective_gain(&self, physical: &str, setting: f32) -> Result<f64, String> {
        finite(setting)?;
        let value = if self.for_cyte2 {
            if setting == -1. {
                self.default_gain(physical)?
            } else {
                setting
            }
        } else {
            (if setting == 0. {
                self.default_voltage(physical)?
            } else {
                setting
            }) * 1000_f32
        };
        Ok(finite(value)? as f64)
    }
}
fn finite(v: f32) -> Result<f32, String> {
    if v.is_finite() {
        Ok(v)
    } else {
        Err(error("gain conversion overflow"))
    }
}
fn channel_index(name: &str, prefix: &str, length: usize) -> Option<usize> {
    let suffix = name.strip_prefix(prefix)?;
    let i = suffix.parse::<usize>().ok()?;
    (i >= 1 && i <= length && suffix == i.to_string()).then(|| i - 1)
}

fn firmware_at_least_520(value: &str) -> Result<bool, String> {
    // The observed comparator ignores a prefix before the first digit and one
    // trailing alphabetic suffix. Reject malformed versions instead of guessing.
    let Some(start) = value.find(|c: char| c.is_ascii_digit()) else {
        return Err(error("unrecognized A10 firmware version"));
    };
    let mut text = value[start..].trim();
    if text.ends_with(|c: char| c.is_ascii_alphabetic()) {
        text = &text[..text.len() - 1];
    }
    let parts = text
        .split('.')
        .map(str::parse::<i32>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| error("unrecognized A10 firmware version"))?;
    if parts.is_empty() || parts.len() > 8 || parts.iter().any(|p| *p < 0) {
        return Err(error("unrecognized A10 firmware version"));
    }
    for (i, target) in [5, 2, 0].iter().enumerate() {
        if let Some(p) = parts.get(i) {
            if p != target {
                return Ok(p > target);
            }
        }
    }
    // 5.2 is considered older by the observed length rule; extra zero suffixes equal.
    Ok(parts.len() >= 3)
}
fn decode_carrier(text: &str) -> Result<Vec<u8>, String> {
    if text.is_empty() || text.len() > MAX_CARRIER {
        return Err(error("empty or oversized carrier"));
    }
    let text = text
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect::<Vec<_>>();
    if text.is_empty() || text.len() % 4 != 0 {
        return Err(error("invalid Base64 length"));
    }
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
    let value = |b: u8| match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' | b'.' => Some(63),
        _ => None,
    };
    for (i, chunk) in text.chunks_exact(4).enumerate() {
        let a = value(chunk[0]).ok_or_else(|| error("invalid Base64 character"))?;
        let b = value(chunk[1]).ok_or_else(|| error("invalid Base64 character"))?;
        let padding = if chunk[2] == b'=' {
            2
        } else if chunk[3] == b'=' {
            1
        } else {
            0
        };
        if padding > 0 && (i + 1 != text.len() / 4 || chunk[3] != b'=') {
            return Err(error("invalid Base64 padding"));
        }
        let c = if padding == 2 {
            0
        } else {
            value(chunk[2]).ok_or_else(|| error("invalid Base64 character"))?
        };
        let d = if padding > 0 {
            0
        } else {
            value(chunk[3]).ok_or_else(|| error("invalid Base64 character"))?
        };
        if (padding == 2 && b & 15 != 0) || (padding == 1 && c & 3 != 0) {
            return Err(error("noncanonical Base64 padding bits"));
        }
        bytes.push((a << 2) | (b >> 4));
        if padding < 2 {
            bytes.push((b << 4) | (c >> 2));
        }
        if padding == 0 {
            bytes.push((c << 6) | d);
        }
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    // Synthetic NRBF writer, limited to records needed by these projection tests.
    // It contains no vendor serialized bytes or executable object behavior.
    enum Node {
        Bool(bool),
        Int(i32),
        Float(f32),
        Text(String),
        Null,
        Array(Vec<Node>),
        Floats(Vec<f32>),
        Class(&'static str, Vec<(&'static str, Node)>),
    }
    fn text(out: &mut Vec<u8>, text: &str) {
        let mut n = text.len();
        while n >= 128 {
            out.push((n as u8) | 128);
            n >>= 7;
        }
        out.push(n as u8);
        out.extend(text.as_bytes());
    }
    fn write(out: &mut Vec<u8>, node: Node, id: &mut i32) {
        let mut object_id = || {
            *id += 1;
            *id
        };
        match node {
            Node::Bool(v) => out.extend([8, 1, u8::from(v)]),
            Node::Int(v) => {
                out.extend([8, 8]);
                out.extend(v.to_le_bytes());
            }
            Node::Float(v) => {
                out.extend([8, 11]);
                out.extend(v.to_le_bytes());
            }
            Node::Null => out.push(10),
            Node::Text(s) => {
                out.push(6);
                out.extend(object_id().to_le_bytes());
                text(out, &s)
            }
            Node::Array(values) => {
                out.push(16);
                out.extend(object_id().to_le_bytes());
                out.extend((values.len() as i32).to_le_bytes());
                for v in values {
                    write(out, v, id)
                }
            }
            Node::Floats(values) => {
                out.push(15);
                out.extend(object_id().to_le_bytes());
                out.extend((values.len() as i32).to_le_bytes());
                out.push(11);
                for v in values {
                    out.extend(v.to_le_bytes())
                }
            }
            Node::Class(name, members) => {
                out.push(5);
                out.extend(object_id().to_le_bytes());
                text(out, &format!("NovoCyte.SysClass.{name}"));
                out.extend((members.len() as i32).to_le_bytes());
                for (n, _) in &members {
                    text(out, n)
                }
                out.extend(vec![2; members.len()]);
                out.extend(1_i32.to_le_bytes());
                for (_, v) in members {
                    write(out, v, id)
                }
            }
        }
    }
    fn pmt(id: i32) -> Node {
        Node::Class(
            "PMTInfo",
            vec![
                ("_id", Node::Int(id)),
                ("_location", Node::Int(1)),
                (
                    "_mPPCExists",
                    Node::Array(vec![Node::Bool(true), Node::Bool(true), Node::Bool(true)]),
                ),
                ("_defaultVoltage", Node::Float(0.65)),
                ("_defaultVoltageForCyte2", Node::Floats(vec![4., 5., 6.])),
                ("_minVoltageForCyte2", Node::Floats(vec![0., 0., 0.])),
                ("_maxVoltageForCyte2", Node::Floats(vec![10., 10., 10.])),
                ("_defaultGainForA10", Node::Floats(vec![100., 200., 300.])),
            ],
        )
    }
    fn snapshot(kind: i32, cyte2: bool, firmware: &str) -> Node {
        Node::Class(
            "CytometerInfo",
            vec![
                ("_forCyte2", Node::Bool(cyte2)),
                ("_novoCyteType", Node::Int(kind)),
                (
                    "_systemInformation",
                    Node::Array(
                        (0..7)
                            .map(|i| {
                                if i == 6 {
                                    Node::Text(firmware.into())
                                } else {
                                    Node::Null
                                }
                            })
                            .collect(),
                    ),
                ),
                (
                    "_pmtConfig",
                    Node::Class(
                        "PMTConfig",
                        vec![
                            ("_list", Node::Array(vec![pmt(0), pmt(19)])),
                            ("_layout", Node::Int(0)),
                        ],
                    ),
                ),
                (
                    "_laserConfig",
                    Node::Class(
                        "LaserConfig",
                        vec![(
                            "_list",
                            Node::Array(
                                [0, 1, 2]
                                    .into_iter()
                                    .map(|id| {
                                        Node::Class(
                                            "LaserInfo",
                                            vec![
                                                ("_id", Node::Int(id)),
                                                ("_location", Node::Int(0)),
                                                ("_power", Node::Float(100.)),
                                            ],
                                        )
                                    })
                                    .collect(),
                            ),
                        )],
                    ),
                ),
            ],
        )
    }
    fn bytes(node: Node) -> Vec<u8> {
        let mut bytes = vec![0];
        for i in [1_i32, -1, 1, 0] {
            bytes.extend(i.to_le_bytes())
        }
        bytes.push(12);
        bytes.extend(1_i32.to_le_bytes());
        text(&mut bytes, "Synthetic.Test");
        write(&mut bytes, node, &mut 0);
        bytes.push(11);
        bytes
    }
    fn project_node(node: Node) -> Result<InstrumentSnapshot, String> {
        project(&nrbf::parse(&bytes(node))?)
    }
    fn replace(node: &mut Node, name: &str, value: Node) {
        if let Node::Class(_, fields) = node {
            if let Some(field) = fields.iter_mut().find(|(key, _)| *key == name) {
                field.1 = value
            } else {
                fields.push((Box::leak(name.to_owned().into_boxed_str()), value))
            }
        } else {
            panic!("class expected")
        }
    }
    fn encode(bytes: &[u8]) -> String {
        let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+.";
        let mut out = String::new();
        for c in bytes.chunks(3) {
            let a = c[0];
            let b = c.get(1).copied().unwrap_or(0);
            let d = c.get(2).copied().unwrap_or(0);
            out.push(alphabet[(a >> 2) as usize] as char);
            out.push(alphabet[(((a & 3) << 4) | (b >> 4)) as usize] as char);
            out.push(if c.len() > 1 {
                alphabet[(((b & 15) << 2) | (d >> 6)) as usize] as char
            } else {
                '='
            });
            out.push(if c.len() > 2 {
                alphabet[(d & 63) as usize] as char
            } else {
                '='
            });
        }
        out
    }
    #[test]
    fn projects_synthetic_modified_base64_without_deserialization() {
        let data = bytes(snapshot(5, true, "V5.2.0"));
        let parsed = decode(&encode(&data)).unwrap();
        assert_eq!(parsed.instrument_type, InstrumentType::A10);
        assert!(parsed.is_linear_gain);
        assert_eq!(parsed.lasers[1].id, 1);
        assert_eq!(parsed.default_gain("BL1").unwrap(), 200.);
        assert_eq!(parsed.fsc_trigger_location, Some(3));
    }
    #[test]
    fn legacy_type_resolution_requires_explicit_family() {
        let s = project_node(snapshot(0, true, "2.4.0")).unwrap();
        assert_eq!(s.instrument_type, InstrumentType::Quanteon);
        assert!(!s.diagnostics.is_empty());
        let mut node = snapshot(1, false, "");
        replace(&mut node, "_forCyte2", Node::Null);
        assert!(project_node(node).is_err());
        assert!(project_node(snapshot(99, true, "")).is_err());
    }
    #[test]
    fn a10_firmware_controls_mode_at_observed_boundary() {
        for (v, linear) in [
            ("", true),
            ("V5.2.0", true),
            ("v5.2.0a", true),
            ("5.1.99", false),
            ("5.2", false),
            ("6.0.0", true),
        ] {
            assert_eq!(
                project_node(snapshot(5, true, v)).unwrap().is_linear_gain,
                linear,
                "{v}"
            );
        }
        assert!(project_node(snapshot(5, true, "unknown")).is_err());
    }
    #[test]
    fn detector_mapping_keeps_instrument_domains_separate() {
        let ordinary = project_node(snapshot(2, true, "")).unwrap();
        let spectral = project_node(snapshot(5, true, "")).unwrap();
        assert_eq!(ordinary.detection_id("BL1").unwrap(), 0);
        assert_eq!(spectral.detection_id("BL1").unwrap(), 19);
        assert_eq!(ordinary.detection_id("UV7").unwrap(), 5);
        assert_eq!(spectral.detection_id("UV19").unwrap(), 32);
        assert!(ordinary.detection_id("BL14").is_err());
        assert!(spectral.detection_id("BL01").is_err());
        assert_eq!(spectral.detection_id("VSSC").unwrap(), 33);
    }
    #[test]
    fn gain_setters_preserve_rounding_defaults_and_negative_noop() {
        let s = project_node(snapshot(2, true, "")).unwrap();
        assert_eq!(s.default_gain("BL1").unwrap(), 500.);
        assert_eq!(s.apply_setting("BL1", 77., 500., true).unwrap(), -1.);
        assert_eq!(s.apply_setting("BL1", 77., 400.5, true).unwrap(), 400.);
        assert_eq!(s.apply_setting("BL1", 77., 401.5, true).unwrap(), 402.);
        assert_eq!(s.apply_setting("BL1", 77., -2., true).unwrap(), 77.);
        assert_eq!(s.apply_setting("BL1", 77., 5., false).unwrap(), -1.);
        assert_eq!(s.apply_setting("BL1", 77., 4., false).unwrap(), 400.);
        assert_eq!(s.effective_gain("BL1", -1.).unwrap(), 500.);
        let s = project_node(snapshot(1, false, "")).unwrap();
        assert_eq!(s.apply_setting("BL1", 0.7, 0.65, false).unwrap(), 0.);
        assert_eq!(s.apply_setting("BL1", 0.7, -0.1, false).unwrap(), 0.7);
        assert_eq!(
            s.effective_gain("BL1", 0.).unwrap(),
            (0.65_f32 * 1000.) as f64
        );
    }
    #[test]
    fn missing_vectors_retain_absence_but_apply_compatibility_defaults() {
        let mut p = pmt(0);
        replace(&mut p, "_minVoltageForCyte2", Node::Null);
        replace(&mut p, "_maxVoltageForCyte2", Node::Null);
        replace(&mut p, "_defaultGainForA10", Node::Null);
        let mut n = snapshot(2, true, "");
        replace(
            &mut n,
            "_pmtConfig",
            Node::Class("PMTConfig", vec![("_list", Node::Array(vec![p]))]),
        );
        let s = project_node(n).unwrap();
        assert!(s.pmts[0].min_voltage_for_cyte2.is_none());
        assert_eq!(s.default_gain("BL1").unwrap(), 500.);
        assert!(!s.diagnostics.is_empty());
    }
    #[test]
    fn rejects_duplicate_ids_nonfinite_and_mismatched_vectors() {
        for ps in [
            vec![pmt(0), pmt(0)],
            {
                let mut p = pmt(0);
                replace(&mut p, "_defaultVoltage", Node::Float(f32::NAN));
                vec![p]
            },
            {
                let mut p = pmt(0);
                replace(&mut p, "_minVoltageForCyte2", Node::Floats(vec![0.]));
                vec![p]
            },
        ] {
            let mut n = snapshot(2, true, "");
            replace(
                &mut n,
                "_pmtConfig",
                Node::Class("PMTConfig", vec![("_list", Node::Array(ps))]),
            );
            assert!(project_node(n).is_err());
        }
    }
    #[test]
    fn explicit_laser_locations_override_array_order_and_unknown_stays_unknown() {
        let mut s = project_node(snapshot(2, true, "")).unwrap();
        assert_eq!(s.laser_location("BL1").unwrap(), Some(2));
        s.lasers[1].location = 3;
        assert_eq!(s.laser_location("BL1").unwrap(), Some(3));
        assert_eq!(s.default_gain("BL1").unwrap(), 600.);
        assert_eq!(s.laser_location("VL1").unwrap(), None);
        assert_eq!(s.laser_location("YL1").unwrap(), None);
    }
    #[test]
    fn rejects_foreign_root_and_invalid_carriers() {
        let mut node = snapshot(5, true, "");
        if let Node::Class(name, _) = &mut node {
            *name = "Other"
        }
        assert!(project_node(node).is_err());
        for value in ["", "AAA", "AB==", "AA=A", "AA==AAAA", "@@@@"] {
            assert!(decode_carrier(value).is_err(), "{value}");
        }
        assert_eq!(decode_carrier("..8=").unwrap(), vec![255, 255]);
    }
    #[test]
    fn availability_checks_mppc_and_a10_enable_mapping_and_qc() {
        let mut s = project_node(snapshot(5, true, "")).unwrap();
        assert!(s.check_availability("BL1").is_ok());
        s.pmts[1].mppc_exists = None;
        assert!(s.check_availability("BL1").unwrap_err().contains("MPPC"));
        s.pmts[1].mppc_exists = Some(vec![true; 3]);
        s.ch_lx = Some(vec![2]);
        s.ch_fx = Some(vec![1]);
        s.ordered_mppc_ids = Some(vec![0]);
        s.ordered_ad_channel_ids = Some(vec![4]);
        s.fl_enable = Some(vec![true, true, true, true, false]);
        assert!(s
            .check_availability("BL1")
            .unwrap_err()
            .contains("enable mask"));
        s.fl_enable = None;
        s.blocked_fl_ids = Some(vec![1]);
        assert!(s.check_availability("BL1").unwrap_err().contains("QC"));
        s.blocked_fl_ids = None;
        assert!(s.check_availability("BL1").is_ok());
        assert!(s.check_availability("YL1").is_err());
        assert!(s.check_availability("FSC").is_ok());
    }
    #[test]
    fn availability_respects_legacy_optical_exclusions_and_enable_bits() {
        let mut s = project_node(snapshot(1, false, "")).unwrap();
        assert!(s.check_availability("BL1").is_ok());
        s.fl_enable = Some(vec![false]);
        assert!(s.check_availability("BL1").is_err());
        s.fl_enable = None;
        s.pmt_layout = None;
        assert!(s.check_availability("BL1").is_err());
        s.pmt_layout = Some(2);
        assert!(s
            .check_availability("BL1")
            .unwrap_err()
            .contains("incomplete FL16"));
        assert!(s.check_availability("SSC").is_ok());
    }
    #[test]
    fn legacy_zero_location_uses_observed_six_slot_placement() {
        let mut ps = Vec::new();
        for id in 0..6 {
            let mut p = pmt(id);
            replace(&mut p, "_location", Node::Int(0));
            ps.push(p);
        }
        let mut n = snapshot(2, true, "");
        replace(
            &mut n,
            "_pmtConfig",
            Node::Class("PMTConfig", vec![("_list", Node::Array(ps))]),
        );
        let s = project_node(n).unwrap();
        assert_eq!(
            s.pmts.iter().map(|p| p.location).collect::<Vec<_>>(),
            vec![5, 4, 2, 1, 6, 3]
        );
        assert!(s.diagnostics.iter().any(|d| d.contains("zero PMT")));
    }
    #[test]
    fn missing_a10_firmware_container_is_not_a_known_new_instrument() {
        let mut n = snapshot(5, true, "");
        replace(&mut n, "_systemInformation", Node::Null);
        assert!(project_node(n).unwrap_err().contains("firmware container"));
        let mut n = snapshot(5, true, "");
        replace(&mut n, "_systemInformation", Node::Array(vec![]));
        assert!(project_node(n).unwrap_err().contains("firmware container"));
    }
    #[test]
    fn a10_ssc_enable_mapping_uses_blue_even_when_trigger_is_red() {
        let mut s = project_node(snapshot(5, true, "")).unwrap();
        let mut p = s.pmts[1].clone();
        p.id = 18;
        s.pmts.push(p);
        assert_eq!(s.laser_location("SSC").unwrap(), Some(3));
        s.ch_lx = Some(vec![2]);
        s.ch_fx = Some(vec![19]);
        s.ordered_mppc_ids = Some(vec![0]);
        s.ordered_ad_channel_ids = Some(vec![0]);
        s.fl_enable = Some(vec![false]);
        assert!(s
            .check_availability("SSC")
            .unwrap_err()
            .contains("enable mask"));
    }
    #[test]
    fn laser_nan_sentinel_is_unknown_but_infinity_remains_invalid() {
        for (power, valid) in [
            (f32::NAN, true),
            (f32::INFINITY, false),
            (f32::NEG_INFINITY, false),
        ] {
            let mut n = snapshot(5, true, "5.2.0");
            replace(
                &mut n,
                "_laserConfig",
                Node::Class(
                    "LaserConfig",
                    vec![(
                        "_list",
                        Node::Array(vec![Node::Class(
                            "LaserInfo",
                            vec![
                                ("_id", Node::Int(1)),
                                ("_location", Node::Int(2)),
                                ("_power", Node::Float(power)),
                            ],
                        )]),
                    )],
                ),
            );
            let parsed = project_node(n);
            assert_eq!(parsed.is_ok(), valid);
            if let Ok(snapshot) = parsed {
                assert_eq!(snapshot.lasers[0].power, None);
                assert!(snapshot
                    .diagnostics
                    .iter()
                    .any(|d| d.contains("source NaN sentinel")));
                assert!(snapshot.check_availability("BL1").is_ok());
            }
        }
    }
    #[test]
    fn legacy_status_full_three_laser_layout_preserves_slot_voltage_identity() {
        let instrument = from_legacy_status(
            [100., 110., 120., f64::NEG_INFINITY],
            [0.501, 0.602, 0.703, 0.804, 0.905, 0.406],
        )
        .unwrap();
        assert_eq!(
            instrument.lasers.iter().map(|l| l.id).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        assert_eq!(
            instrument.pmts.iter().map(|p| p.id).collect::<Vec<_>>(),
            vec![0, 1, 2, 3, 4, 5, -1, -1]
        );
        assert_eq!(
            instrument
                .pmts
                .iter()
                .map(|p| p.location)
                .collect::<Vec<_>>(),
            vec![5, 4, 2, 1, 6, 3, 0, 0]
        );
        assert!(!instrument.for_cyte2);
        assert!(!instrument.is_linear_gain);
        assert_eq!(instrument.default_gain("BL1").unwrap(), 0.501_f32 * 1000.);
        assert_eq!(instrument.default_gain("VL1").unwrap(), 0.905_f32 * 1000.);
        assert_eq!(instrument.default_gain("RL1").unwrap(), 0.703_f32 * 1000.);
        for channel in [
            "BL1", "BL2", "BL3", "BL4", "BL5", "VL1", "VL2", "RL1", "RL2",
        ] {
            assert!(instrument.check_availability(channel).is_ok(), "{channel}");
        }
        assert!(instrument.check_availability("YL1").is_err());
        assert!(instrument.check_availability("UV1").is_err());
    }
    #[test]
    fn legacy_status_laser4_forces_561_slot_even_with_405_present() {
        let instrument = from_legacy_status([105., 110., 120., 130.], [0.5; 6]).unwrap();
        assert_eq!(
            instrument.lasers.iter().map(|l| l.id).collect::<Vec<_>>(),
            vec![3, 1, 2]
        );
        assert_eq!(instrument.lasers[0].power, Some(130.));
        assert!(instrument.check_availability("VL1").is_err());
        assert!(instrument.check_availability("YL1").is_ok());
        assert_eq!(instrument.laser_location("YL1").unwrap(), Some(1));
        // This is 561/488/640, not 488/561/640: the latter's BL5
        // legacy exclusion and different PMT slots must not be inferred.
        assert!(instrument.check_availability("BL5").is_ok());
        assert_eq!(instrument.default_gain("YL1").unwrap(), 500.);
    }
    #[test]
    fn legacy_status_distinguishes_absent_and_unknown_lasers_and_pmts() {
        let missing = f64::NEG_INFINITY;
        let instrument = from_legacy_status(
            [missing, 100., missing, f64::NAN],
            [f64::NAN, missing, 0.6, missing, 0.7, 0.8],
        )
        .unwrap();
        assert_eq!(
            instrument.lasers.iter().map(|l| l.id).collect::<Vec<_>>(),
            vec![3, 1, -1]
        );
        assert_eq!(instrument.lasers[0].power, None);
        assert_eq!(instrument.pmts[0].id, 0);
        assert_eq!(instrument.pmts[0].default_voltage, Some(-1.));
        assert_eq!(instrument.pmts[1].id, -1);
        assert_eq!(instrument.pmts[1].location, 4);
        assert!(instrument.check_availability("BL1").is_ok());
        assert_eq!(instrument.effective_gain("BL1", 0.).unwrap(), -1000.);
        assert!(instrument.check_availability("BL2").is_err());
        assert!(instrument.check_availability("RL1").is_err());
        let none = from_legacy_status([missing; 4], [missing; 6]).unwrap();
        assert!(none.lasers.iter().all(|l| l.id == -1));
        assert!(none.pmts.iter().all(|p| p.id == -1));
        assert!(none.check_availability("BL1").is_err());
    }
    #[test]
    fn legacy_status_default_gain_sentinel_reset_and_positive_infinity_limit() {
        let instrument = from_legacy_status(
            [100., 100., 100., f64::NEG_INFINITY],
            [f64::NAN, 0.6, 0.7, 0.8, 0.9, 0.5],
        )
        .unwrap();
        assert_eq!(
            instrument.apply_setting("BL1", 0.8, -1., false).unwrap(),
            0.
        );
        assert_eq!(
            instrument.apply_setting("BL2", 0.8, 0.6, false).unwrap(),
            0.
        );
        assert_eq!(
            instrument.effective_gain("BL2", 0.).unwrap(),
            (0.6_f32 * 1000.) as f64
        );
        assert!(
            from_legacy_status([f64::INFINITY, 100., 100., 100.], [0.5; 6])
                .unwrap_err()
                .contains("positive infinity")
        );
        assert!(from_legacy_status([100.; 4], [f64::INFINITY; 6]).is_err());
        assert!(from_legacy_status([100.; 4], [f64::MAX; 6]).is_err());
    }
}
