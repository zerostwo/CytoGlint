//! Pure validation and name mapping for one-way compensation sharing.
//!
//! A linked sample owns its own accepted model snapshot. Session code owns the
//! authority relation, propagation, history and atomic multi-sample commits.
use crate::{compensation::CompensationState, model::Dataset};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShareMode {
    Copy,
    Link,
}

#[derive(Clone, Copy, Debug)]
pub struct SharingIdentity<'a> {
    pub id: &'a str,
    pub group: &'a str,
    pub is_control: bool,
}

/// Validate identities before resolving or changing any target.
pub fn validate_target_ids(source_id: &str, target_ids: &[String]) -> Result<(), String> {
    if source_id.trim().is_empty() || target_ids.is_empty() {
        return Err("共享补偿必须指定来源和至少一个目标样本".into());
    }
    let mut seen = HashSet::new();
    for id in target_ids {
        if id.trim().is_empty() || id == source_id || !seen.insert(id) {
            return Err("共享补偿目标不能空缺、重复或包含来源自身".into());
        }
    }
    Ok(())
}

/// Traditional compensation links require an explicit authority in the same
/// group. `None` represents an identity/no-compensation authority snapshot.
/// Imported FCS authority assignment is a FlowForge extension; this function
/// does not claim instrument/gain compatibility from channel names alone.
pub fn validate_link(
    source: SharingIdentity<'_>,
    target: SharingIdentity<'_>,
    state: Option<&CompensationState>,
) -> Result<(), String> {
    if source.id.trim().is_empty() || target.id.trim().is_empty() || source.id == target.id {
        return Err("补偿链接必须指向另一个有效样本".into());
    }
    if source.group.trim().is_empty()
        || target.group.trim().is_empty()
        || source.group != target.group
    {
        return Err("补偿链接仅适用于同一实验组的样本".into());
    }
    if !source.is_control || target.is_control {
        return Err("补偿链接必须由指定补偿对照指向普通样本".into());
    }
    if state.is_some_and(|s| s.method != "compensation") {
        return Err("持续链接仅支持传统补偿；光谱解混模型可独立复制".into());
    }
    Ok(())
}

fn unique_names(dataset: &Dataset) -> Result<HashMap<&str, usize>, String> {
    dataset.validate()?;
    let mut names = HashMap::new();
    for (index, channel) in dataset.channels.iter().enumerate() {
        if names.insert(channel.name.as_str(), index).is_some() {
            return Err(format!(
                "样本 {} 的原始通道名 {} 重复，无法可靠映射补偿",
                dataset.name, channel.name
            ));
        }
    }
    Ok(names)
}

/// Map selected original detector indices by exact channel name, preserving
/// matrix row/column order, weights, and every other model stage via cloning.
/// Extra target channels remain untouched; every selected source detector must
/// exist on the target. A missing detector is never silently dropped/projected.
pub fn remap_compensation(
    state: &CompensationState,
    source: &Dataset,
    target: &Dataset,
) -> Result<CompensationState, String> {
    unique_names(source)?;
    let target_names = unique_names(target)?;
    state.validate(source.channels.len())?;
    source.require_channels(&state.channels)?;
    let mut mapped = state.clone();
    mapped.channels = state
        .channels
        .iter()
        .map(|index| {
            let name = &source.channels[*index].name;
            target_names.get(name.as_str()).copied().ok_or_else(|| {
                format!("目标样本 {} 缺少补偿模型所需原始通道 {}", target.name, name)
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    mapped.validate(target.channels.len())?;
    target.require_channels(&mapped.channels)?;
    Ok(mapped)
}

fn output_names<'a>(
    state: &'a CompensationState,
    original: &'a Dataset,
) -> Result<Vec<&'a str>, String> {
    unique_names(original)?;
    state.validate(original.channels.len())?;
    let names: Vec<_> = match &state.source_channels {
        Some(channels) => channels
            .iter()
            .map(|channel| channel.name.as_str())
            .collect(),
        None => state
            .channels
            .iter()
            .map(|index| original.channels[*index].name.as_str())
            .collect(),
    };
    let mut seen = HashSet::new();
    if names
        .iter()
        .any(|name| name.trim().is_empty() || !seen.insert(*name))
    {
        return Err("解混输出名称缺失或重复，无法映射残余补偿".into());
    }
    Ok(names)
}

pub(crate) fn remap_residual(
    residual: Option<&Vec<Vec<f64>>>,
    source_names: &[&str],
    target_names: &[&str],
) -> Result<Option<Vec<Vec<f64>>>, String> {
    let indices: Vec<_> = target_names
        .iter()
        .map(|name| source_names.iter().position(|source| source == name))
        .collect();
    match residual {
        None => Ok(None),
        Some(matrix) => {
            if matrix.len() != source_names.len()
                || matrix.iter().any(|r| r.len() != source_names.len())
            {
                return Err("残余补偿矩阵维度与解混输出不一致".into());
            }
            Ok(Some(
                indices
                    .iter()
                    .enumerate()
                    .map(|(i, row)| {
                        indices
                            .iter()
                            .enumerate()
                            .map(|(j, col)| match (row, col) {
                                (Some(r), Some(c))
                                    if source_names == target_names
                                        || residual_pair_allowed(
                                            target_names[i],
                                            target_names[j],
                                        ) =>
                                {
                                    matrix[*r][*c]
                                }
                                _ => {
                                    if i == j {
                                        1.
                                    } else {
                                        0.
                                    }
                                }
                            })
                            .collect()
                    })
                    .collect(),
            ))
        }
    }
}

fn residual_pair_allowed(detector: &str, source: &str) -> bool {
    if detector == source {
        return true;
    }
    if ["-A", "-H", "_Area", "_Height"]
        .iter()
        .any(|suffix| detector.ends_with(suffix) && source.ends_with(suffix))
    {
        return true;
    }
    let typed = |name: &str| {
        name.split(' ').any(|part| {
            ["-A", "-H", "-W", "_Area", "_Height", "-Area", "-Height"]
                .iter()
                .any(|suffix| part.ends_with(suffix))
        })
    };
    !typed(detector) && !typed(source)
}

/// Compare actual compensation operators in the target's parameter domain.
/// Missing selected channels have identity behavior. Models are validated by
/// the caller; retained links subsequently use the canonical authority clone.
pub(crate) fn ordinary_models_equal(a: &CompensationState, b: &CompensationState) -> bool {
    if a.method != "compensation" || b.method != "compensation" {
        return false;
    }
    let mut channels = a.channels.clone();
    channels.extend(b.channels.iter().copied());
    channels.sort_unstable();
    channels.dedup();
    let operator = |model: &CompensationState| {
        nalgebra::DMatrix::from_fn(channels.len(), channels.len(), |i, j| {
            match (
                model.channels.iter().position(|c| c == &channels[i]),
                model.channels.iter().position(|c| c == &channels[j]),
            ) {
                (Some(r), Some(c)) => model.matrix[r][c],
                _ => {
                    if i == j {
                        1.
                    } else {
                        0.
                    }
                }
            }
        })
        .try_inverse()
    };
    match (operator(a), operator(b)) {
        (Some(a), Some(b)) => a.iter().zip(b.iter()).all(|(a, b)| {
            a.is_finite() && b.is_finite() && (a - b).abs() <= 1e-10 * a.abs().max(1.)
        }),
        _ => false,
    }
}

/// Prepare a full-model, reference-only, or residual-only snapshot copy.
/// Residual rows AND columns map by output identity. In particular residual-only
/// copying never replaces the target's raw detector mapping or unmixing model.
pub fn copy_compensation(
    model: &CompensationState,
    source_original: &Dataset,
    target_state: Option<&CompensationState>,
    target_original: &Dataset,
    scope: &str,
) -> Result<CompensationState, String> {
    match scope {
        "all" => {
            if model.method == "unmixed" || target_state.is_some_and(|m| m.method == "unmixed") {
                return Err("Only-unmixed inputs support residual-only copy, not full compensation replacement".into());
            }
            remap_compensation(model, source_original, target_original)
        }
        "reference" => {
            if target_state.is_some_and(|m| m.method == "unmixed") {
                return Err(
                    "Only-unmixed input has no detector observations for reference replacement"
                        .into(),
                );
            }
            if !matches!(model.method.as_str(), "ls" | "wls" | "wls_event") {
                return Err("仅参考光谱复制需要 LS/WLS 来源".into());
            }
            let mut mapped = remap_compensation(model, source_original, target_original)?;
            // Reference-only means retain the target stage, even when the
            // source carries nonidentity residual compensation of its own.
            mapped.residual_matrix = None;
            mapped.residual_full_matrix = target_state.is_some_and(|m| m.residual_full_matrix);
            if let Some(target) = target_state {
                target.validate(target_original.channels.len())?;
                if let Some(residual) = &target.residual_matrix {
                    let old_names = output_names(target, target_original)?;
                    let new_names = output_names(&mapped, target_original)?;
                    mapped.residual_matrix =
                        remap_residual(Some(residual), &old_names, &new_names)?;
                }
            }
            mapped.validate(target_original.channels.len())?;
            Ok(mapped)
        }
        "residual" => {
            let target =
                target_state.ok_or("Residual copy requires a spectral or stored dye target")?;
            if !model.supports_residual() || !target.supports_residual() {
                return Err("Residual copy requires spectral or stored dye models".into());
            }
            let source_names = output_names(model, source_original)?;
            let target_names = output_names(target, target_original)?;
            let mut mapped = target.clone();
            mapped.residual_full_matrix = model.residual_full_matrix;
            mapped.residual_matrix =
                remap_residual(model.residual_matrix.as_ref(), &source_names, &target_names)?;
            mapped.validate(target_original.channels.len())?;
            Ok(mapped)
        }
        _ => Err("复制范围必须为 all、reference 或 residual".into()),
    }
}
