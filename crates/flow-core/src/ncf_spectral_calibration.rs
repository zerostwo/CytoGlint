//! Inert saved calibration evidence. No callback defaults, gain conversion,
//! normalization or population fitting is performed by this projection.
use crate::{
    ncf_saved_state::SavedField,
    nrbf::{BinaryType, Class, Document, Primitive, Value},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 10_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedSpectralCalibration {
    pub spectra_normal_to_data_peak: SavedField<bool>,
    pub laser_powers: SavedField<BTreeMap<String, f64>>,
    pub laser_power_percentages: SavedField<BTreeMap<String, f64>>,
    pub linear_gain: SavedField<bool>,
    pub origin_channel_gains: SavedField<BTreeMap<String, f64>>,
    pub origin_gain_custom: SavedField<bool>,
    pub channel_gains: SavedField<BTreeMap<String, f64>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedSpectrumCalibration {
    pub origin_channel_gains: SavedField<BTreeMap<String, f64>>,
    pub origin_gain_custom: SavedField<bool>,
    pub use_qc_gain_coefficients: SavedField<bool>,
}

fn error(message: &str) -> String {
    format!("Unsupported NCF spectral calibration: {message}")
}
fn class<'a>(doc: &'a Document, value: &'a Value) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    let mut names = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata
            .member_names
            .iter()
            .any(|name| !names.insert(name))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(c)
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    doc.resolve(
        c.member(name)
            .ok_or_else(|| error("missing dictionary member"))?,
    )
}
fn generic(name: &str, container: &str) -> bool {
    let prefix = format!("System.Collections.Generic.{container}`2[[");
    let Some(body) = name
        .strip_prefix(&prefix)
        .and_then(|n| n.strip_suffix("]]"))
    else {
        return false;
    };
    let args: Vec<_> = body.split("],[").collect();
    args.len() == 2
        && args
            .iter()
            .zip(["System.String", "System.Double"])
            .all(|(arg, expected)| {
                if arg.contains(['[', ']']) {
                    return false;
                }
                let mut parts = arg.split(',').map(str::trim);
                parts.next() == Some(expected) && parts.next() == Some("mscorlib")
            })
}
fn dictionary(doc: &Document, value: &Value) -> Result<BTreeMap<String, f64>, String> {
    let c = class(doc, value)?;
    if !generic(&c.metadata.name, "Dictionary") {
        return Err(error("expected Dictionary<String, Double>"));
    }
    let hash_size = match required(doc, c, "HashSize")? {
        Value::Primitive(Primitive::Int32(n)) if *n >= 0 && (*n as usize) <= LIMIT => *n as usize,
        _ => return Err(error("invalid or excessive dictionary HashSize")),
    };
    let pairs = c
        .member("KeyValuePairs")
        .map(|v| doc.resolve(v))
        .transpose()?;
    if matches!(pairs, None | Some(Value::Null)) && hash_size == 0 {
        return Ok(BTreeMap::new());
    }
    let a = pairs
        .and_then(Value::as_array)
        .ok_or_else(|| error("missing dictionary pair array"))?;
    if a.dimensions.len() != 1
        || a.dimensions[0] != a.values.len()
        || (!a.lower_bounds.is_empty() && a.lower_bounds != [0])
        || a.values.len() > LIMIT
        || !match &a.element_type {
            BinaryType::Object => true,
            BinaryType::SystemClass(name) | BinaryType::Class { name, .. } => {
                generic(name, "KeyValuePair")
            }
            _ => false,
        }
        || a.values.len() > hash_size
    {
        return Err(error("invalid or excessive dictionary pair array"));
    }
    let mut out = BTreeMap::new();
    for value in &a.values {
        let pair = class(doc, value)?;
        if !generic(&pair.metadata.name, "KeyValuePair") {
            return Err(error("expected KeyValuePair<String, Double>"));
        }
        let key = required(doc, pair, "key")?
            .as_str()
            .filter(|k| !k.is_empty() && !k.contains('\0'))
            .ok_or_else(|| error("invalid dictionary key"))?;
        let value = match required(doc, pair, "value")? {
            Value::Primitive(Primitive::Double(value)) if value.is_finite() => *value,
            _ => return Err(error("expected finite Double")),
        };
        if out.insert(key.to_owned(), value).is_some() {
            return Err(error("duplicate dictionary key"));
        }
    }
    Ok(out)
}
fn field<T>(
    doc: &Document,
    c: &Class,
    name: &str,
    parse: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    let Some(value) = c.member(name) else {
        return SavedField::Missing;
    };
    match doc.resolve(value) {
        Ok(Value::Null) => SavedField::Null,
        Ok(value) => match parse(value) {
            Ok(value) => SavedField::Decoded { value },
            Err(error) => SavedField::Invalid { error },
        },
        Err(error) => SavedField::Invalid { error },
    }
}
fn boolean(doc: &Document, c: &Class, name: &str) -> SavedField<bool> {
    field(doc, c, name, |value| match value {
        Value::Primitive(Primitive::Boolean(value)) => Ok(*value),
        _ => Err(error("expected Boolean")),
    })
}
pub(crate) fn gains(doc: &Document, c: &Class, name: &str) -> SavedField<BTreeMap<String, f64>> {
    field(doc, c, name, |value| dictionary(doc, value))
}
pub(crate) fn global(doc: &Document, c: &Class) -> SavedSpectralCalibration {
    SavedSpectralCalibration {
        spectra_normal_to_data_peak: boolean(doc, c, "_flagSpectraNormalToDataPeak"),
        laser_powers: gains(doc, c, "_laserPowers"),
        laser_power_percentages: gains(doc, c, "_laserPowerPercentages"),
        linear_gain: boolean(doc, c, "_isLinearGain"),
        origin_channel_gains: gains(doc, c, "_originChannelGains"),
        origin_gain_custom: boolean(doc, c, "_isOriginGainCustom"),
        channel_gains: gains(doc, c, "_channelGains"),
    }
}
pub(crate) fn spectrum(doc: &Document, c: &Class) -> SavedSpectrumCalibration {
    SavedSpectrumCalibration {
        origin_channel_gains: gains(doc, c, "_originChannelGains"),
        origin_gain_custom: boolean(doc, c, "_isOriginGainCustom"),
        use_qc_gain_coefficients: boolean(doc, c, "_flagUseQcGainCoef"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, ClassMetadata};
    use std::sync::Arc;
    const DICT: &str = "System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[System.Double, mscorlib]]";
    const PAIR: &str = "System.Collections.Generic.KeyValuePair`2[[System.String, mscorlib],[System.Double, mscorlib]]";
    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(k, _)| (*k).into()).collect(),
                member_types: vec![BinaryType::Object; fields.len()],
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn int(n: i32) -> Value {
        Value::Primitive(Primitive::Int32(n))
    }
    fn pair(key: &str, value: Value) -> Value {
        object(
            PAIR,
            vec![("key", Value::String(key.into())), ("value", value)],
        )
    }
    fn map(pairs: Vec<Value>) -> Value {
        object(
            DICT,
            vec![
                ("HashSize", int(pairs.len() as i32 + 3)),
                (
                    "KeyValuePairs",
                    Value::Array(Array {
                        dimensions: vec![pairs.len()],
                        lower_bounds: vec![0],
                        element_type: BinaryType::Object,
                        values: pairs,
                    }),
                ),
            ],
        )
    }
    fn doc() -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::new(),
            libraries: BTreeMap::new(),
        }
    }
    fn parsed(value: Value) -> SavedField<BTreeMap<String, f64>> {
        let root = object(
            "NovoCyte.ExpClass.RefSpectras",
            vec![("_channelGains", value)],
        );
        global(&doc(), root.as_class().unwrap()).channel_gains
    }
    #[test]
    fn absence_null_empty_and_explicit_false_are_distinct() {
        let root = object(
            "NovoCyte.ExpClass.RefSpectras",
            vec![
                ("_isLinearGain", Value::Primitive(Primitive::Boolean(false))),
                ("_originChannelGains", Value::Null),
            ],
        );
        let g = global(&doc(), root.as_class().unwrap());
        assert_eq!(g.channel_gains, SavedField::Missing);
        assert_eq!(g.origin_channel_gains, SavedField::Null);
        assert_eq!(g.linear_gain, SavedField::Decoded { value: false });
        assert_eq!(
            parsed(object(DICT, vec![("HashSize", int(0))])),
            SavedField::Decoded {
                value: BTreeMap::new()
            }
        );
        assert_eq!(parsed(Value::Null), SavedField::Null);
        assert_eq!(
            serde_json::from_str::<SavedSpectralCalibration>("{}").unwrap(),
            SavedSpectralCalibration::default()
        );
    }
    #[test]
    fn finite_values_are_retained_without_normalization_or_sign_defaults() {
        let result = parsed(map(vec![
            pair("C1", Value::Primitive(Primitive::Double(-0.25))),
            pair("C2", Value::Primitive(Primitive::Double(0.))),
        ]));
        assert_eq!(
            result,
            SavedField::Decoded {
                value: BTreeMap::from([("C1".into(), -0.25), ("C2".into(), 0.)])
            }
        );
        assert!(generic("System.Collections.Generic.Dictionary`2[[System.String, mscorlib, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089],[System.Double, mscorlib, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089]]", "Dictionary"));
    }
    #[test]
    fn malformed_numeric_and_duplicate_keys_are_auxiliary_errors() {
        for value in [
            int(1),
            Value::Null,
            Value::Primitive(Primitive::Double(f64::NAN)),
            Value::Primitive(Primitive::Double(f64::INFINITY)),
        ] {
            assert!(matches!(
                parsed(map(vec![pair("C1", value)])),
                SavedField::Invalid { .. }
            ));
        }
        let p = pair("C1", Value::Primitive(Primitive::Double(1.)));
        assert!(matches!(
            parsed(map(vec![p.clone(), p])),
            SavedField::Invalid { .. }
        ));
        for key in ["", "C\0H"] {
            assert!(matches!(
                parsed(map(vec![pair(
                    key,
                    Value::Primitive(Primitive::Double(1.))
                )])),
                SavedField::Invalid { .. }
            ));
        }
    }
    #[test]
    fn wrong_generic_identity_and_duplicate_members_are_rejected() {
        for name in [
            DICT.replace("System.Double", "System.Single"),
            DICT.replace("mscorlib", "untrusted"),
            format!("{DICT}junk"),
        ] {
            assert!(matches!(
                parsed(object(&name, vec![("HashSize", int(0))])),
                SavedField::Invalid { .. }
            ));
        }
        assert!(matches!(
            parsed(object(
                DICT,
                vec![("HashSize", int(0)), ("HashSize", int(0))]
            )),
            SavedField::Invalid { .. }
        ));
        let wrong = object(
            &PAIR.replace("Double", "Int32"),
            vec![
                ("key", Value::String("C1".into())),
                ("value", Value::Primitive(Primitive::Double(1.))),
            ],
        );
        assert!(matches!(
            parsed(map(vec![wrong])),
            SavedField::Invalid { .. }
        ));
    }
    #[test]
    fn malformed_shapes_capacity_and_array_types_are_bounded() {
        for size in [-1, 10001] {
            assert!(matches!(
                parsed(object(DICT, vec![("HashSize", int(size))])),
                SavedField::Invalid { .. }
            ));
        }
        for (dimensions, bounds, element_type) in [
            (vec![2], vec![0], BinaryType::Object),
            (vec![0], vec![1], BinaryType::Object),
            (vec![0], vec![0, 0], BinaryType::Object),
            (vec![0], vec![0], BinaryType::String),
        ] {
            let a = Value::Array(Array {
                dimensions,
                lower_bounds: bounds,
                element_type,
                values: vec![],
            });
            assert!(matches!(
                parsed(object(
                    DICT,
                    vec![("HashSize", int(3)), ("KeyValuePairs", a)]
                )),
                SavedField::Invalid { .. }
            ));
        }
    }
    #[test]
    fn broken_reference_is_an_error_on_that_field_only() {
        let root = object(
            "NovoCyte.ExpClass.RefSpectrum",
            vec![
                ("_originChannelGains", Value::Reference(999)),
                (
                    "_flagUseQcGainCoef",
                    Value::Primitive(Primitive::Boolean(true)),
                ),
            ],
        );
        let row = spectrum(&doc(), root.as_class().unwrap());
        assert!(matches!(
            row.origin_channel_gains,
            SavedField::Invalid { .. }
        ));
        assert_eq!(
            row.use_qc_gain_coefficients,
            SavedField::Decoded { value: true }
        );
        assert_eq!(row.origin_gain_custom, SavedField::Missing);
    }
}
