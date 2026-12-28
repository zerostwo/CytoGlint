//! Fresh carriers for spectral ownership, ordinary no-op proofs and QC selection.
use crate::Result;
use flow_core::{
    ncf_acquisition_effective::{self, AcquisitionQcMaps},
    ncf_groups,
    ncf_saved_state::SavedField,
    ncf_spectral_owner::{self, DyeChannelBinding, DyeParameterBinding},
    nrbf::{self, BinaryType, Class, Document, Primitive, Value},
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
fn class<'a>(d: &'a Document, v: &'a Value, name: &str) -> Result<&'a Class> {
    let c = d.resolve(v)?.as_class().ok_or("Expected archived class")?;
    if c.metadata.name != name
        || c.metadata.member_names.len() != c.values.len()
        || c.metadata
            .member_names
            .iter()
            .collect::<BTreeSet<_>>()
            .len()
            != c.metadata.member_names.len()
    {
        return Err(format!("Invalid archived {name}").into());
    }
    Ok(c)
}
fn field<'a>(d: &'a Document, c: &'a Class, n: &str) -> Result<Option<&'a Value>> {
    c.member(n)
        .map(|v| d.resolve(v).map_err(Into::into))
        .transpose()
}
fn req<'a>(d: &'a Document, c: &'a Class, n: &str) -> Result<&'a Value> {
    field(d, c, n)?.ok_or_else(|| format!("Missing archived field {n}").into())
}
fn opt<'a>(d: &'a Document, c: &'a Class, n: &str) -> Result<Option<&'a Value>> {
    Ok(field(d, c, n)?.filter(|v| !matches!(v, Value::Null)))
}
fn int(d: &Document, v: &Value, en: Option<&str>) -> Result<i32> {
    let mut v = d.resolve(v)?;
    if let Some(en) = en {
        if v.as_class().is_some() {
            v = req(d, class(d, v, en)?, "value__")?
        }
    }
    match v {
        Value::Primitive(Primitive::Int32(v)) => Ok(*v),
        _ => Err("Expected archived Int32".into()),
    }
}
fn id(d: &Document, c: &Class, n: &str, en: Option<&str>) -> Result<i32> {
    field(d, c, n)?
        .map(|v| int(d, v, en))
        .transpose()
        .map(|v| v.unwrap_or(0))
}
fn list<'a>(
    d: &'a Document,
    v: &'a Value,
    element: &str,
    inherited: Option<&str>,
) -> Result<&'a [Value]> {
    let c = d.resolve(v)?.as_class().ok_or("Expected archived list")?;
    let (items, size) = if let Some(name) = inherited {
        class(d, v, name)?;
        if c.member("_items").is_some() || c.member("_size").is_some() {
            return Err("Ambiguous inherited list".into());
        }
        ("List`1+_items", "List`1+_size")
    } else {
        if !c
            .metadata
            .name
            .starts_with(&format!("System.Collections.Generic.List`1[[{element},"))
            || !c.metadata.name.ends_with("]]")
        {
            return Err("Wrong list identity".into());
        }
        ("_items", "_size")
    };
    if c.metadata
        .member_names
        .iter()
        .collect::<BTreeSet<_>>()
        .len()
        != c.metadata.member_names.len()
    {
        return Err("Duplicate list members".into());
    }
    let n = int(d, req(d, c, size)?, None)?;
    let a = req(d, c, items)?.as_array().ok_or("Expected list array")?;
    if n < 0
        || n as usize > a.values.len()
        || a.values.len() > 10000
        || a.dimensions != [a.values.len()]
        || a.lower_bounds.iter().any(|b| *b != 0)
        || !match &a.element_type {
            BinaryType::Object => true,
            BinaryType::Class { name, .. } => name == element,
            _ => false,
        }
    {
        return Err("Invalid archived list array".into());
    }
    Ok(&a.values[..n as usize])
}
fn recovered_id(name: &str) -> Result<i32> {
    let mut units = 0;
    let mut prefix = "";
    for (offset, c) in name.char_indices().rev() {
        units += c.len_utf16();
        if units == 2 {
            prefix = &name[..offset];
            break;
        }
        if units > 2 {
            return Err("Legacy ID recovery splits UTF16 surrogate".into());
        }
    }
    if let Some(rest) = prefix.strip_prefix("FL") {
        let n = rest.trim().parse::<i32>().unwrap_or(0);
        return Ok(if n > 13 { 0 } else { n });
    }
    Ok((-3..=33)
        .chain(108..=114)
        .chain(205..=208)
        .chain(309..=318)
        .chain(407..=411)
        .chain(509..=519)
        .find(|id| flow_core::ncf_acquisition_selection::channel_name(*id) == prefix)
        .unwrap_or(0))
}
fn parameters(d: &Document, g: &Class, n: &str) -> Result<Vec<DyeParameterBinding>> {
    let values = list(
        d,
        req(d, g, n)?,
        "NovoCyte.ExpClass.Parameter",
        Some("NovoCyte.ExpClass.Parameters"),
    )?;
    let mut out = vec![];
    let mut seen = BTreeSet::new();
    for v in values {
        let p = class(d, v, "NovoCyte.ExpClass.Parameter")?;
        let raw = req(d, p, "_name")?
            .as_str()
            .ok_or("Invalid parameter name")?;
        let name = if raw.starts_with("Comp-") && !raw.starts_with("Comp-Unmix-") {
            &raw[5..]
        } else {
            raw
        };
        if name.is_empty() || !seen.insert(name.to_owned()) {
            return Err("Empty/duplicate effective parameter identity".into());
        }
        let i = id(d, p, "_flChannelID", Some("NovoCyte.ExpClass.FLChannelID"))?;
        out.push(DyeParameterBinding {
            name: name.into(),
            fl_channel_id: if i == 0 { recovered_id(name)? } else { i },
        });
    }
    Ok(out)
}
pub(crate) fn owned_parameters(graph: &[u8], dyes: &[String]) -> Result<Vec<String>> {
    let d = nrbf::parse(graph)?;
    let g = class(&d, d.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let config = class(
        &d,
        req(&d, g, "_dyeFlChannelConfig")?,
        "NovoCyte.ExpClass.FLChannelConfig",
    )?;
    let rows = list(
        &d,
        req(&d, config, "_list")?,
        "NovoCyte.ExpClass.FLChannel",
        None,
    )?;
    let mut channels = vec![];
    for row in rows {
        let c = class(&d, row, "NovoCyte.ExpClass.FLChannel")?;
        let dye = match field(&d, c, "_dye")? {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.clone()),
            _ => return Err("Invalid dye channel name".into()),
        };
        channels.push(DyeChannelBinding {
            id: id(&d, c, "_id", Some("NovoCyte.ExpClass.FLChannelID"))?,
            dye,
        });
    }
    Ok(ncf_spectral_owner::owned_residual_parameters(
        &channels,
        &parameters(&d, g, "_dyeParameters")?,
        dyes,
    )?)
}
/// Preserve saved parameter flags independently of numerical dye disabling.
/// Missing serialized booleans use native deserialization defaults; malformed
/// values and ambiguous effective identities are never silently repaired.
pub(crate) struct ParameterState {
    pub visibility: flow_core::native_parameter_visibility::NativeParameterVisibilityMap,
    pub order: Vec<String>,
}

pub(crate) fn parameter_state(
    graph: &[u8],
    model: &flow_core::ncf_spectral::NcfSpectral,
) -> Result<ParameterState> {
    use flow_core::native_parameter_visibility::NativeParameterVisibility;
    let d = nrbf::parse(graph)?;
    let g = class(&d, d.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let values = list(
        &d,
        req(&d, g, "_dyeParameters")?,
        "NovoCyte.ExpClass.Parameter",
        Some("NovoCyte.ExpClass.Parameters"),
    )?;
    let boolean = |p: &Class, key: &str, default| -> Result<bool> {
        match field(&d, p, key)? {
            None => Ok(default),
            Some(Value::Primitive(Primitive::Boolean(v))) => Ok(*v),
            _ => Err(format!("Invalid archived parameter {key}").into()),
        }
    };
    let mut result = BTreeMap::new();
    let mut order = Vec::new();
    for value in values {
        let p = class(&d, value, "NovoCyte.ExpClass.Parameter")?;
        let raw = req(&d, p, "_name")?
            .as_str()
            .ok_or("Invalid parameter name")?;
        let name = if raw.starts_with("Comp-") && !raw.starts_with("Comp-Unmix-") {
            &raw[5..]
        } else {
            raw
        };
        if name.is_empty() || name.contains('\0') || name.len() > 1024 || result.contains_key(name)
        {
            return Err("Empty/duplicate effective parameter identity".into());
        }
        result.insert(
            name.to_owned(),
            NativeParameterVisibility {
                available: boolean(p, "_available", true)?,
                skip: boolean(p, "_skip", false)?,
            },
        );
        order.push(name.to_owned());
    }
    for row in [&model.height, &model.area]
        .into_iter()
        .flatten()
        .flat_map(|p| &p.spectra)
        .filter(|s| s.auto_fluorescence == Some(true))
    {
        let name = row
            .parameter
            .as_deref()
            .ok_or("AF reference parameter is absent")?;
        if !result.contains_key(name) {
            return Err("AF visibility requires one actual saved parameter".into());
        }
    }
    Ok(ParameterState {
        visibility: result,
        order,
    })
}
fn raw_owner(d: &Document, owner_id: i32) -> Result<&Class> {
    let e = class(d, d.root()?, "NovoCyte.ExpClass.ExpGraph")?;
    let mut stack = vec![req(d, e, "_rootSampleGroup")?];
    let mut seen = BTreeSet::new();
    let mut found = None;
    while let Some(v) = stack.pop() {
        let v = d.resolve(v)?;
        if seen.len() > 10000 || !seen.insert(v as *const Value as usize) {
            return Err("Invalid group traversal".into());
        }
        let c = v.as_class().ok_or("Expected group")?;
        let specimen = c.metadata.name == "NovoCyte.ExpClass.Specimen";
        let c = class(
            d,
            v,
            if specimen {
                "NovoCyte.ExpClass.Specimen"
            } else {
                "NovoCyte.ExpClass.SampleGroup"
            },
        )?;
        let prefix = if specimen { "SampleGroup+" } else { "" };
        if specimen
            && id(d, c, &format!("{prefix}_id"), None)? == owner_id
            && found.replace(c).is_some()
        {
            return Err("Duplicate owner ID".into());
        }
        let children = class(
            d,
            req(d, c, &format!("{prefix}_children"))?,
            "NovoCyte.ExpClass.SampleGroups",
        )?;
        if children.member("items").is_some() {
            return Err("Ambiguous group wrapper".into());
        }
        stack.extend(list(
            d,
            req(d, children, "Collection`1+items")?,
            "NovoCyte.ExpClass.SampleGroup",
            None,
        )?);
    }
    found.ok_or_else(|| "Owner absent from source tree".into())
}
#[derive(Debug, Clone, Serialize)]
pub(crate) struct OrdinaryNoopProof {
    pub ordinary: bool,
    pub automatic: bool,
    pub ordinary_changed: bool,
    pub automatic_changed: bool,
    pub diagnostics: Vec<String>,
}
fn proof(d: &Document, v: Option<&Value>) -> Result<bool> {
    v.map(|v| ncf_spectral_owner::proves_empty_ordinary_null_lasers(d, v).map_err(Into::into))
        .transpose()
        .map(|v| v.unwrap_or(false))
}
fn stage_proof(
    local: (&Document, Option<&Value>),
    owner: (&Document, Option<&Value>),
    acquisition_lasers: Option<&flow_core::ncf_spectral_transition::SavedLaserTarget>,
    common_lasers: &flow_core::ncf_spectral_transition::SavedLaserTarget,
) -> Result<(bool, bool)> {
    if local.1.is_none() {
        return Ok((true, false));
    }
    let lasers = acquisition_lasers
        .ok_or("Missing effective acquisition lasers for ordinary side-effect proof")?;
    if !proof(local.0, local.1)? || !proof(owner.0, owner.1)? {
        return Ok((false, false));
    }
    // ExpDoc validates local ordinary lasers before owner synchronization.
    if lasers.laser_powers.is_none() && lasers.laser_power_percentages.is_none() {
        return Ok((true, false));
    }
    // A null -> nonnull common laser assignment guarantees the native endreturn
    // detects change, unless the later owner gain setup replaces an empty matrix.
    let common_nonnull =
        common_lasers.laser_powers.is_some() || common_lasers.laser_power_percentages.is_some();
    let owner_nonempty_domain = owner
        .1
        .and_then(|v| owner.0.resolve(v).ok())
        .and_then(Value::as_class)
        .and_then(|c| c.member("_value"))
        .and_then(|v| owner.0.resolve(v).ok())
        .and_then(Value::as_array)
        .is_some_and(|a| a.dimensions.first().is_some_and(|n| *n > 0));
    Ok((false, common_nonnull && owner_nonempty_domain))
}
/// Resolve fresh legacy override, then auto and non-all-dyes local fallback.
/// Null local matrices cause native Sync* to return immediately.
pub(crate) fn ordinary_noop(
    exp_graph: &[u8],
    owner_id: i32,
    graph: &[u8],
    all_dyes: bool,
    common_lasers: &flow_core::ncf_spectral_transition::SavedLaserTarget,
) -> Result<OrdinaryNoopProof> {
    ncf_groups::inspect_exp_graph(exp_graph)?.ok_or("No source group hierarchy")?;
    let e = nrbf::parse(exp_graph)?;
    let s = nrbf::parse(graph)?;
    let owner = raw_owner(&e, owner_id)?;
    let owner = class(
        &e,
        req(&e, owner, "_compensation")?,
        "NovoCyte.ExpClass.Compensation",
    )?;
    let sg = class(&s, s.root()?, "NovoCyte.ExpClass.SampleGraph")?;
    let sc = class(
        &s,
        req(&s, sg, "_compensation")?,
        "NovoCyte.ExpClass.Compensation",
    )?;
    let mut applied = (&s, opt(&s, sc, "_compMatrix")?);
    let legacy_id = id(&s, sg, "_compensationID", None)?;
    let root = class(&e, e.root()?, "NovoCyte.ExpClass.ExpGraph")?;
    if let Some(collection) = opt(&e, root, "_compensations")? {
        let collection = class(&e, collection, "NovoCyte.ExpClass.Compensations")?;
        if collection.member("items").is_some() {
            return Err("Ambiguous legacy wrapper".into());
        }
        let mut ids = BTreeSet::new();
        for row in list(
            &e,
            req(&e, collection, "Collection`1+items")?,
            "NovoCyte.ExpClass.Compensation",
            None,
        )? {
            let c = class(&e, row, "NovoCyte.ExpClass.Compensation")?;
            let i = id(&e, c, "_id", None)?;
            if !ids.insert(i) {
                return Err("Duplicate legacy ID".into());
            }
            if i == legacy_id {
                applied = (
                    &e,
                    Some(opt(&e, c, "_compMatrix")?.ok_or("Matched legacy matrix is null")?),
                );
            }
        }
    }
    let automatic = opt(&s, sc, "_autoCalCompMatrix")?.map_or(applied, |v| (&s, Some(v)));
    let local = opt(&s, sc, "_controlCompMatrix")?
        .map_or(if all_dyes { (&s, None) } else { applied }, |v| {
            (&s, Some(v))
        });
    let local_auto = opt(&s, sc, "_controlAutoCalCompMatrix")?
        .map_or(if all_dyes { (&s, None) } else { automatic }, |v| {
            (&s, Some(v))
        });
    let owner_applied = opt(&e, owner, "_compMatrix")?;
    let owner_auto = opt(&e, owner, "_autoCalCompMatrix")?.or(owner_applied);
    let acquired = if local.1.is_some() || local_auto.1.is_some() {
        Some(ncf_acquisition_effective::resolve_graph(graph)?)
    } else {
        None
    };
    let target = acquired
        .as_ref()
        .map(|a| decoded(&a.lasers, "effective ordinary acquisition lasers").map(|l| &l.target))
        .transpose()?;
    let (ordinary, ordinary_changed) =
        stage_proof(local, (&e, owner_applied), target, common_lasers)?;
    let (automatic, automatic_changed) =
        stage_proof(local_auto, (&e, owner_auto), target, common_lasers)?;
    Ok(OrdinaryNoopProof {ordinary,automatic,ordinary_changed,automatic_changed,diagnostics:vec!["Source laser validation precedes owner sync; proven identity/null raw matrices allow early-noop or nonnull-common laser metadata change; all other outcomes remain unknown".into()]})
}
fn decoded<'a, T>(v: &'a SavedField<T>, name: &str) -> Result<&'a T> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => Err(format!("Invalid {name}: {error}").into()),
        _ => Err(format!("Unknown {name}").into()),
    }
}
/// Bound acquired controls in CompSetup order; library fallback is separate.
/// A present but incomplete first QC object never causes later-sample fallback.
pub(crate) fn select_common_qc(graphs: &[&[u8]]) -> Result<AcquisitionQcMaps> {
    let first = graphs.first().ok_or("No acquired QC base")?;
    if graphs.len() > 10000 {
        return Err("Too many acquired QC candidates".into());
    }
    let base = ncf_acquisition_effective::resolve_graph(first)?;
    let h = decoded(&base.selection.height_parameters, "base H parameters")?;
    let a = decoded(&base.selection.area_parameters, "base A parameters")?;
    for (index, bytes) in graphs.iter().enumerate() {
        let d = nrbf::parse(bytes)?;
        let g = class(&d, d.root()?, "NovoCyte.ExpClass.SampleGraph")?;
        if opt(&d, g, "_qcGainCoefInfo")?.is_none() {
            continue;
        }
        if index != 0 {
            let all = parameters(&d, g, "_parameters")?;
            if !h.iter().chain(a).all(|n| all.iter().any(|p| p.name == *n)) {
                continue;
            }
        }
        let selected = ncf_acquisition_effective::resolve_graph(bytes)?;
        let mut qc = decoded(&selected.qc, "selected QC maps")?.clone();
        qc.diagnostics.push(format!("Native first QC-object source acquired setup index {index}; no later fallback after incomplete coverage"));
        return Ok(qc);
    }
    Ok(AcquisitionQcMaps {
        height: None,
        area: None,
        diagnostics: vec![
            "No compatible acquired QC object; library fallback remains caller responsibility"
                .into(),
        ],
    })
}

/// Select acquired QC first, then the first selected nonempty saved library
/// whose H and A maps cover every base parameter. Library order is preserved.
pub(crate) fn select_common_qc_with_libraries(
    graphs: &[&[u8]],
    libraries: &[flow_core::ncf_spectral_palette::NcfSpectralPaletteItem],
    base_h: &[String],
    base_a: &[String],
) -> Result<AcquisitionQcMaps> {
    let qc = select_common_qc(graphs)?;
    library_qc_fallback(qc, libraries, base_h, base_a)
}

fn library_qc_fallback(
    mut qc: AcquisitionQcMaps,
    libraries: &[flow_core::ncf_spectral_palette::NcfSpectralPaletteItem],
    base_h: &[String],
    base_a: &[String],
) -> Result<AcquisitionQcMaps> {
    if qc.height.is_some() && qc.area.is_some() {
        return Ok(qc);
    }
    if qc.height.is_some() || qc.area.is_some() {
        return Err("Inconsistent acquired QC coverage".into());
    }
    if libraries.len() > 10000 {
        return Err("Too many saved library QC candidates".into());
    }
    for row in libraries {
        match &row.use_as_source {
            SavedField::Decoded { value: true } => {}
            SavedField::Missing | SavedField::Decoded { value: false } => continue,
            _ => return Err("Invalid library QC source selection".into()),
        }
        let refs = decoded(&row.references, "selected library reference metadata")?;
        let nonempty = [&refs.height, &refs.area].into_iter().flatten().any(|p| {
            !p.channels.is_empty()
                && !p.channel_parameters.is_empty()
                && (p.spectra.iter().any(|s| {
                    s.dye.as_ref().is_some_and(|n| !n.is_empty())
                        && s.parameter.as_ref().is_some_and(|n| !n.is_empty())
                        && s.values.as_ref().is_some_and(|v| !v.is_empty())
                }) || p.backgrounds.iter().any(|s| {
                    s.name.as_ref().is_some_and(|n| !n.is_empty())
                        && s.parameter.as_ref().is_some_and(|n| !n.is_empty())
                        && s.unstained_owner.as_ref().is_some_and(|n| !n.is_empty())
                        && s.values.as_ref().is_some_and(|v| !v.is_empty())
                }))
        });
        if !nonempty {
            continue;
        }
        let (Some(h), Some(a)) = (&refs.height, &refs.area) else {
            return Err("Selected library QC pulse metadata is unavailable".into());
        };
        let map = |field: &SavedField<std::collections::BTreeMap<String, f64>>| -> Result<Option<std::collections::BTreeMap<String, f64>>> {
            match field {
                SavedField::Decoded { value } => Ok(Some(value.clone())),
                SavedField::Missing | SavedField::Null => Ok(None),
                SavedField::Invalid { error } => Err(format!("Invalid library QC map: {error}").into()),
            }
        };
        let Some(h) = map(&h.channel_parameter_qc_gain_coefficients)? else {
            continue;
        };
        if !base_h.iter().all(|key| h.contains_key(key)) {
            continue;
        }
        let Some(a) = map(&a.channel_parameter_qc_gain_coefficients)? else {
            continue;
        };
        if !base_a.iter().all(|key| a.contains_key(key)) {
            continue;
        }
        qc.height = Some(base_h.iter().map(|key| (key.clone(), h[key])).collect());
        qc.area = Some(base_a.iter().map(|key| (key.clone(), a[key])).collect());
        qc.diagnostics.push(format!(
            "Native library QC fallback selected stored row {} after unavailable acquired QC",
            row.row_index
        ));
        return Ok(qc);
    }
    qc.diagnostics
        .push("No selected nonempty library covers both base H/A QC domains".into());
    Ok(qc)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (Vec<u8>, Vec<Vec<u8>>) {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/ncf-live-spectral/source-order-calibration.ncf");
        let db =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        let exp = db
            .query_row("SELECT FldValue FROM ExpDoc WHERE FldOrder=0", [], |r| {
                r.get(0)
            })
            .unwrap();
        let graphs = [7, 8, 9]
            .into_iter()
            .map(|id| {
                db.query_row("SELECT Graph FROM SampleConfig WHERE SC_ID=?1", [id], |r| {
                    r.get(0)
                })
                .unwrap()
            })
            .collect();
        (exp, graphs)
    }
    #[test]
    fn authored_graph_ids_prove_actual_ownership_and_ordinary_fallbacks() {
        let (exp, graphs) = fixture();
        let common_acquired = ncf_acquisition_effective::resolve_graph(&graphs[0]).unwrap();
        let common = &decoded(&common_acquired.lasers, "fixture lasers")
            .unwrap()
            .target;
        for graph in &graphs {
            assert_eq!(
                owned_parameters(graph, &["X".into()]).unwrap(),
                ["X-H", "X-A"]
            );
            assert_eq!(
                owned_parameters(graph, &["Z".into(), "X".into()]).unwrap(),
                ["X-H", "Z-H", "X-A", "Z-A"]
            );
            assert!(owned_parameters(graph, &["not-a-dye".into()])
                .unwrap()
                .is_empty());
            for all in [false, true] {
                let p = ordinary_noop(&exp, 101, graph, all, common).unwrap();
                assert!(!p.ordinary && !p.automatic);
                assert!(p.ordinary_changed && p.automatic_changed);
            }
        }
        assert!(ordinary_noop(&exp, 999, &graphs[0], true, common).is_err());
    }
    #[test]
    fn raw_identity_null_lasers_do_not_prove_noop_with_nonnull_acquisition_target() {
        use flow_core::ncf_spectral_transition::SavedLaserTarget;
        use std::collections::BTreeMap;
        let (_, graphs) = fixture();
        let d = nrbf::parse(&graphs[0]).unwrap();
        let graph = class(&d, d.root().unwrap(), "NovoCyte.ExpClass.SampleGraph").unwrap();
        let comp = class(
            &d,
            req(&d, graph, "_compensation").unwrap(),
            "NovoCyte.ExpClass.Compensation",
        )
        .unwrap();
        let matrix = opt(&d, comp, "_compMatrix").unwrap();
        assert!(proof(&d, matrix).unwrap());
        let null = SavedLaserTarget {
            laser_powers: None,
            laser_power_percentages: None,
        };
        let nonnull = SavedLaserTarget {
            laser_powers: Some(BTreeMap::from([("nm488".into(), 30.)])),
            laser_power_percentages: Some(BTreeMap::from([("nm488".into(), 0.5)])),
        };
        assert_eq!(
            stage_proof((&d, matrix), (&d, matrix), Some(&null), &nonnull).unwrap(),
            (true, false)
        );
        assert_eq!(
            stage_proof((&d, matrix), (&d, matrix), Some(&nonnull), &nonnull).unwrap(),
            (false, true)
        );
        assert_eq!(
            stage_proof((&d, matrix), (&d, matrix), Some(&nonnull), &null).unwrap(),
            (false, false)
        );
        assert_eq!(
            stage_proof((&d, None), (&d, matrix), Some(&nonnull), &nonnull).unwrap(),
            (true, false)
        );
        assert_eq!(
            stage_proof((&d, None), (&d, matrix), None, &nonnull).unwrap(),
            (true, false)
        );
    }
    #[test]
    fn library_qc_fallback_obeys_sample_priority_order_selection_and_complete_domains() {
        use flow_core::{
            ncf_spectral::{self, SavedReferenceSpectra},
            ncf_spectral_palette::NcfSpectralPaletteItem,
        };
        use std::collections::BTreeMap;
        let (_, graphs) = fixture();
        let spectral = ncf_spectral::inspect_graph(&graphs[0]).unwrap().unwrap();
        let refs = SavedReferenceSpectra {
            calibration: spectral.calibration,
            height: spectral.height,
            area: spectral.area,
            disabled_dyes: spectral.disabled_dyes,
            unstained_controls: spectral.unstained_controls,
            active_unstained_owner: spectral.active_unstained_owner,
            archived_metadata_fields: spectral.archived_metadata_fields,
        };
        let base_h = refs.height.as_ref().unwrap().channel_parameters.clone();
        let base_a = refs.area.as_ref().unwrap().channel_parameters.clone();
        let make = |index: usize, selected: bool, coefficient: f64| {
            let mut refs = refs.clone();
            for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
                let mut map = pulse
                    .channel_parameters
                    .iter()
                    .map(|n| (n.clone(), coefficient))
                    .collect::<BTreeMap<_, _>>();
                map.insert("not-a-base-parameter".into(), 99.);
                pulse.channel_parameter_qc_gain_coefficients = SavedField::Decoded { value: map };
            }
            NcfSpectralPaletteItem {
                acquisition_time: SavedField::Missing,
                row_index: index,
                source_class: "NovoCyte.ExpClass.SpectralLibSetupItem".into(),
                id: SavedField::Decoded {
                    value: index as i32,
                },
                dye: SavedField::Missing,
                use_as_source: SavedField::Decoded { value: selected },
                is_unstained: SavedField::Missing,
                source_name: SavedField::Missing,
                marker: SavedField::Missing,
                display_name: SavedField::Missing,
                notes: SavedField::Missing,
                emission_channel: SavedField::Missing,
                setup_emission: SavedField::Missing,
                setup_instrument: SavedField::Missing,
                control_type: SavedField::Missing,
                references: SavedField::Decoded { value: refs },
                fluorochromes: SavedField::Missing,
                unprojected_fields: vec![],
            }
        };
        let mut incomplete = make(1, true, 2.);
        if let SavedField::Decoded { value: refs } = &mut incomplete.references {
            refs.area
                .as_mut()
                .unwrap()
                .channel_parameter_qc_gain_coefficients = SavedField::Decoded {
                value: BTreeMap::new(),
            };
        }
        let mut empty = make(2, true, 3.);
        if let SavedField::Decoded { value: refs } = &mut empty.references {
            for pulse in [&mut refs.height, &mut refs.area].into_iter().flatten() {
                pulse.spectra.clear();
                pulse.backgrounds.clear();
            }
        }
        let rows = vec![
            make(0, false, 1.),
            incomplete,
            empty,
            make(3, true, 4.),
            make(4, true, 5.),
        ];
        let graph_refs = graphs.iter().map(Vec::as_slice).collect::<Vec<_>>();
        let qc = select_common_qc_with_libraries(&graph_refs, &rows, &base_h, &base_a).unwrap();
        assert_eq!(qc.height.as_ref().unwrap().len(), base_h.len());
        assert_eq!(qc.area.as_ref().unwrap().len(), base_a.len());
        assert!(qc
            .height
            .as_ref()
            .unwrap()
            .values()
            .chain(qc.area.as_ref().unwrap().values())
            .all(|v| *v == 4.));
        assert!(qc.diagnostics.last().unwrap().contains("stored row 3"));
        let mut invalid = make(9, true, 9.);
        invalid.references = SavedField::Invalid {
            error: "fixture".into(),
        };
        // A proven sample QC selection makes even invalid later library metadata unreachable.
        let preferred =
            library_qc_fallback(qc.clone(), &[invalid.clone()], &base_h, &base_a).unwrap();
        assert_eq!(preferred.height, qc.height);
        assert!(
            select_common_qc_with_libraries(&graph_refs, &[invalid], &base_h, &base_a).is_err()
        );
        let no_match =
            select_common_qc_with_libraries(&graph_refs, &rows[..3], &base_h, &base_a).unwrap();
        assert!(no_match.height.is_none() && no_match.area.is_none());
    }

    #[test]
    fn setup_ordered_no_qc_objects_produce_explicit_null_maps() {
        let (_, graphs) = fixture();
        let refs = graphs.iter().map(Vec::as_slice).collect::<Vec<_>>();
        let qc = select_common_qc(&refs).unwrap();
        assert!(qc.height.is_none() && qc.area.is_none());
        assert!(select_common_qc(&[]).is_err());
    }
}
