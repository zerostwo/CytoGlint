//! Persisted detector mixing and explicit pre-unmixed residual models.
//! Every application starts at original events.
use crate::{
    model::{Channel, Dataset, MAX_CHANNELS, MAX_VALUES},
    numerics,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpectralBasisKind {
    Height,
    Area,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectralBasis {
    pub basis: SpectralBasisKind,
    /// Positions in CompensationState.channels and matrix rows.
    pub detector_indices: Vec<usize>,
    /// Positions in source_channels and matrix columns.
    pub source_indices: Vec<usize>,
}

/// Explicit opt-in constructor for paired pulse families. Generic model application
/// uses persisted positions and never infers solve partitions from channel names.
pub fn paired_bases(
    detectors: &[String],
    sources: &[Channel],
) -> Result<Vec<SpectralBasis>, String> {
    fn classify(name: &str) -> Result<SpectralBasisKind, String> {
        if name.ends_with("-H") {
            Ok(SpectralBasisKind::Height)
        } else if name.ends_with("-A") {
            Ok(SpectralBasisKind::Area)
        } else {
            Err("Paired spectral channels require an explicit -H or -A suffix".into())
        }
    }
    let mut groups = vec![
        SpectralBasis {
            basis: SpectralBasisKind::Height,
            detector_indices: vec![],
            source_indices: vec![],
        },
        SpectralBasis {
            basis: SpectralBasisKind::Area,
            detector_indices: vec![],
            source_indices: vec![],
        },
    ];
    for (i, name) in detectors.iter().enumerate() {
        let group = usize::from(classify(name)? == SpectralBasisKind::Area);
        groups[group].detector_indices.push(i);
    }
    for (i, source) in sources.iter().enumerate() {
        let group = usize::from(classify(&source.name)? == SpectralBasisKind::Area);
        groups[group].source_indices.push(i);
    }
    groups.retain(|g| !g.detector_indices.is_empty() || !g.source_indices.is_empty());
    if groups.is_empty()
        || groups
            .iter()
            .any(|g| g.detector_indices.len() < g.source_indices.len())
    {
        return Err(
            "Each active spectral basis requires at least as many detectors as sources".into(),
        );
    }
    Ok(groups)
}

fn empty_partition_result(sources: usize) -> numerics::UnmixResult {
    numerics::UnmixResult {
        columns: vec![vec![]; sources],
        diagnostics: numerics::MatrixDiagnostics {
            rank: 0,
            rows: 0,
            columns: 0,
            condition_number: 0.,
            residual_rms: 0.,
            warnings: vec![],
        },
    }
}

fn merge_partition_result(
    combined: &mut numerics::UnmixResult,
    result: numerics::UnmixResult,
    basis: &SpectralBasis,
) {
    for (index, column) in basis.source_indices.iter().zip(result.columns) {
        combined.columns[*index] = column;
    }
    let d = &mut combined.diagnostics;
    d.rank += result.diagnostics.rank;
    d.rows += result.diagnostics.rows;
    d.columns += result.diagnostics.columns;
    // Summaries describe independent solves; no global rank/scale threshold is applied.
    d.condition_number = d.condition_number.max(result.diagnostics.condition_number);
    d.residual_rms = d.residual_rms.max(result.diagnostics.residual_rms);
    let label = match basis.basis {
        SpectralBasisKind::Height => "height",
        SpectralBasisKind::Area => "area",
    };
    d.warnings.extend(
        result
            .diagnostics
            .warnings
            .into_iter()
            .map(|w| format!("{label}: {w}")),
    );
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum BackgroundAddback {
    SourceWorkflow {
        normalization_indices: Vec<Option<usize>>,
    },
    Explicit {
        values: Vec<f64>,
    },
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpectralBackground {
    pub detector_values: Vec<f64>,
    pub addback: BackgroundAddback,
}
impl SpectralBackground {
    pub fn output_addback(&self, method: &str, sources: usize) -> Result<Vec<f64>, String> {
        self.validate(self.detector_values.len(), sources)?;
        Ok(match &self.addback {
            BackgroundAddback::Explicit { values } => values.clone(),
            BackgroundAddback::SourceWorkflow {
                normalization_indices,
            } => {
                if method == "wls_event" && self.detector_values.len() != sources {
                    vec![0.; sources]
                } else {
                    normalization_indices
                        .iter()
                        .map(|index| index.map_or(0., |i| self.detector_values[i]))
                        .collect()
                }
            }
        })
    }
    pub fn validate(&self, detectors: usize, sources: usize) -> Result<(), String> {
        if self.detector_values.len() != detectors
            || self.detector_values.iter().any(|v| !v.is_finite())
        {
            return Err(
                "Spectral background must contain one finite value per selected detector".into(),
            );
        }
        match &self.addback {
            BackgroundAddback::Explicit{values} if values.len()!=sources || values.iter().any(|v|!v.is_finite())=>Err("Spectral output addback must contain one finite value per source".into()),
            BackgroundAddback::SourceWorkflow{normalization_indices} if normalization_indices.len()!=sources || normalization_indices.iter().flatten().any(|i|*i>=detectors)=>Err("Background normalization indices must match sources and selected detector rows".into()),
            _=>Ok(())
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CompensationState {
    pub channels: Vec<usize>,
    /// Detector-by-source reference, empty for pre-unmixed dye input.
    pub matrix: Vec<Vec<f64>>,
    /// `unmixed` denotes stored pre-residual dye columns, never a detector solve.
    pub method: String,
    pub weights: Option<Vec<f64>>,
    /// Per-detector event-dependent row multipliers; None entries use the managed default.
    #[serde(default)]
    pub event_weight_models: Option<Vec<Option<crate::event_unmix::EventWeightModel>>>,
    /// Explicit ordered dye outputs for rectangular LS/WLS. None preserves legacy replacement.
    #[serde(default)]
    pub source_channels: Option<Vec<Channel>>,
    /// Dye-by-dye residual spillover, applied after unmixing. None is identity.
    #[serde(default)]
    pub residual_matrix: Option<Vec<Vec<f64>>>,
    /// Explicit archived full residual operator: may couple pulse families and
    /// retain nonunit diagonal coefficients. Reference solves remain independent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub residual_full_matrix: bool,
    #[serde(default)]
    pub spectral_background: Option<SpectralBackground>,
    /// Independent pulse-family solves. None retains the legacy single-system model.
    #[serde(default)]
    pub spectral_bases: Option<Vec<SpectralBasis>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QuickCompensation {
    pub source: usize,
    pub target: usize,
    pub percent: f64,
}

impl CompensationState {
    /// A valid accepted spectral setup can have no currently enabled outputs.
    /// Detector/solver state remains available for later reference re-enabling.
    pub fn is_empty_spectral(&self) -> bool {
        matches!(self.method.as_str(), "ls" | "wls" | "wls_event")
            && self.source_channels.as_ref().is_some_and(Vec::is_empty)
    }
    pub fn reference_matches(&self, other: &Self) -> bool {
        self.channels == other.channels
            && self.matrix == other.matrix
            && self.method == other.method
            && self.weights == other.weights
            && self.event_weight_models == other.event_weight_models
            && self.source_channels == other.source_channels
            && self.spectral_background == other.spectral_background
            && self.spectral_bases == other.spectral_bases
    }
    pub fn output_indices(&self, original_count: usize) -> Vec<usize> {
        match &self.source_channels {
            Some(sources) => (original_count..original_count + sources.len()).collect(),
            None => self.channels.clone(),
        }
    }
    /// Includes stored pre-unmixed dye inputs, which have no reference solve.
    pub fn supports_residual(&self) -> bool {
        matches!(self.method.as_str(), "ls" | "wls" | "wls_event" | "unmixed")
    }
    pub fn reset_residual(&self) -> Result<Self, String> {
        if !self.supports_residual() {
            return Err("只有光谱解混模型具有残余补偿阶段".into());
        }
        let mut model = self.clone();
        model.residual_matrix = None;
        Ok(model)
    }
    pub fn validate(&self, channel_count: usize) -> Result<(), String> {
        if self.residual_full_matrix
            && (!matches!(self.method.as_str(), "ls" | "wls" | "wls_event")
                || self.source_channels.is_none()
                || self.spectral_bases.is_none())
        {
            return Err(
                "Full residual matrices require explicit paired spectral source and detector bases"
                    .into(),
            );
        }
        let n = self.channels.len();
        if n == 0
            || n > 1024
            || self.channels.iter().any(|i| *i >= channel_count)
            || self.channels.iter().collect::<HashSet<_>>().len() != n
        {
            return Err("补偿通道无效或重复".into());
        }
        if channel_count > MAX_CHANNELS {
            return Err("原始通道数量超限".into());
        }
        if self.method == "unmixed" {
            if !self.matrix.is_empty()
                || self.source_channels.is_some()
                || self.weights.is_some()
                || self.event_weight_models.is_some()
                || self.spectral_background.is_some()
                || self.spectral_bases.is_some()
            {
                return Err("Pre-unmixed input accepts only existing dye columns and residual compensation; references, appended sources, weights, backgrounds and detector bases are unavailable".into());
            }
            return self.validate_residual(n);
        }
        let sources = self.source_channels.as_ref().map_or(n, Vec::len);
        if self.method == "compensation"
            && (self.source_channels.is_some() || self.residual_matrix.is_some())
        {
            return Err("传统补偿不接受光谱输出或残余矩阵".into());
        }
        if (sources == 0 && !self.is_empty_spectral())
            || sources > n
            || self.matrix.len() != n
            || self.matrix.iter().any(|r| r.len() != sources)
        {
            return Err("参考矩阵须为探测器行×源列，探测器数量不可少于源数量".into());
        }
        if let Some(channels) = &self.source_channels {
            if channel_count + channels.len() > MAX_CHANNELS
                || channels
                    .iter()
                    .any(|c| c.name.trim().is_empty() || !c.range.is_finite() || c.range <= 0.0)
                || channels
                    .iter()
                    .map(|c| &c.name)
                    .collect::<HashSet<_>>()
                    .len()
                    != channels.len()
            {
                return Err("光谱输出通道数量、名称或范围无效".into());
            }
        }
        if self
            .weights
            .as_ref()
            .is_some_and(|w| w.len() != n || w.iter().any(|v| !v.is_finite() || *v <= 0.0))
        {
            return Err("权重必须为匹配通道数的有限正数".into());
        }
        if self.method == "wls_event" {
            if self.weights.is_some() {
                return Err("Event-weighted WLS cannot use fixed inverse-variance weights".into());
            }
            if let Some(models) = &self.event_weight_models {
                if models.len() != n {
                    return Err("Event-weight models must match the selected detector count".into());
                }
                for model in models.iter().flatten() {
                    model.validate()?;
                }
            }
        } else if self.event_weight_models.is_some() {
            return Err("Event-weight models require the wls_event method".into());
        }
        if let Some(background) = &self.spectral_background {
            if self.is_empty_spectral() {
                return Err("Empty spectral models cannot apply a background".into());
            }
            if !matches!(self.method.as_str(), "ls" | "wls" | "wls_event") {
                return Err("Spectral background requires a spectral unmixing method".into());
            }
            background.validate(n, sources)?;
        }
        self.validate_spectral_bases(n, sources)?;
        self.solve(&vec![vec![]; n])?;
        self.validate_residual(sources)
    }
    fn validate_residual(&self, sources: usize) -> Result<(), String> {
        if let Some(residual) = &self.residual_matrix {
            if residual.len() != sources || residual.iter().any(|r| r.len() != sources) {
                return Err("残余矩阵须为解混源数量的方阵".into());
            }
            if !self.residual_full_matrix && (0..sources).any(|i| residual[i][i] != 1.0) {
                return Err("残余溢出矩阵对角线必须为1".into());
            }
            self.solve_residual(&vec![vec![]; sources], residual)?;
        }
        Ok(())
    }
    fn validate_spectral_bases(&self, detectors: usize, sources: usize) -> Result<(), String> {
        let Some(groups) = &self.spectral_bases else {
            return Ok(());
        };
        if !matches!(self.method.as_str(), "ls" | "wls" | "wls_event")
            || self.source_channels.is_none()
        {
            return Err(
                "Paired spectral bases require spectral unmixing with explicit source channels"
                    .into(),
            );
        }
        if !(1..=2).contains(&groups.len())
            || groups.iter().map(|g| g.basis).collect::<HashSet<_>>().len() != groups.len()
        {
            return Err(
                "Spectral bases must contain one or two distinct height/area groups".into(),
            );
        }
        let mut detector_owner = vec![None; detectors];
        let mut source_owner = vec![None; sources];
        for (group_index, group) in groups.iter().enumerate() {
            if group.detector_indices.len() < group.source_indices.len() {
                return Err(
                    "Each active spectral basis requires at least as many detectors as sources"
                        .into(),
                );
            }
            for &index in &group.detector_indices {
                let owner = detector_owner
                    .get_mut(index)
                    .ok_or("Spectral basis detector position is out of range")?;
                if owner.replace(group_index).is_some() {
                    return Err(
                        "Spectral basis detector positions must partition matrix rows exactly once"
                            .into(),
                    );
                }
            }
            for &index in &group.source_indices {
                let owner = source_owner
                    .get_mut(index)
                    .ok_or("Spectral basis source position is out of range")?;
                if owner.replace(group_index).is_some() {
                    return Err("Spectral basis source positions must partition matrix columns exactly once".into());
                }
            }
        }
        if detector_owner.iter().any(Option::is_none) || source_owner.iter().any(Option::is_none) {
            return Err(
                "Spectral basis groups must cover every detector and source position".into(),
            );
        }
        for (i, row) in self.matrix.iter().enumerate() {
            for (j, value) in row.iter().enumerate() {
                if detector_owner[i] != source_owner[j] && *value != 0. {
                    return Err(
                        "Reference matrix entries cannot cross height and area spectral bases"
                            .into(),
                    );
                }
            }
        }
        if let Some(residual) = &self.residual_matrix {
            if residual.len() != sources || residual.iter().any(|r| r.len() != sources) {
                return Err("残余矩阵须为解混源数量的方阵".into());
            }
            for (i, row) in residual.iter().enumerate() {
                for (j, value) in row.iter().enumerate() {
                    if !self.residual_full_matrix
                        && source_owner[i] != source_owner[j]
                        && *value != 0.
                    {
                        return Err(
                            "Residual compensation cannot cross height and area spectral bases"
                                .into(),
                        );
                    }
                }
            }
        }
        if let Some(SpectralBackground {
            addback:
                BackgroundAddback::SourceWorkflow {
                    normalization_indices,
                },
            ..
        }) = &self.spectral_background
        {
            for (source, detector) in normalization_indices.iter().enumerate() {
                if detector.is_some_and(|i| detector_owner[i] != source_owner[source]) {
                    return Err("Background normalization detector must belong to the source's spectral basis".into());
                }
            }
        }
        Ok(())
    }

    fn basis_model(&self, basis: &SpectralBasis) -> Result<Self, String> {
        let sources = self
            .source_channels
            .as_ref()
            .ok_or("Paired spectral bases require explicit source channels")?;
        let background = self.spectral_background.as_ref().map(|b| {
            let addback = match &b.addback {
                BackgroundAddback::Explicit { values } => BackgroundAddback::Explicit {
                    values: basis.source_indices.iter().map(|i| values[*i]).collect(),
                },
                BackgroundAddback::SourceWorkflow { normalization_indices } => BackgroundAddback::SourceWorkflow {
                    normalization_indices: basis.source_indices.iter().map(|i| {
                        normalization_indices[*i].map(|row| basis.detector_indices.iter().position(|j| *j == row).ok_or_else(|| "Background normalization detector must belong to the source's spectral basis".to_owned())).transpose()
                    }).collect::<Result<Vec<_>, String>>()?,
                },
            };
            Ok::<_, String>(SpectralBackground {
                detector_values: basis.detector_indices.iter().map(|i| b.detector_values[*i]).collect(),
                addback,
            })
        }).transpose()?;
        Ok(Self {
            channels: basis
                .detector_indices
                .iter()
                .map(|i| self.channels[*i])
                .collect(),
            matrix: basis
                .detector_indices
                .iter()
                .map(|i| {
                    basis
                        .source_indices
                        .iter()
                        .map(|j| self.matrix[*i][*j])
                        .collect()
                })
                .collect(),
            method: self.method.clone(),
            weights: self
                .weights
                .as_ref()
                .map(|w| basis.detector_indices.iter().map(|i| w[*i]).collect()),
            event_weight_models: self.event_weight_models.as_ref().map(|w| {
                basis
                    .detector_indices
                    .iter()
                    .map(|i| w[*i].clone())
                    .collect()
            }),
            source_channels: Some(
                basis
                    .source_indices
                    .iter()
                    .map(|i| sources[*i].clone())
                    .collect(),
            ),
            residual_matrix: None,
            spectral_background: background,
            residual_full_matrix: false,
            spectral_bases: None,
        })
    }

    fn solve_residual(
        &self,
        columns: &[Vec<f32>],
        residual: &[Vec<f64>],
    ) -> Result<numerics::UnmixResult, String> {
        if self.is_empty_spectral() && columns.is_empty() && residual.is_empty() {
            return Ok(empty_partition_result(0));
        }
        if self.residual_full_matrix {
            return numerics::compensate(columns, residual);
        }
        let Some(groups) = &self.spectral_bases else {
            return numerics::compensate(columns, residual);
        };
        let mut combined = empty_partition_result(columns.len());
        for group in groups {
            if group.source_indices.is_empty() {
                continue;
            }
            let local_columns: Vec<_> = group
                .source_indices
                .iter()
                .map(|i| columns[*i].clone())
                .collect();
            let local_matrix: Vec<_> = group
                .source_indices
                .iter()
                .map(|i| {
                    group
                        .source_indices
                        .iter()
                        .map(|j| residual[*i][*j])
                        .collect()
                })
                .collect();
            let result = numerics::compensate(&local_columns, &local_matrix)?;
            merge_partition_result(&mut combined, result, group);
        }
        Ok(combined)
    }
    fn solve(&self, columns: &[Vec<f32>]) -> Result<numerics::UnmixResult, String> {
        if self.is_empty_spectral() {
            if self.method == "wls" && self.weights.is_none() {
                return Err("WLS须提供严格正的逆方差权重".into());
            }
            return Ok(empty_partition_result(0));
        }
        if let Some(bases) = &self.spectral_bases {
            let sources = self
                .source_channels
                .as_ref()
                .ok_or("Paired spectral bases require explicit source channels")?
                .len();
            let mut combined = empty_partition_result(sources);
            for basis in bases {
                if basis.source_indices.is_empty() {
                    continue;
                }
                let model = self.basis_model(basis)?;
                let selected: Vec<_> = basis
                    .detector_indices
                    .iter()
                    .map(|i| columns[*i].clone())
                    .collect();
                let result = model.solve(&selected)?;
                merge_partition_result(&mut combined, result, basis);
            }
            return Ok(combined);
        }
        if let Some(background) = &self.spectral_background {
            let sources = self
                .source_channels
                .as_ref()
                .map_or(self.channels.len(), Vec::len);
            let addback = background.output_addback(&self.method, sources)?;
            return match self.method.as_str() {
                "wls_event" => crate::event_unmix::unmix_event_weighted_with_background(
                    columns,
                    &self.matrix,
                    self.event_weight_models.as_deref(),
                    &background.detector_values,
                    &addback,
                ),
                "ls" => crate::event_unmix::unmix_with_background(
                    columns,
                    &self.matrix,
                    None,
                    &background.detector_values,
                    &addback,
                ),
                "wls" => crate::event_unmix::unmix_with_background(
                    columns,
                    &self.matrix,
                    Some(
                        self.weights
                            .as_deref()
                            .ok_or("WLS须提供严格正的逆方差权重")?,
                    ),
                    &background.detector_values,
                    &addback,
                ),
                _ => Err("Spectral background requires a spectral unmixing method".into()),
            };
        }
        match self.method.as_str() {
            "compensation" => numerics::compensate(columns, &self.matrix),
            "ls" => numerics::unmix(columns, &self.matrix, None),
            "wls" => numerics::unmix(
                columns,
                &self.matrix,
                Some(
                    self.weights
                        .as_deref()
                        .ok_or("WLS须提供严格正的逆方差权重")?,
                ),
            ),
            "wls_event" => crate::event_unmix::unmix_event_weighted(
                columns,
                &self.matrix,
                self.event_weight_models.as_deref(),
            ),
            _ => Err("未知补偿方法".into()),
        }
    }
    pub fn apply(&self, original: &Dataset) -> Result<(Dataset, Vec<String>), String> {
        original.validate()?;
        original.require_channels(&self.channels)?;
        self.validate(original.channels.len())?;
        if self.method == "compensation" {
            let inputs: Vec<_> = self.channels.iter()
                .map(|&i| original.columns[i].as_slice())
                .collect();
            let (output, warnings) = numerics::compensate_working(&inputs, &self.matrix)?;
            // Move each solved column directly into its detector slot. Only
            // untouched parameters need a copy of the original observations.
            let mut replaced = vec![None; original.channels.len()];
            for (&index, values) in self.channels.iter().zip(output) {
                replaced[index] = Some(values);
            }
            let mut working = Dataset {
                name: original.name.clone(),
                channels: original.channels.clone(),
                columns: replaced.into_iter().zip(&original.columns)
                    .map(|(values, input)| values.unwrap_or_else(|| input.clone()))
                    .collect(),
                unavailable_channels: original.unavailable_channels.clone(),
                metadata: original.metadata.clone(),
            };
            self.mark_processed(&mut working);
            working.validate()?;
            return Ok((working, warnings));
        }
        if self.method == "unmixed" {
            // Stored values already are the source basis. Do not run a reference
            // solve or append duplicate sources, even for an identity residual.
            return self.apply_residual_to_unmixed(original, original.channels.len());
        }
        if self.is_empty_spectral() {
            // No solve and no residual stage run. The caller may append
            // explicitly unavailable declarations, never synthetic zero values.
            let mut working = original.clone();
            working.metadata.insert(
                "FLOWFORGE_PROCESSING".into(),
                format!(
                    "{}; no active spectral outputs; raw measurements unchanged",
                    self.method
                ),
            );
            return Ok((working, vec![]));
        }
        if let Some(sources) = &self.source_channels {
            if sources
                .iter()
                .any(|s| original.channels.iter().any(|c| c.name == s.name))
            {
                return Err("光谱输出名称不能与原始通道重复".into());
            }
            let values = (original.channels.len() + sources.len())
                .checked_mul(original.events())
                .ok_or("光谱输出尺寸溢出")?;
            if values > MAX_VALUES {
                return Err("光谱输出数据量超过内存安全上限".into());
            }
        }
        let columns: Vec<_> = self
            .channels
            .iter()
            .map(|i| original.columns[*i].clone())
            .collect();
        let result = self.solve(&columns)?;
        let mut warnings = result.diagnostics.warnings;
        let output = result.columns;
        let mut working = original.clone();
        if let Some(sources) = &self.source_channels {
            working.channels.extend(sources.iter().cloned());
            working.columns.extend(output);
        } else {
            for (i, column) in self.channels.iter().zip(output) {
                working.columns[*i] = column;
            }
        }
        self.mark_processed(&mut working);
        working.validate()?;
        if self.residual_matrix.is_some() {
            let (adjusted, residual_warnings) =
                self.apply_residual_to_unmixed(&working, original.channels.len())?;
            warnings.extend(residual_warnings);
            return Ok((adjusted, warnings));
        }
        Ok((working, warnings))
    }

    /// Remove stale matrix carriers and mark the derived layer, even for an exact identity.
    pub(crate) fn mark_processed(&self, working: &mut Dataset) {
        working.metadata.retain(|key, _| {
            let normalized = key
                .strip_prefix('$')
                .or_else(|| key.strip_prefix('#'))
                .unwrap_or(key)
                .to_ascii_uppercase();
            // Removing only the winning carrier promotes a lower-priority
            // matrix on external reimport. None describes the processed values.
            let indexed_dfc = normalized
                .strip_prefix("DFC")
                .and_then(|tail| tail.split_once("TO"))
                .is_some_and(|(source, target)| {
                    [source, target]
                        .iter()
                        .all(|index| !index.is_empty() && index.bytes().all(|c| c.is_ascii_digit()))
                });
            !indexed_dfc
                && !matches!(
                    normalized.as_str(),
                    "SPILLOVER" | "SPILL" | "NCPOSTGAINSPILLOVER" | "COMP" | "DFC"
                )
        });
        working.metadata.insert(
            "FLOWFORGE_PROCESSING".into(),
            format!("{}; source columns immutable", self.method),
        );
    }

    /// Input must be the pre-residual LS/WLS stage from the same reference model,
    /// or original stored dye data for the explicit `unmixed` input method.
    /// The caller owns cache provenance; dimensions/identities are checked here.
    pub fn apply_residual_to_unmixed(
        &self,
        unmixed: &Dataset,
        original_count: usize,
    ) -> Result<(Dataset, Vec<String>), String> {
        if !self.supports_residual() {
            return Err(
                "Residual compensation requires an unmixing stage or stored pre-unmixed dye input"
                    .into(),
            );
        }
        self.validate(original_count)?;
        unmixed.validate()?;
        let extra = self.source_channels.as_ref().map_or(0, Vec::len);
        if unmixed.channels.len() != original_count + extra {
            return Err("解混缓存通道维度不匹配".into());
        }
        if let Some(sources) = &self.source_channels {
            if &unmixed.channels[original_count..] != sources.as_slice() {
                return Err("解混缓存源通道身份不匹配".into());
            }
        }
        if self.is_empty_spectral() {
            return Ok((unmixed.clone(), vec![]));
        }
        let indices = self.output_indices(original_count);
        unmixed.require_channels(&indices)?;
        let Some(residual) = &self.residual_matrix else {
            return Ok((unmixed.clone(), vec![]));
        };
        if self.method == "unmixed" {
            for (r, row) in residual.iter().enumerate() {
                for (c, value) in row.iter().enumerate() {
                    if *value != 0.0
                        && different_pulse_families(
                            &unmixed.channels[indices[r]].name,
                            &unmixed.channels[indices[c]].name,
                        )
                    {
                        return Err(
                            "Residual compensation cannot cross height and area spectral bases"
                                .into(),
                        );
                    }
                }
            }
        }
        if self.method == "unmixed"
            && residual.iter().enumerate().all(|(i, row)| {
                row.iter()
                    .enumerate()
                    .all(|(j, value)| *value == if i == j { 1.0 } else { 0.0 })
            })
        {
            // An explicit identity residual is also a bit-preserving no-op;
            // a numerical solve would erase signed zero in stored dye values.
            return Ok((unmixed.clone(), vec![]));
        }
        let columns: Vec<_> = indices
            .iter()
            .map(|i| unmixed.columns[*i].clone())
            .collect();
        // Float32 pre-residual events, including negative values, feed this second solve.
        let result = self.solve_residual(&columns, residual)?;
        let mut working = unmixed.clone();
        for (row, (index, column)) in indices.iter().zip(result.columns).enumerate() {
            // An identity equation in the residual system fixes this source to
            // its stored input exactly, even when other rows require a solve.
            // Preserve signed zero and original f32 bits for unaffected dyes.
            let unchanged = self.method == "unmixed"
                && residual[row]
                    .iter()
                    .enumerate()
                    .all(|(j, value)| *value == if row == j { 1.0 } else { 0.0 });
            if !unchanged {
                working.columns[*index] = column;
            }
        }
        working.metadata.insert(
            "FLOWFORGE_PROCESSING".into(),
            format!("{}+residual; source columns immutable", self.method),
        );
        Ok((
            working,
            result
                .diagnostics
                .warnings
                .into_iter()
                .map(|w| format!("residual: {w}"))
                .collect(),
        ))
    }
    pub fn quick_update(
        current: Option<&Self>,
        original: &Dataset,
        request: &QuickCompensation,
    ) -> Result<Self, String> {
        let state = Self::quick_candidate(current, original, request, false)?;
        state.validate(original.channels.len())?;
        Ok(state)
    }
    /// Builds a structurally checked candidate. Callers must validate its solve
    /// before exposing it. Interactive retry can step just past slider bounds.
    pub(crate) fn quick_candidate(
        current: Option<&Self>,
        original: &Dataset,
        request: &QuickCompensation,
        interactive: bool,
    ) -> Result<Self, String> {
        if let Some(model) = current {
            model.validate(original.channels.len())?;
            if model.supports_residual() {
                if request.source == request.target
                    || !request.percent.is_finite()
                    || !(if interactive {
                        -100.0..=100.0
                    } else {
                        -99.0..=99.0
                    })
                    .contains(&request.percent)
                {
                    return Err("光谱残余补偿须使用不同源通道，百分比为-99至99".into());
                }
                let indices = model.output_indices(original.channels.len());
                let source = indices
                    .iter()
                    .position(|i| *i == request.source)
                    .ok_or("源轴不是当前解混输出")?;
                let target = indices
                    .iter()
                    .position(|i| *i == request.target)
                    .ok_or("目标轴不是当前解混输出")?;
                if model.method == "unmixed"
                    && different_pulse_families(
                        &original.channels[request.source].name,
                        &original.channels[request.target].name,
                    )
                {
                    return Err(
                        "Residual compensation cannot cross height and area spectral bases".into(),
                    );
                }
                if !model.residual_full_matrix
                    && model.spectral_bases.as_ref().is_some_and(|groups| {
                        !groups.iter().any(|g| {
                            g.source_indices.contains(&source) && g.source_indices.contains(&target)
                        })
                    })
                {
                    return Err(
                        "Residual compensation cannot cross height and area spectral bases".into(),
                    );
                }
                let mut state = model.clone();
                let matrix = state.residual_matrix.get_or_insert_with(|| {
                    (0..indices.len())
                        .map(|i| {
                            (0..indices.len())
                                .map(|j| if i == j { 1.0 } else { 0.0 })
                                .collect()
                        })
                        .collect()
                });
                matrix[target][source] = request.percent / 100.0;
                return Ok(state);
            }
        }
        if request.source == request.target
            || request.source >= original.channels.len()
            || request.target >= original.channels.len()
        {
            return Err("快速补偿须选择两个不同的有效通道".into());
        }
        if !request.percent.is_finite()
            || !(if interactive {
                -0.1..=800.1
            } else {
                0.0..=800.0
            })
            .contains(&request.percent)
        {
            return Err("快速补偿百分比须在0至800之间".into());
        }
        for index in [request.source, request.target] {
            let name = original.channels[index].name.to_ascii_uppercase();
            if name.starts_with("FSC")
                || name.starts_with("SSC")
                || name == "TIME"
                || name.starts_with("TIME-")
            {
                return Err("快速补偿不能用于散射或时间通道".into());
            }
        }
        let mut state = current.cloned().unwrap_or_else(|| Self {
            channels: vec![request.source, request.target],
            matrix: vec![vec![1.0, 0.0], vec![0.0, 1.0]],
            method: "compensation".into(),
            weights: None,
            event_weight_models: None,
            source_channels: None,
            spectral_background: None,
            residual_matrix: None,
            residual_full_matrix: false,
            spectral_bases: None,
        });
        if state.method != "compensation" {
            return Err("快速补偿仅支持传统补偿；LS/WLS不可转换".into());
        }
        state.validate(original.channels.len())?;
        for channel in [request.source, request.target] {
            if !state.channels.contains(&channel) {
                let n = state.channels.len();
                state.channels.push(channel);
                for row in &mut state.matrix {
                    row.push(0.0);
                }
                let mut row = vec![0.0; n + 1];
                row[n] = 1.0;
                state.matrix.push(row);
                if let Some(weights) = &mut state.weights {
                    weights.push(1.0);
                }
            }
        }
        let source = state
            .channels
            .iter()
            .position(|i| *i == request.source)
            .ok_or("源通道不在当前补偿模型中")?;
        let target = state
            .channels
            .iter()
            .position(|i| *i == request.target)
            .ok_or("目标通道不在当前补偿模型中")?;
        state.matrix[target][source] = request.percent / 100.0;
        Ok(state)
    }
}

fn different_pulse_families(a: &str, b: &str) -> bool {
    (a.ends_with("-H") && b.ends_with("-A")) || (a.ends_with("-A") && b.ends_with("-H"))
}
