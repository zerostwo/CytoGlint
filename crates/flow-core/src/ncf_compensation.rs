//! Inert, bounded projection of saved NCF compensation records.
//!
//! Saved matrices contain the negative inverse of spillover (identity = -I),
//! not percentages. See docs/NCF-MODEL-RECOVERY-RESEARCH.md. This projection does
//! not execute deserialization callbacks, infer control-group membership, or
//! reproduce the application's load-time calibration/link synchronization.

use crate::nrbf::{self, BinaryType, Class, Document, Primitive, PrimitiveType, Value};
use nalgebra::DMatrix;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const MAX_MATRIX_PARAMETERS: usize = 512;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfMatrix {
    pub parameters: Vec<String>,
    /// Serialized row-output/column-input matrix, before vendor vector pruning.
    pub negative_inverse: Vec<Vec<f64>>,
    pub disabled_parameters: Vec<String>,
    pub hidden_parameters: Vec<String>,
    /// Active components not represented by the linear operator (currently dye
    /// backgrounds). These do not participate in channel/residual execution.
    pub unsupported_fields: Vec<String>,
    /// Calibration/provenance retained in the original Graph, not multiplied
    /// into the saved channel matrix on each event evaluation.
    pub metadata_fields: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfOperator {
    pub parameters: Vec<String>,
    /// Actual coefficients: output = coefficients * input, without postgain.
    pub coefficients: Vec<Vec<f64>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NcfCompensationFlags {
    pub enable_link: bool,
    pub expired: bool,
    pub link_expired: bool,
    pub need_manual_update: bool,
    pub need_manual_validate: bool,
    pub need_manual_unmix: bool,
    pub unmix_expired: bool,
    pub sync_expired_from_specimen_to_control_sample: bool,
    pub need_manual_sync_from_specimen_to_control_sample: bool,
    pub need_manual_sync_from_sample_to_control_specimen: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NcfCompensation {
    pub embedded_present: bool,
    pub legacy_compensation_id: i32,
    /// None before resolution, Some(id) only after a matching legacy clone.
    pub resolved_legacy_id: Option<i32>,
    pub id: i32,
    /// 0 = ordinary, 1 = legacy WLS, 2 = LS, 3 = WLS. Unknown values preserved.
    pub unmix_type: i32,
    pub ordinary: Option<NcfMatrix>,
    pub residual: Option<NcfMatrix>,
    pub flags: NcfCompensationFlags,
    /// Saved automatic/control baselines are independent of the applied operator.
    /// Missing/null fields are not populated by running vendor load callbacks.
    #[serde(default)]
    pub saved_states: crate::ncf_saved_state::NcfSavedStates,
    pub diagnostics: Vec<String>,
}

fn error(message: impl std::fmt::Display) -> String {
    format!("Unsupported NCF compensation: {message}")
}
fn typed<'a>(doc: &'a Document, value: &'a Value, name: &str) -> Result<&'a Class, String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected class"))?;
    if c.metadata.name != name {
        return Err(error(format!("expected {name}, found {}", c.metadata.name)));
    }
    check_class(c)?;
    Ok(c)
}
fn check_class(c: &Class) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    if c.values.len() != c.metadata.member_names.len()
        || c.metadata.member_names.iter().any(|s| !seen.insert(s))
    {
        return Err(error("duplicate or mismatched class members"));
    }
    Ok(())
}
fn field<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<Option<&'a Value>, String> {
    c.member(name).map(|v| doc.resolve(v)).transpose()
}
fn required<'a>(doc: &'a Document, c: &'a Class, name: &str) -> Result<&'a Value, String> {
    field(doc, c, name)?.ok_or_else(|| error(format!("missing {name}")))
}
fn int(doc: &Document, value: &Value, enum_name: Option<&str>) -> Result<i32, String> {
    let v = doc.resolve(value)?;
    let v = if v.as_class().is_some() {
        required(
            doc,
            typed(
                doc,
                v,
                enum_name.ok_or_else(|| error("unexpected boxed integer"))?,
            )?,
            "value__",
        )?
    } else {
        v
    };
    match v {
        Value::Primitive(Primitive::Int32(n)) => Ok(*n),
        _ => Err(error("expected Int32")),
    }
}
fn int_field(doc: &Document, c: &Class, name: &str, en: Option<&str>) -> Result<i32, String> {
    field(doc, c, name)?
        .map(|v| int(doc, v, en))
        .transpose()
        .map(|v| v.unwrap_or(0))
}
fn bool_field(doc: &Document, c: &Class, name: &str) -> Result<bool, String> {
    field(doc, c, name)?
        .map(|v| v.as_bool().ok_or_else(|| error(format!("invalid {name}"))))
        .transpose()
        .map(|v| v.unwrap_or(false))
}
fn list<'a>(doc: &'a Document, value: &'a Value, element: &str) -> Result<&'a [Value], String> {
    let c = doc
        .resolve(value)?
        .as_class()
        .ok_or_else(|| error("expected List class"))?;
    check_class(c)?;
    let prefix = format!("System.Collections.Generic.List`1[[{element},");
    if !c.metadata.name.starts_with(&prefix) || !c.metadata.name.ends_with("]]") {
        return Err(error(format!("expected List<{element}>")));
    }
    let count = int(doc, required(doc, c, "_size")?, None)?;
    let a = required(doc, c, "_items")?
        .as_array()
        .ok_or_else(|| error("invalid List backing array"))?;
    if a.dimensions.len() != 1
        || a.lower_bounds.iter().any(|b| *b != 0)
        || a.dimensions[0] != a.values.len()
        || count < 0
        || count as usize > a.values.len()
        || count as usize > MAX_MATRIX_PARAMETERS
    {
        return Err(error("invalid active List length or dimensions"));
    }
    Ok(&a.values[..count as usize])
}
pub(crate) fn names(doc: &Document, value: &Value) -> Result<Vec<String>, String> {
    let mut seen = BTreeSet::new();
    list(doc, value, "System.String")?
        .iter()
        .map(|v| {
            let s = doc
                .resolve(v)?
                .as_str()
                .ok_or_else(|| error("non-string parameter"))?;
            if s.is_empty() || s.contains('\0') || !seen.insert(s.to_owned()) {
                return Err(error("empty, NUL-containing or duplicate parameter"));
            }
            Ok(s.to_owned())
        })
        .collect()
}
fn optional_names(doc: &Document, c: &Class, name: &str) -> Result<Vec<String>, String> {
    match field(doc, c, name)? {
        None | Some(Value::Null) => Ok(vec![]),
        Some(v) => names(doc, v),
    }
}

/// Recognize definitely empty saved lists/dictionaries. Unknown representations
/// remain active metadata; a missing count never makes an object disappear.
fn has_content(doc: &Document, value: &Value) -> Result<bool, String> {
    match doc.resolve(value)? {
        Value::Null => Ok(false),
        Value::String(s) => Ok(!s.is_empty()),
        Value::Array(a) => Ok(!a.values.is_empty()),
        Value::Class(c) => {
            check_class(c)?;
            if c.metadata
                .name
                .starts_with("System.Collections.Generic.List`1[[")
            {
                let size = int(doc, required(doc, c, "_size")?, None)?;
                let a = required(doc, c, "_items")?
                    .as_array()
                    .ok_or_else(|| error("invalid metadata List"))?;
                if size < 0
                    || size as usize > a.values.len()
                    || a.dimensions.len() != 1
                    || a.dimensions[0] != a.values.len()
                    || a.lower_bounds.iter().any(|b| *b != 0)
                {
                    return Err(error("invalid metadata List length"));
                }
                Ok(size != 0)
            } else if c
                .metadata
                .name
                .starts_with("System.Collections.Generic.Dictionary`2[[")
            {
                // Dictionary implements ISerializable using KeyValuePairs.
                if let Some(v) = field(doc, c, "KeyValuePairs")? {
                    match v {
                        Value::Null => Ok(false),
                        Value::Array(a)
                            if a.dimensions.len() == 1
                                && a.dimensions[0] == a.values.len()
                                && a.lower_bounds.iter().all(|b| *b == 0) =>
                        {
                            Ok(!a.values.is_empty())
                        }
                        _ => Err(error("invalid Dictionary KeyValuePairs")),
                    }
                } else {
                    // Empty Dictionary serializations can omit KeyValuePairs
                    // when the backing buckets have never been allocated.
                    Ok(!matches!(
                        field(doc, c, "HashSize")?,
                        Some(Value::Primitive(Primitive::Int32(0)))
                    ))
                }
            } else {
                Ok(true)
            }
        }
        _ => Ok(true),
    }
}

fn optional_string(doc: &Document, c: &Class, name: &str) -> Result<Option<String>, String> {
    field(doc, c, name)?
        .filter(|v| !matches!(v, Value::Null))
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| error(format!("invalid string {name}")))
        })
        .transpose()
}

/// GetUseBackground selects a named unstained background and requires a value
/// for every matrix parameter. Merely archiving an inactive background is not
/// evidence that it participates in event evaluation.
fn has_active_background(doc: &Document, c: &Class, parameters: &[String]) -> Result<bool, String> {
    let Some(active) = optional_string(doc, c, "_activeUnstainName")? else {
        return Ok(false);
    };
    let Some(controls) = field(doc, c, "_unstainControlTypes")? else {
        return Ok(false);
    };
    if !has_content(doc, controls)? {
        return Ok(false);
    }
    let Some(backgrounds) = field(doc, c, "_backgrounds")?.filter(|v| !matches!(v, Value::Null))
    else {
        return Ok(false);
    };
    let backgrounds = list(
        doc,
        backgrounds,
        "NovoCyte.ExpClass.BackgroundForCompMatrix",
    )?;
    let mut selected_name = None;
    for v in backgrounds {
        let bg = typed(doc, v, "NovoCyte.ExpClass.BackgroundForCompMatrix")?;
        if optional_string(doc, bg, "_unstainName")?.as_deref() == Some(active.as_str()) {
            selected_name = optional_string(doc, bg, "_bgName")?;
            break;
        }
    }
    let Some(name) = selected_name.filter(|v| !v.is_empty()) else {
        return Ok(false);
    };
    for v in backgrounds {
        let bg = typed(doc, v, "NovoCyte.ExpClass.BackgroundForCompMatrix")?;
        if optional_string(doc, bg, "_bgName")?.as_deref() != Some(name.as_str()) {
            continue;
        }
        if optional_string(doc, bg, "_unstainName")?.is_none_or(|s| s.is_empty()) {
            return Ok(false);
        }
        let Some(values) = field(doc, bg, "_bgValues")?.filter(|v| !matches!(v, Value::Null))
        else {
            return Ok(false);
        };
        let dict = doc
            .resolve(values)?
            .as_class()
            .ok_or_else(|| error("invalid background dictionary"))?;
        check_class(dict)?;
        if !dict
            .metadata
            .name
            .starts_with("System.Collections.Generic.Dictionary`2[[System.String,")
        {
            return Err(error("unsupported background dictionary type"));
        }
        let Some(pairs) = field(doc, dict, "KeyValuePairs")?.filter(|v| !matches!(v, Value::Null))
        else {
            return Ok(false);
        };
        let a = pairs
            .as_array()
            .ok_or_else(|| error("invalid background KeyValuePairs"))?;
        if a.dimensions.len() != 1
            || a.dimensions[0] != a.values.len()
            || a.lower_bounds.iter().any(|b| *b != 0)
        {
            return Err(error("invalid background dictionary array"));
        }
        let mut keys = BTreeSet::new();
        let mut nan_keys = BTreeSet::new();
        for pair in &a.values {
            let kv = doc
                .resolve(pair)?
                .as_class()
                .ok_or_else(|| error("invalid background pair"))?;
            check_class(kv)?;
            if !kv
                .metadata
                .name
                .starts_with("System.Collections.Generic.KeyValuePair`2[[System.String,")
            {
                return Err(error("unsupported background pair type"));
            }
            let key = required(doc, kv, "key")?
                .as_str()
                .ok_or_else(|| error("invalid background key"))?;
            if !keys.insert(key.to_owned()) {
                return Err(error("duplicate background key"));
            }
            match required(doc, kv, "value")? {
                Value::Primitive(Primitive::Double(v)) => {
                    if v.is_nan() {
                        nan_keys.insert(key.to_owned());
                    }
                    if v.is_infinite() {
                        return Err(error("infinite background value"));
                    }
                }
                _ => return Err(error("invalid background value")),
            }
        }
        return Ok(!keys.is_empty()
            && parameters
                .iter()
                .all(|p| keys.contains(p) && !nan_keys.contains(p)));
    }
    Ok(false)
}
pub(crate) fn matrix(doc: &Document, value: &Value) -> Result<NcfMatrix, String> {
    let c = typed(doc, value, "NovoCyte.ExpClass.CompMatrix")?;
    let parameters = names(doc, required(doc, c, "_paras")?)?;
    let n = parameters.len();
    let a = required(doc, c, "_value")?
        .as_array()
        .ok_or_else(|| error("expected rectangular Double matrix"))?;
    if a.dimensions != [n, n]
        || a.lower_bounds.iter().any(|b| *b != 0)
        || a.element_type != BinaryType::Primitive(PrimitiveType::Double)
        || a.values.len() != n * n
    {
        return Err(error(
            "matrix must be square Double[,] matching parameters with zero lower bounds",
        ));
    }
    let flat = a
        .values
        .iter()
        .map(|v| match doc.resolve(v)? {
            Value::Primitive(Primitive::Double(x)) if x.is_finite() => Ok(*x),
            _ => Err(error("non-finite or non-Double matrix coefficient")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let disabled_parameters = optional_names(doc, c, "_disableParas")?;
    let hidden_parameters = optional_names(doc, c, "_notVisibleParas")?;
    let mut unsupported_fields = vec![];
    let mut metadata_fields = vec![];
    for name in [
        "_backgrounds",
        "_unstainControlTypes",
        "_activeUnstainName",
        "_laserPowers",
        "_laserPowerPercentages",
        "_channelParaGains",
        "_channelParaQcGainCoefs",
        "_dyeParaFlagUseQcGainCoefs",
        "_refSpectrums",
    ] {
        if let Some(v) = field(doc, c, name)? {
            if has_content(doc, v)? {
                if name == "_backgrounds" && has_active_background(doc, c, &parameters)? {
                    unsupported_fields.push(name.into());
                } else {
                    metadata_fields.push(name.into());
                }
            }
        }
    }
    // Gain mode is provenance for validation/adaptation, not an event multiplier.
    if bool_field(doc, c, "_isLinearGain")? {
        metadata_fields.push("_isLinearGain".into());
    }
    Ok(NcfMatrix {
        parameters,
        negative_inverse: if n == 0 {
            vec![]
        } else {
            flat.chunks(n).map(<[f64]>::to_vec).collect()
        },
        disabled_parameters,
        hidden_parameters,
        unsupported_fields,
        metadata_fields,
    })
}
fn optional_matrix(doc: &Document, c: &Class, name: &str) -> Result<Option<NcfMatrix>, String> {
    field(doc, c, name)?
        .filter(|v| !matches!(v, Value::Null))
        .map(|v| matrix(doc, v))
        .transpose()
}
fn compensation(
    doc: &Document,
    value: &Value,
    legacy_compensation_id: i32,
) -> Result<NcfCompensation, String> {
    let c = typed(doc, value, "NovoCyte.ExpClass.Compensation")?;
    let ordinary = optional_matrix(doc, c, "_compMatrix")?;
    let residual = optional_matrix(doc, c, "_compMatrixForUnmixed")?;
    let mut diagnostics = vec![];
    if ordinary.is_none() {
        diagnostics.push("Saved ordinary matrix absent; no matrix inferred".into());
    }
    if residual.is_none() {
        diagnostics.push("Saved residual matrix absent; vendor deserialization callback defaults it to an empty matrix".into());
    }
    Ok(NcfCompensation {
        embedded_present: true,
        legacy_compensation_id,
        resolved_legacy_id: None,
        id: int_field(doc, c, "_id", None)?,
        unmix_type: int_field(
            doc,
            c,
            "_unmixType",
            Some("NovoCyte.ExpClass.Compensation+UnmixTypee"),
        )?,
        ordinary,
        residual,
        saved_states: crate::ncf_saved_state::inspect(doc, c),
        diagnostics,
        flags: NcfCompensationFlags {
            enable_link: bool_field(doc, c, "_enableLink")?,
            expired: bool_field(doc, c, "_expired")?,
            link_expired: bool_field(doc, c, "_linkExpired")?,
            need_manual_update: bool_field(doc, c, "_needManualUpdate")?,
            need_manual_validate: bool_field(doc, c, "_needManualValidate")?,
            need_manual_unmix: bool_field(doc, c, "_needManualUnmix")?,
            unmix_expired: bool_field(doc, c, "_unmixExpired")?,
            sync_expired_from_specimen_to_control_sample: bool_field(
                doc,
                c,
                "_syncExpiredFromSpecimenToControlSample",
            )?,
            need_manual_sync_from_specimen_to_control_sample: bool_field(
                doc,
                c,
                "_needManualSyncFromSpecimenToControlSample",
            )?,
            need_manual_sync_from_sample_to_control_specimen: bool_field(
                doc,
                c,
                "_needManualSyncFromSampleToControlSpecimen",
            )?,
        },
    })
}
/// Project an inert saved Compensation embedded in a larger NRBF graph.
pub(crate) fn inspect_value(doc: &Document, value: &Value) -> Result<NcfCompensation, String> {
    compensation(doc, value, 0)
}
fn project_graph(doc: &Document) -> Result<NcfCompensation, String> {
    let graph = typed(doc, doc.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let id = int_field(doc, graph, "_compensationID", None)?;
    match field(doc,graph,"_compensation")? {
        None|Some(Value::Null)=>Ok(NcfCompensation {embedded_present:false,legacy_compensation_id:id,
            resolved_legacy_id:None,id:0,unmix_type:0,ordinary:None,residual:None,flags:Default::default(),saved_states:Default::default(),
            diagnostics:vec!["Embedded compensation absent; vendor defaults a new empty Compensation during graph initialization".into()]}),
        Some(value)=>compensation(doc,value,id),
    }
}
pub fn inspect_graph(bytes: &[u8]) -> Result<NcfCompensation, String> {
    project_graph(&nrbf::parse(bytes)?)
}

/// Decode legacy ExpDoc.FldValue where FldOrder=0. The derived Collection's
/// inherited private `items` field uses FormatterServices' exact prefix.
pub fn inspect_exp_graph(bytes: &[u8]) -> Result<Vec<NcfCompensation>, String> {
    project_exp_graph(&nrbf::parse(bytes)?)
}
fn project_exp_graph(doc: &Document) -> Result<Vec<NcfCompensation>, String> {
    let root = typed(doc, doc.root()?, "NovoCyte.ExpClass.ExpGraph")?;
    let Some(v) = field(doc, root, "_compensations")?.filter(|v| !matches!(v, Value::Null)) else {
        return Ok(vec![]);
    };
    let collection = typed(doc, v, "NovoCyte.ExpClass.Compensations")?;
    if collection.member("items").is_some() {
        return Err(error("ambiguous/unqualified Collection items"));
    }
    let values = list(
        doc,
        required(doc, collection, "Collection`1+items")?,
        "NovoCyte.ExpClass.Compensation",
    )?;
    let mut ids = BTreeSet::new();
    values
        .iter()
        .map(|v| {
            let result = compensation(doc, v, 0)?;
            if !ids.insert(result.id) {
                return Err(error("duplicate legacy compensation ID"));
            }
            Ok(result)
        })
        .collect()
}

/// Resolve the legacy reference exactly as ReadSampleCompensation: matching
/// IDs override only CompMatrix, not mode, residual matrix, flags or link state.
pub fn resolve_legacy(
    model: &mut NcfCompensation,
    legacy: &[NcfCompensation],
) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    if legacy.iter().any(|m| !ids.insert(m.id)) {
        return Err(error("duplicate legacy compensation ID"));
    }
    if let Some(found) = legacy.iter().find(|m| m.id == model.legacy_compensation_id) {
        model.ordinary = Some(
            found
                .ordinary
                .clone()
                .ok_or_else(|| error("matched legacy compensation has no matrix"))?,
        );
        model.resolved_legacy_id = Some(found.id);
        model.diagnostics.push(format!(
            "Ordinary matrix cloned from legacy ExpGraph compensation {}",
            found.id
        ));
    } else if model.legacy_compensation_id != 0 {
        model.diagnostics.push(format!(
            "No legacy compensation {} found; embedded matrix retained as vendor lookup does",
            model.legacy_compensation_id
        ));
    }
    Ok(())
}

fn inverse(matrix: &[Vec<f64>]) -> Result<Vec<Vec<f64>>, String> {
    let n = matrix.len();
    if n == 0 {
        return Ok(vec![]);
    }
    if n > MAX_MATRIX_PARAMETERS
        || matrix
            .iter()
            .any(|r| r.len() != n || r.iter().any(|v| !v.is_finite()))
    {
        return Err(error("matrix must be bounded, square and finite"));
    }
    let m = DMatrix::from_fn(n, n, |r, c| matrix[r][c]);
    let inv = m
        .try_inverse()
        .ok_or_else(|| error("singular saved matrix"))?;
    if inv.iter().any(|v| !v.is_finite()) {
        return Err(error("matrix inverse overflow"));
    }
    Ok((0..n)
        .map(|r| (0..n).map(|c| inv[(r, c)]).collect())
        .collect())
}
impl NcfMatrix {
    fn validate(&self) -> Result<(), String> {
        let n = self.parameters.len();
        let mut seen = BTreeSet::new();
        if n > MAX_MATRIX_PARAMETERS
            || self.negative_inverse.len() != n
            || self
                .parameters
                .iter()
                .any(|s| s.is_empty() || s.contains('\0') || !seen.insert(s))
            || self
                .negative_inverse
                .iter()
                .any(|r| r.len() != n || r.iter().any(|v| !v.is_finite()))
        {
            return Err(error("invalid projected matrix"));
        }
        Ok(())
    }
    pub fn spillover(&self) -> Result<Vec<Vec<f64>>, String> {
        self.validate()?;
        Ok(inverse(&self.negative_inverse)?
            .into_iter()
            .map(|r| r.into_iter().map(|v| -v).collect())
            .collect())
    }
    /// Linear CHANNEL or RESIDUAL operator, without dye-background processing.
    /// Ordinary mode: keep all names, replace disabled/hidden SOURCE COLUMNS
    /// of spillover by identity, then invert. Residual mode: retain the enabled
    /// principal submatrix in spillover space, then invert. Directly cropping
    /// or zeroing the stored inverse is scientifically different.
    pub fn effective_operator(&self, residual: bool) -> Result<NcfOperator, String> {
        self.validate()?;
        // A saved compensation must represent an inverse spillover matrix.
        // Keep its coefficients verbatim below, but do not execute malformed
        // singular records as though they were valid scientific models.
        let mut spill = self.spillover()?;
        let disabled: BTreeSet<_> = self
            .disabled_parameters
            .iter()
            .chain(&self.hidden_parameters)
            .collect();
        let affected = self.parameters.iter().any(|p| disabled.contains(p));
        let (parameters, mut coefficients) = if !affected {
            (
                self.parameters.clone(),
                self.negative_inverse
                    .iter()
                    .map(|r| r.iter().map(|v| -v).collect())
                    .collect::<Vec<Vec<f64>>>(),
            )
        } else {
            if residual {
                let keep: Vec<_> = self
                    .parameters
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| !disabled.contains(p))
                    .map(|(i, _)| i)
                    .collect();
                let sub: Vec<Vec<_>> = keep
                    .iter()
                    .map(|&r| keep.iter().map(|&c| spill[r][c]).collect())
                    .collect();
                (
                    keep.iter().map(|&i| self.parameters[i].clone()).collect(),
                    inverse(&sub)?,
                )
            } else {
                for (c, name) in self.parameters.iter().enumerate() {
                    if disabled.contains(name) {
                        for (r, row) in spill.iter_mut().enumerate() {
                            row[c] = if r == c { 1.0 } else { 0.0 };
                        }
                    }
                }
                (self.parameters.clone(), inverse(&spill)?)
            }
        };
        // GetCompensation emits only abs(coefficient)>1e-10, in Paras order.
        for row in &mut coefficients {
            for v in row {
                if v.abs() <= 1e-10 {
                    *v = 0.0;
                }
            }
        }
        Ok(NcfOperator {
            parameters,
            coefficients,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nrbf::{Array, ClassMetadata};
    use std::{collections::BTreeMap, sync::Arc};
    fn object(name: &str, fields: Vec<(&str, Value)>) -> Value {
        Value::Class(Class {
            metadata: Arc::new(ClassMetadata {
                name: name.into(),
                library_id: Some(1),
                member_names: fields.iter().map(|(n, _)| (*n).into()).collect(),
                member_types: fields.iter().map(|_| BinaryType::Object).collect(),
            }),
            values: fields.into_iter().map(|(_, v)| v).collect(),
        })
    }
    fn integer(n: i32) -> Value {
        Value::Primitive(Primitive::Int32(n))
    }
    fn string(s: &str) -> Value {
        Value::String(s.into())
    }
    fn array(values: Vec<Value>) -> Value {
        Value::Array(Array {
            dimensions: vec![values.len()],
            lower_bounds: vec![0],
            element_type: BinaryType::Object,
            values,
        })
    }
    fn strings(names: &[&str]) -> Value {
        let mut values: Vec<_> = names.iter().map(|s| string(s)).collect();
        values.push(integer(123)); // Nonactive List capacity is deliberately invalid.
        object(
            "System.Collections.Generic.List`1[[System.String, mscorlib]]",
            vec![
                ("_size", integer(names.len() as i32)),
                ("_items", array(values)),
            ],
        )
    }
    fn saved_matrix(names: &[&str], coefficients: &[&[f64]]) -> Value {
        object(
            "NovoCyte.ExpClass.CompMatrix",
            vec![
                ("_paras", strings(names)),
                (
                    "_value",
                    Value::Array(Array {
                        dimensions: vec![names.len(), names.len()],
                        lower_bounds: vec![0, 0],
                        element_type: BinaryType::Primitive(PrimitiveType::Double),
                        values: coefficients
                            .iter()
                            .flat_map(|r| r.iter())
                            .map(|x| Value::Primitive(Primitive::Double(*x)))
                            .collect(),
                    }),
                ),
            ],
        )
    }
    fn document(value: Value) -> Document {
        Document {
            root_id: 1,
            objects: BTreeMap::from([(1, value)]),
            libraries: BTreeMap::new(),
        }
    }
    fn graph(fields: Vec<(&str, Value)>) -> Document {
        document(object("NovoCyte.ExpClass.SampleGraph", fields))
    }
    fn model() -> NcfMatrix {
        // S=[[1,.2],[.1,1]], C=-inverse(S).
        NcfMatrix {
            parameters: vec!["A-H".into(), "B-H".into()],
            negative_inverse: vec![vec![-1.0 / 0.98, 0.2 / 0.98], vec![0.1 / 0.98, -1.0 / 0.98]],
            disabled_parameters: vec![],
            hidden_parameters: vec![],
            unsupported_fields: vec![],
            metadata_fields: vec![],
        }
    }
    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-12, "{a} != {b}");
    }
    #[test]
    fn ordinary_orientation_and_nonunit_diagonal_preserved() {
        let m = model();
        let s = m.spillover().unwrap();
        close(s[0][1], 0.2);
        close(s[1][0], 0.1);
        let op = m.effective_operator(false).unwrap();
        let y = [120.0, 110.0];
        for row in op.coefficients {
            close(row[0] * y[0] + row[1] * y[1], 100.0);
        }
        assert_ne!(op.parameters.len(), 0);
    }
    #[test]
    fn ordinary_disable_identity_replaces_spillover_source_column_only() {
        let mut m = model();
        m.disabled_parameters.push("B-H".into());
        let op = m.effective_operator(false).unwrap();
        close(op.coefficients[0][0], 1.0);
        close(op.coefficients[0][1], 0.0);
        close(op.coefficients[1][0], -0.1);
        close(op.coefficients[1][1], 1.0);
        assert_eq!(op.parameters, m.parameters);
    }
    #[test]
    fn residual_hidden_excludes_both_axes_in_spillover() {
        let mut m = model();
        m.hidden_parameters.push("B-H".into());
        let op = m.effective_operator(true).unwrap();
        assert_eq!(op.parameters, ["A-H"]);
        close(op.coefficients[0][0], 1.0);
        m.disabled_parameters.push("A-H".into());
        assert!(m.effective_operator(true).unwrap().coefficients.is_empty());
    }
    #[test]
    fn projected_list_uses_active_size_and_empty_matrix_is_distinct_from_missing() {
        let value = saved_matrix(&["A-H", "B-H"], &[&[-1.0, 0.2], &[0.1, -1.0]]);
        let doc = document(value);
        let m = matrix(&doc, doc.root().unwrap()).unwrap();
        assert_eq!(m.parameters, ["A-H", "B-H"]);
        let empty = document(saved_matrix(&[], &[]));
        assert!(matrix(&empty, empty.root().unwrap())
            .unwrap()
            .parameters
            .is_empty());
        let missing = project_graph(&graph(vec![])).unwrap();
        assert!(!missing.embedded_present);
        assert!(missing.ordinary.is_none());
        let null = project_graph(&graph(vec![("_compensation", Value::Null)])).unwrap();
        assert_eq!(missing, null);
        let embedded = project_graph(&graph(vec![(
            "_compensation",
            object("NovoCyte.ExpClass.Compensation", vec![]),
        )]))
        .unwrap();
        assert!(embedded.embedded_present);
        assert!(embedded.ordinary.is_none());
    }
    #[test]
    fn malformed_matrix_shapes_names_and_nonfinite_fail() {
        for value in [
            saved_matrix(&["A", "A"], &[&[-1.0, 0.0], &[0.0, -1.0]]),
            saved_matrix(&["A"], &[&[f64::NAN]]),
            saved_matrix(&["A"], &[&[f64::INFINITY]]),
            saved_matrix(&["A", "B"], &[&[-1.0]]),
        ] {
            let doc = document(value);
            assert!(matrix(&doc, doc.root().unwrap()).is_err());
        }
        let mut v = saved_matrix(&["A"], &[&[-1.0]]);
        if let Value::Class(c) = &mut v {
            if let Value::Array(a) = &mut c.values[1] {
                a.lower_bounds = vec![1, 0];
            }
        }
        let doc = document(v);
        assert!(matrix(&doc, doc.root().unwrap()).is_err());
    }
    #[test]
    fn bool_enum_type_and_duplicate_members_are_checked() {
        for fields in [
            vec![("_enableLink", integer(1))],
            vec![("_unmixType", string("2"))],
            vec![("_compMatrix", Value::Null), ("_compMatrix", Value::Null)],
        ] {
            assert!(project_graph(&graph(vec![(
                "_compensation",
                object("NovoCyte.ExpClass.Compensation", fields)
            )]))
            .is_err());
        }
        let doc = graph(vec![(
            "_compensation",
            object(
                "NovoCyte.ExpClass.Compensation",
                vec![(
                    "_unmixType",
                    object(
                        "NovoCyte.ExpClass.Compensation+UnmixTypee",
                        vec![("value__", integer(3))],
                    ),
                )],
            ),
        )]);
        assert_eq!(project_graph(&doc).unwrap().unmix_type, 3);
    }
    #[test]
    fn legacy_resolution_changes_only_ordinary_matrix_and_rejects_duplicates() {
        let mut target = project_graph(&graph(vec![
            ("_compensationID", integer(7)),
            (
                "_compensation",
                object(
                    "NovoCyte.ExpClass.Compensation",
                    vec![
                        ("_unmixType", integer(2)),
                        ("_enableLink", Value::Primitive(Primitive::Boolean(true))),
                    ],
                ),
            ),
        ]))
        .unwrap();
        let mut source = target.clone();
        source.id = 7;
        source.ordinary = Some(model());
        source.unmix_type = 0;
        resolve_legacy(&mut target, std::slice::from_ref(&source)).unwrap();
        assert_eq!(target.unmix_type, 2);
        assert!(target.flags.enable_link);
        assert_eq!(target.resolved_legacy_id, Some(7));
        assert_eq!(target.ordinary, source.ordinary);
        assert!(target.residual.is_none());
        assert!(resolve_legacy(&mut target, &[source.clone(), source]).is_err());
    }
    #[test]
    fn legacy_collection_shape_and_capacity() {
        let comp = object(
            "NovoCyte.ExpClass.Compensation",
            vec![
                ("_id", integer(8)),
                ("_compMatrix", saved_matrix(&["A"], &[&[-1.0]])),
            ],
        );
        let items = object(
            "System.Collections.Generic.List`1[[NovoCyte.ExpClass.Compensation, NovoExpress]]",
            vec![
                ("_size", integer(1)),
                ("_items", array(vec![comp, Value::Null])),
            ],
        );
        let collection = object(
            "NovoCyte.ExpClass.Compensations",
            vec![("Collection`1+items", items)],
        );
        let doc = document(object(
            "NovoCyte.ExpClass.ExpGraph",
            vec![("_compensations", collection)],
        ));
        assert_eq!(project_exp_graph(&doc).unwrap()[0].id, 8);
    }
    #[test]
    fn passive_metadata_does_not_block_but_active_background_is_explicit() {
        let mut v = saved_matrix(&["A"], &[&[-1.0]]);
        if let Value::Class(c) = &mut v {
            let meta = Arc::make_mut(&mut c.metadata);
            meta.member_names
                .extend(["_channelParaGains".into(), "_backgrounds".into()]);
            c.values.extend([object("System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[System.Double, mscorlib]]",vec![("KeyValuePairs",array(vec![integer(1)]))]),Value::Null]);
        }
        let doc = document(v);
        let mut m = matrix(&doc, doc.root().unwrap()).unwrap();
        assert_eq!(m.metadata_fields, ["_channelParaGains"]);
        assert!(m.effective_operator(false).is_ok());
        m.unsupported_fields.push("_backgrounds".into());
        assert!(m.effective_operator(false).is_ok());
    }
    #[test]
    fn only_selected_complete_background_is_active_and_channel_operator_stays_available() {
        fn with_background(active: &str, entries: &[(&str, f64)]) -> Value {
            let pairs = entries.iter().map(|(key,value)|object(
                "System.Collections.Generic.KeyValuePair`2[[System.String, mscorlib],[System.Double, mscorlib]]",
                vec![("key",string(key)),("value",Value::Primitive(Primitive::Double(*value)))]
            )).collect();
            let values = object("System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[System.Double, mscorlib]]",
                vec![("KeyValuePairs",array(pairs))]);
            let background = object(
                "NovoCyte.ExpClass.BackgroundForCompMatrix",
                vec![
                    ("_bgName", string("Bg-Cells")),
                    ("_unstainName", string("Cells")),
                    ("_bgValues", values),
                ],
            );
            let backgrounds=object("System.Collections.Generic.List`1[[NovoCyte.ExpClass.BackgroundForCompMatrix, NovoExpress]]",
                vec![("_size",integer(1)),("_items",array(vec![background]))]);
            let mut v = saved_matrix(&["A"], &[&[-1.0]]);
            if let Value::Class(c) = &mut v {
                Arc::make_mut(&mut c.metadata).member_names.extend([
                    "_activeUnstainName".into(),
                    "_backgrounds".into(),
                    "_unstainControlTypes".into(),
                ]);
                c.values.extend([string(active),backgrounds,
                    object("System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[NovoCyte.ExpClass.CompMatrix+ControlType_e, NovoExpress]]",
                        vec![("KeyValuePairs",array(vec![integer(1)]))])]);
            }
            v
        }
        for (active, entries, blocked) in [
            ("Cells", vec![("A", 3.0)], true),
            ("Cells", vec![("A", 3.0), ("Unused", f64::NAN)], true),
            ("Other", vec![("A", 3.0)], false),
            ("Cells", vec![("B", 3.0)], false),
            ("Cells", vec![("A", f64::NAN)], false),
            ("Cells", vec![], false),
        ] {
            let doc = document(with_background(active, &entries));
            let m = matrix(&doc, doc.root().unwrap()).unwrap();
            assert_eq!(!m.unsupported_fields.is_empty(), blocked);
            assert!(m.effective_operator(false).is_ok());
        }
    }
    #[test]
    fn tiny_coefficients_pruned_but_no_unrequested_normalization() {
        let mut m = model();
        m.negative_inverse = vec![vec![-2.0, 1e-10], vec![1.0001e-10, -0.5]];
        let op = m.effective_operator(false).unwrap();
        assert_eq!(op.coefficients[0], [2.0, 0.0]);
        assert!(op.coefficients[1][0] != 0.0);
    }
    #[test]
    fn singular_inverse_failure_never_becomes_identity() {
        let mut m = model();
        m.negative_inverse = vec![vec![-1.0, -1.0], vec![-1.0, -1.0]];
        assert!(m.spillover().is_err());
        assert!(m.effective_operator(false).is_err());
        m.disabled_parameters.push("A-H".into());
        assert!(m.effective_operator(false).is_err());
    }
}
