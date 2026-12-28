//! A sample-local bivariate editor: three display matrices, one accepted gate
//! population, and no scientific mutation before explicit Apply.
use crate::{
    bivariate_view::{AxisViews, BiVariateView, GateOverride},
    compensation::CompensationState,
    compensation_session::CompensationSnapshot,
    numerics::Transform,
    plots::PlotState,
    session::{PlotSettings, Sample, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[path = "bivariate_matrix_action.rs"]
mod matrix_actions;

#[path = "bivariate_window.rs"]
mod window;

#[derive(Clone, Serialize)]
struct Axis {
    index: usize,
    matrix_index: Option<usize>,
    name: String,
    label: String,
    family: &'static str,
    is_af: bool,
    always_visible: bool,
    visible: bool,
}
// The plot grid does not have a compensation model. A grid baseline can
// never be submitted as an editing baseline, even for an uncompensated file.
struct GridContext {
    axes: Vec<Axis>,
    spectral: bool,
    base: String,
    editor: Option<Context>,
}
struct Context {
    model: CompensationState,
    matrix: Vec<Vec<f64>>,
    axes: Vec<Axis>,
    editable: Vec<Vec<bool>>,
    clearable: Vec<Vec<bool>>,
    base: String,
    spectral: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    sample_id: String,
    #[serde(default)]
    plots_only: bool,
    #[serde(default)]
    gate_override: Option<GateOverride>,
    #[serde(default)]
    lazy_axes: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Apply {
    sample_id: String,
    base: String,
    matrix: Vec<Vec<f64>>,
    #[serde(default)]
    view: Option<BiVariateView>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QuickEdit {
    sample_id: String,
    base: String,
    matrix: Vec<Vec<f64>>,
    source: usize,
    target: usize,
    percent: f64,
    #[serde(default)]
    finalize_pulses: bool,
    #[serde(default)]
    finalize_only: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NumericEdit {
    sample_id: String,
    base: String,
    matrix: Vec<Vec<f64>>,
    source: usize,
    target: usize,
    percent: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SaveView {
    sample_id: String,
    base: String,
    view: BiVariateView,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Editing,
    PreEditing,
    Blank,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    x: usize,
    y: usize,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BelowZeroAxis {
    index: usize,
    maximum: f64,
    #[serde(default)]
    minimum: Option<f64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    sample_id: String,
    #[serde(default)]
    plots_only: bool,
    base: String,
    matrix: Vec<Vec<f64>>,
    mode: Mode,
    gate_id: Option<String>,
    panels: Vec<Pair>,
    #[serde(default)]
    diagonal_histograms: bool,
    max_events: usize,
    x_transform: Transform,
    y_transform: Transform,
    #[serde(default)]
    plot_type: Option<String>,
    #[serde(default = "crate::contour::default_percent")]
    contour_percent: u8,
    #[serde(default)]
    axis_views: AxisViews,
    #[serde(default)]
    auto_scale_axes: Vec<usize>,
    #[serde(default)]
    below_zero_axes: Vec<BelowZeroAxis>,
    #[serde(default)]
    resolve_axes: bool,
    #[serde(default)]
    initialize_axes: Option<Vec<usize>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreatePanel {
    x: usize,
    y: usize,
    #[serde(default)]
    axis_ranges: crate::axis_ranges::AxisRanges,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreatePlots {
    sample_id: String,
    #[serde(default)]
    plots_only: bool,
    base: String,
    matrix: Vec<Vec<f64>>,
    gate_id: Option<String>,
    panels: Vec<CreatePanel>,
    #[serde(default)]
    diagonal_histograms: bool,
    x_transform: Transform,
    y_transform: Transform,
    kind: String,
    #[serde(default = "crate::contour::default_percent")]
    contour_percent: u8,
    #[serde(default)]
    view: Option<BiVariateView>,
}
fn identity(n: usize) -> Vec<Vec<f64>> {
    (0..n)
        .map(|i| (0..n).map(|j| if i == j { 1. } else { 0. }).collect())
        .collect()
}
fn family(name: &str) -> &'static str {
    if name.ends_with("-H") {
        "height"
    } else if name.ends_with("-A") {
        "area"
    } else {
        "other"
    }
}
fn fluorescence(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    !n.starts_with("FSC")
        && !n.starts_with("SSC")
        && n != "TIME"
        && !n.starts_with("TIME-")
        && !n.ends_with("-W")
        && !n.ends_with("-WIDTH")
}
impl Session {
    fn bivariate_sample(&self, id: &str) -> Result<&Sample, String> {
        self.samples
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| "Sample does not exist".into())
    }
    fn grid_context(&self, sample: &Sample, plots_only: bool) -> Result<GridContext, String> {
        if !plots_only {
            let editor = self.bivariate_context(sample)?;
            return Ok(GridContext {
                axes: editor.axes.clone(),
                spectral: editor.spectral,
                base: editor.base.clone(),
                editor: Some(editor),
            });
        }
        let data = sample.data();
        let spectral = sample.is_only_unmixed()
            || sample
                .compensation_state
                .as_ref()
                .is_some_and(|m| m.method != "compensation");
        let member = self.specimen_member(&self.spectral_specimens, &sample.id);
        let axes = data
            .channels
            .iter()
            .enumerate()
            .map(|(index, c)| Axis {
                index,
                name: c.name.clone(),
                label: c.label.clone(),
                family: family(&c.name),
                always_visible: !fluorescence(&c.name),
                visible: sample.native_channel_selectable(index)
                    && !data.unavailable_channels.contains_key(&index),
                is_af: sample
                    .compensation_palette
                    .as_ref()
                    .is_some_and(|p| p.owners.iter().any(|o| o.af.contains(&c.name)))
                    || member.is_some_and(|(g, _)| {
                        g.config.sources.iter().any(|s| {
                            s.source_name == c.name
                                && s.role == crate::spectral_specimen::SourceRole::Af
                        })
                    }),
                matrix_index: None,
            })
            .collect::<Vec<_>>();
        let base = serde_json::to_string(&json!({
            "plots_only":true, "sample":CompensationSnapshot::from_sample(sample),
            "gain":sample.post_gain, "gates":sample.gates, "channels":data.channels,
            "events":data.events(), "axes":axes, "import_basis":sample.fcs_import_basis,
            "unmixed_basis":sample.fcs_unmixed_basis, "spectral_basis":sample.fcs_spectral_basis
        }))
        .map_err(|e| e.to_string())?;
        Ok(GridContext {
            axes,
            spectral,
            base,
            editor: None,
        })
    }

    fn grid_candidate(
        &self,
        sample: &Sample,
        ctx: &GridContext,
        base: &str,
        matrix: &[Vec<f64>],
    ) -> Result<Option<CompensationState>, String> {
        if let Some(editor) = &ctx.editor {
            return self
                .bivariate_candidate(sample, editor, base, matrix)
                .map(Some);
        }
        if base != ctx.base {
            return Err("Bivariate draft is stale; reopen the editor".into());
        }
        if !matrix.is_empty() {
            return Err("Plot-only creation cannot edit a compensation matrix".into());
        }
        Ok(None)
    }

    fn bivariate_context(&self, sample: &Sample) -> Result<Context, String> {
        if sample.is_only_unmixed()
            && (sample.fcs_unmixed_basis.is_none()
                || sample
                    .compensation_state
                    .as_ref()
                    .is_none_or(|m| m.method != "unmixed"))
        {
            return Err(
                "Only-unmixed input requires a supported stored dye basis for residual editing"
                    .into(),
            );
        }
        if sample.legacy_working {
            return Err("Bivariate editing requires an explicit processing model".into());
        }
        let spectral = sample
            .compensation_state
            .as_ref()
            .is_some_and(|m| m.method != "compensation");
        let mut model = if let Some(m) = &sample.compensation_state {
            m.clone()
        } else {
            let channels: Vec<_> = sample
                .base_data()
                .channels
                .iter()
                .enumerate()
                .filter(|(_, c)| fluorescence(&c.name))
                .map(|(i, _)| i)
                .collect();
            if channels.is_empty() {
                return Err("Bivariate editing requires fluorescence channels".into());
            }
            serde_json::from_value(json!({"channels":channels,"matrix":identity(channels.len()),"method":"compensation"})).map_err(|e| e.to_string())?
        };
        // Missing conventional fluorescence axes begin as independent identity
        // rows/columns. Existing matrix ordering and coefficients are retained.
        if !spectral {
            for (index, c) in sample.base_data().channels.iter().enumerate() {
                if fluorescence(&c.name) && !model.channels.contains(&index) {
                    let n = model.channels.len();
                    model.channels.push(index);
                    for row in &mut model.matrix {
                        row.push(0.);
                    }
                    let mut row = vec![0.; n + 1];
                    row[n] = 1.;
                    model.matrix.push(row);
                    if let Some(w) = &mut model.weights {
                        w.push(1.);
                    }
                }
            }
        }
        model.validate(sample.base_data().channels.len())?;
        let indices = if spectral {
            model.output_indices(sample.base_data().channels.len())
        } else {
            model.channels.clone()
        };
        let matrix = if spectral {
            model
                .residual_matrix
                .clone()
                .unwrap_or_else(|| identity(indices.len()))
        } else {
            model.matrix.clone()
        };
        let member = self.specimen_member(&self.spectral_specimens, &sample.id);
        let axis_channels: Vec<_> = if spectral {
            indices
                .iter()
                .copied()
                .zip(model.source_channels.as_deref().unwrap_or(&[]).iter())
                .collect()
        } else {
            sample.base_data().channels.iter().enumerate().collect()
        };
        // Older square spectral models use physical channel identities.
        let axis_channels = if spectral && model.source_channels.is_none() {
            indices
                .iter()
                .map(|i| (*i, &sample.base_data().channels[*i]))
                .collect()
        } else {
            axis_channels
        };
        let axes: Vec<_> = axis_channels
            .iter()
            .map(|(index, c)| {
                let is_af = sample
                    .compensation_palette
                    .as_ref()
                    .is_some_and(|p| p.owners.iter().any(|o| o.af.contains(&c.name)))
                    || member.is_some_and(|(g, _)| {
                        g.config.sources.iter().any(|s| {
                            s.source_name == c.name
                                && s.role == crate::spectral_specimen::SourceRole::Af
                        })
                    });
                Axis {
                    index: *index,
                    matrix_index: indices.iter().position(|i| i == index),
                    name: c.name.clone(),
                    label: c.label.clone(),
                    family: family(&c.name),
                    is_af,
                    always_visible: !spectral && !fluorescence(&c.name),
                    visible: sample.native_channel_selectable(*index),
                }
            })
            .collect();
        let names: Vec<_> = indices
            .iter()
            .map(|i| {
                axes.iter()
                    .find(|a| a.index == *i)
                    .map(|a| a.name.as_str())
                    .ok_or("Bivariate matrix axis is missing")
            })
            .collect::<Result<_, _>>()?;
        let mut editable = vec![vec![false; indices.len()]; indices.len()];
        let mut clearable = editable.clone();
        for i in 0..indices.len() {
            for j in 0..indices.len() {
                let same_basis = model.spectral_bases.as_ref().is_none_or(|v| {
                    v.iter()
                        .any(|b| b.source_indices.contains(&i) && b.source_indices.contains(&j))
                });
                let own = member.is_none_or(|(_, m)| m.own_sources.iter().any(|n| n == names[j]));
                let selected_self = member.is_none_or(|(_, m)| {
                    m.overrides.iter().find(|o| o.source_name == names[j]).is_none_or(|o| {
                        matches!(&o.selection, crate::spectral_specimen::SourceSelection::Control { sample_id } if sample_id == &sample.id)
                    })
                });
                let allowed = i != j
                    && (model.residual_full_matrix
                        || (same_basis && family(names[i]) == family(names[j])))
                    && own
                    && selected_self
                    && (spectral || (fluorescence(names[i]) && fluorescence(names[j])));
                editable[i][j] = allowed
                    && sample.native_channel_selectable(indices[i])
                    && sample.native_channel_selectable(indices[j]);
                clearable[i][j] = allowed;
            }
        }
        // Opaque, serialized metadata avoids JS numeric reserialization changing
        // the baseline. Events are immutable within a loaded session.
        let base = serde_json::to_string(
            &json!({"sample":CompensationSnapshot::from_sample(sample),"gates":sample.gates,
            "channels":sample.base_data().channels,"events":sample.original.events(),"import_basis":sample.fcs_import_basis,"unmixed_basis":sample.fcs_unmixed_basis,"spectral_basis":sample.fcs_spectral_basis,
            "specimen":member.map(|(g,_)|g)}),
        )
        .map_err(|e| e.to_string())?;
        Ok(Context {
            model,
            matrix,
            axes,
            editable,
            clearable,
            base,
            spectral,
        })
    }
    fn bivariate_candidate(
        &self,
        sample: &Sample,
        ctx: &Context,
        base: &str,
        matrix: &[Vec<f64>],
    ) -> Result<CompensationState, String> {
        if base != ctx.base {
            return Err("Bivariate draft is stale; reopen the editor".into());
        }
        let n = ctx.matrix.len();
        if matrix.len() != n || matrix.iter().any(|r| r.len() != n) {
            return Err("Bivariate matrix dimensions do not match the opening axes".into());
        }
        for (i, row) in matrix.iter().enumerate() {
            for (j, value) in row.iter().enumerate() {
                if !value.is_finite() {
                    return Err("Bivariate coefficients must be finite".into());
                }
                if *value != ctx.matrix[i][j] {
                    // Numeric cells remain read-only on the diagonal. Bulk
                    // Clear/Restore may set an ordinary diagonal to identity
                    // or the opening detector getter's exact value.
                    let action_value = ((!ctx.spectral || ctx.model.residual_full_matrix)
                        && (i == j || !(-0.001..=8.001).contains(value)))
                    .then(|| matrix_actions::is_action_value(ctx, sample.base_data(), i, j, *value))
                    .transpose()?
                    .unwrap_or(false);
                    if !ctx.editable[i][j] && !(i == j && action_value) {
                        return Err("Bivariate edit changes a protected coefficient".into());
                    }
                    if !(if ctx.spectral {
                        -1.0..=1.0
                    } else {
                        -0.001..=8.001
                    })
                    .contains(value)
                        && !action_value
                    {
                        return Err("Bivariate coefficient is outside the supported range".into());
                    }
                }
            }
        }
        let mut model = ctx.model.clone();
        if ctx.spectral {
            model.residual_matrix = Some(matrix.to_vec());
        } else {
            model.matrix = matrix.to_vec();
        }
        model.validate(sample.base_data().channels.len())?;
        Ok(model)
    }
    pub(crate) fn bivariate_draft(
        &mut self,
        command: &str,
        mut payload: Value,
    ) -> Result<Value, String> {
        if command == "resolve_bivariate_matrix_clipboard" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Clipboard {
                sample_id: String,
                base: String,
                matrix: Vec<Vec<f64>>,
                paste: crate::matrix_clipboard::Paste,
            }
            let request: Clipboard = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = self.bivariate_sample(&request.sample_id)?;
            let ctx = self.bivariate_context(sample)?;
            let model = self.bivariate_candidate(sample, &ctx, &request.base, &request.matrix)?;
            let result = crate::matrix_clipboard::resolve(
                &model,
                sample.base_data(),
                request.paste,
                &ctx.editable,
            )?;
            let matrix = crate::matrix_clipboard::matrix(&result.model);
            self.bivariate_candidate(sample, &ctx, &request.base, &matrix)?;
            let mut value = serde_json::to_value(result).map_err(|e| e.to_string())?;
            value.as_object_mut().unwrap().remove("model");
            value["matrix"] = json!(matrix);
            return Ok(value);
        }
        if command == "resolve_bivariate_matrix_action" {
            return self.resolve_bivariate_matrix_action(payload);
        }
        if matches!(
            command,
            "resolve_bivariate_matrix_cell" | "resolve_bivariate_matrix_cell_sequence"
        ) {
            let scope = if command == "resolve_bivariate_matrix_cell_sequence" {
                Some(crate::matrix_cell::take_scope(&mut payload)?)
            } else {
                None
            };
            let request: NumericEdit =
                serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = self.bivariate_sample(&request.sample_id)?;
            let ctx = self.bivariate_context(sample)?;
            let baseline =
                self.bivariate_candidate(sample, &ctx, &request.base, &request.matrix)?;
            if !ctx
                .editable
                .get(request.target)
                .and_then(|r| r.get(request.source))
                .copied()
                .unwrap_or(false)
            {
                return Err("Bivariate edit changes a protected coefficient".into());
            }
            let indices = if ctx.spectral {
                baseline.output_indices(sample.base_data().channels.len())
            } else {
                baseline.channels.clone()
            };
            if let Some(scope) = scope {
                let source = indices[request.source];
                let target = indices[request.target];
                for (source, target) in crate::matrix_cell::sequence_pairs(
                    &baseline,
                    sample.base_data(),
                    source,
                    target,
                    request.percent,
                    scope,
                )? {
                    let source = indices.iter().position(|i| *i == source).unwrap();
                    let target = indices.iter().position(|i| *i == target).unwrap();
                    if !ctx.editable[target][source] {
                        return Err("Bivariate edit changes a protected coefficient".into());
                    }
                }
                let result = crate::matrix_cell::resolve_sequence(
                    &baseline,
                    sample.base_data(),
                    source,
                    target,
                    request.percent,
                    scope,
                )?;
                let matrix = if ctx.spectral {
                    result.model.residual_matrix.as_ref().unwrap()
                } else {
                    &result.model.matrix
                };
                self.bivariate_candidate(sample, &ctx, &request.base, matrix)?;
                return Ok(
                    json!({"matrix":matrix,"failures":result.failures,"attempted":result.attempted,"applied":result.applied}),
                );
            }
            let model = crate::matrix_cell::resolve(
                &baseline,
                sample.base_data(),
                indices[request.source],
                indices[request.target],
                request.percent,
            )?;
            let matrix = if ctx.spectral {
                model.residual_matrix.as_ref().unwrap()
            } else {
                &model.matrix
            };
            self.bivariate_candidate(sample, &ctx, &request.base, matrix)?;
            return Ok(json!({"matrix":matrix,"percent":request.percent}));
        }
        if command == "resolve_bivariate_quick" {
            let request: QuickEdit = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = self.bivariate_sample(&request.sample_id)?;
            let ctx = self.bivariate_context(sample)?;
            let baseline =
                self.bivariate_candidate(sample, &ctx, &request.base, &request.matrix)?;
            if !ctx
                .editable
                .get(request.target)
                .and_then(|row| row.get(request.source))
                .copied()
                .unwrap_or(false)
            {
                return Err("Bivariate edit changes a protected coefficient".into());
            }
            let indices = if ctx.spectral {
                baseline.output_indices(sample.base_data().channels.len())
            } else {
                baseline.channels.clone()
            };
            let quick = crate::compensation::QuickCompensation {
                source: indices[request.source],
                target: indices[request.target],
                percent: request.percent,
            };
            let interaction = crate::quick_retry::Interaction {
                previous_percent: request.matrix[request.target][request.source] * 100.0,
                expected_model: Some(baseline.clone()),
            };
            let (model, resolution) = if request.finalize_only {
                if !request.finalize_pulses || request.percent != interaction.previous_percent {
                    return Err(
                        "Quick pulse finalization must use the current accepted draft coefficient"
                            .into(),
                    );
                }
                (
                    baseline,
                    crate::quick_retry::Resolution {
                        requested_percent: request.percent,
                        percent: request.percent,
                        retried: false,
                        operator_changed: (!ctx.spectral).then_some(false),
                    },
                )
            } else {
                crate::quick_retry::resolve(
                    Some(&baseline),
                    sample.base_data(),
                    &quick,
                    Some(&interaction),
                )?
            };
            let model = if request.finalize_pulses
                && (request.finalize_only
                    || resolution
                        .operator_changed
                        .unwrap_or(resolution.percent != interaction.previous_percent))
            {
                crate::quick_pulse::finalize(model, sample.base_data(), quick.source, quick.target)?
            } else {
                model
            };
            let matrix = if ctx.spectral {
                model.residual_matrix.as_ref().unwrap()
            } else {
                &model.matrix
            };
            // The same permission/range validation also runs during Apply.
            self.bivariate_candidate(sample, &ctx, &request.base, matrix)?;
            let mut result = serde_json::to_value(resolution).map_err(|e| e.to_string())?;
            result["matrix"] = json!(matrix);
            return Ok(result);
        }
        if command == "create_bivariate_plots" {
            return self.create_bivariate_plots(payload);
        }
        if command == "save_bivariate_view" {
            let request: SaveView = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            request.view.validate()?;
            let sample = self.bivariate_sample(&request.sample_id)?;
            if self.bivariate_context(sample)?.base != request.base {
                return Err("Bivariate draft is stale; reopen the editor".into());
            }
            let result = serde_json::to_value(&request.view).map_err(|e| e.to_string())?;
            if !request.view.axes.is_empty() {
                self.samples
                    .iter_mut()
                    .find(|s| s.id == request.sample_id)
                    .unwrap()
                    .bivariate_view = Some(request.view);
            }
            return Ok(result);
        }
        if command == "open_bivariate_draft" {
            let request: Open = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            let sample = self.bivariate_sample(&request.sample_id)?;
            let ctx = self.grid_context(sample, request.plots_only)?;
            let axes: Vec<_> = ctx
                .axes
                .iter()
                .map(|axis| {
                    (
                        axis.index,
                        axis.name.clone(),
                        (ctx.spectral && !request.plots_only) || fluorescence(&axis.name),
                    )
                })
                .collect();
            let view = crate::bivariate_view::resolve(
                sample,
                if request.lazy_axes { &[] } else { &axes },
                self.bivariate_settings
                    .as_ref()
                    .map_or(50_000, |s| s.max_events),
                request.gate_override.as_ref(),
            )?;
            let (matrix, editable, clearable) = ctx
                .editor
                .map(|v| (v.matrix, v.editable, v.clearable))
                .unwrap_or_default();
            let mut result = json!({
                "sample_id":sample.id,"name":sample.original.name,"base":ctx.base,
                "spectral":ctx.spectral,"matrix":matrix,"axes":ctx.axes,
                "editable":editable,"clearable":clearable,"view":view
            });
            // Older compute servers validate by the first matching label. The
            // browser enables repeated labels only when this draft supports IDs.
            if request.plots_only {
                result["create_by_gate_id"] = json!(true);
            }
            return Ok(result);
        }
        if command == "apply_bivariate_draft" {
            let request: Apply = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            if let Some(view) = &request.view {
                view.validate()?;
            }
            let sample = self.bivariate_sample(&request.sample_id)?;
            let ctx = self.bivariate_context(sample)?;
            let model = self.bivariate_candidate(sample, &ctx, &request.base, &request.matrix)?;
            if request.matrix != ctx.matrix {
                let previous = self.active_id.clone();
                self.active_id = Some(request.sample_id.clone());
                let result = self.commit_compensation_model(Some(model));
                self.active_id = previous;
                result?;
            }
            if let Some(view) = request.view.filter(|v| !v.axes.is_empty()) {
                self.samples
                    .iter_mut()
                    .find(|s| s.id == request.sample_id)
                    .unwrap()
                    .bivariate_view = Some(view);
            }
            return self.view();
        }
        let request: Preview = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if !matches!(
            request.plot_type.as_deref().unwrap_or("scatter"),
            "scatter" | "density" | "contour"
        ) {
            return Err("Bivariate preview requires scatter, density or contour plots".into());
        }
        crate::contour::validate_percent(request.contour_percent)?;
        crate::bivariate_view::validate_axes(&request.axis_views)?;
        let auto_scale = command == "autoscale_bivariate_axes";
        let below_zero = command == "autobelowzero_bivariate_axes";
        if request.max_events > crate::model::MAX_VALUES
            || (!auto_scale && !below_zero && !request.resolve_axes && request.panels.is_empty())
            || request.panels.len() > 64
        {
            return Err("Bivariate preview requires 1 to 64 panels and 0 to 100000000 events".into());
        }
        if auto_scale {
            if request.auto_scale_axes.is_empty()
                || request.auto_scale_axes.len() > 4096
                || request.auto_scale_axes.iter().collect::<HashSet<_>>().len()
                    != request.auto_scale_axes.len()
            {
                return Err("Bivariate autoscale requires distinct parameter axes".into());
            }
        } else if !request.auto_scale_axes.is_empty() {
            return Err("Use the explicit bivariate autoscale command".into());
        }
        if below_zero {
            if request.below_zero_axes.is_empty()
                || request.below_zero_axes.len() > 4096
                || request
                    .below_zero_axes
                    .iter()
                    .map(|axis| axis.index)
                    .collect::<HashSet<_>>()
                    .len()
                    != request.below_zero_axes.len()
                || request
                    .below_zero_axes
                    .iter()
                    .any(|axis| !axis.maximum.is_finite())
            {
                return Err(
                    "Auto Below Zero requires distinct axes and finite displayed maxima".into(),
                );
            }
        } else if !request.below_zero_axes.is_empty() {
            return Err("Use the explicit bivariate Auto Below Zero command".into());
        }
        let sample = self.bivariate_sample(&request.sample_id)?;
        let ctx = self.grid_context(sample, request.plots_only)?;
        if let Some(domain) = &request.initialize_axes {
            if !request.resolve_axes {
                return Err("Bivariate initialization domain requires lazy axis resolution".into());
            }
            if (domain.len() == 1 && !request.diagonal_histograms)
                || domain.len() > 4096
                || domain.iter().collect::<HashSet<_>>().len() != domain.len()
            {
                return Err(
                    "Bivariate initialization domain requires distinct paired parameters".into(),
                );
            }
            if domain
                .iter()
                .any(|index| !ctx.axes.iter().any(|a| a.index == *index && a.visible))
            {
                return Err("Bivariate initialization axis is outside the display domain".into());
            }
            if request
                .panels
                .iter()
                .any(|p| !domain.contains(&p.x) || !domain.contains(&p.y))
            {
                return Err(
                    "Bivariate initialization domain must include every preview axis".into(),
                );
            }
        }
        let candidate = self.grid_candidate(sample, &ctx, &request.base, &request.matrix)?;
        for index in &request.auto_scale_axes {
            let axis = ctx
                .axes
                .iter()
                .find(|axis| axis.index == *index && axis.visible)
                .ok_or("Bivariate autoscale axis is outside the display domain")?;
            if !request.axis_views.contains_key(&axis.name) {
                return Err("Bivariate autoscale requires the current parameter view".into());
            }
        }
        for target in &request.below_zero_axes {
            let axis = ctx
                .axes
                .iter()
                .find(|axis| axis.index == target.index && axis.visible)
                .ok_or("Auto Below Zero axis is outside the display domain")?;
            let view = request
                .axis_views
                .get(&axis.name)
                .ok_or("Auto Below Zero requires the current parameter view")?;
            if !matches!(view.transform, Transform::Logicle { .. }) {
                return Err(
                    "Auto Below Zero requires Logicle for every requested parameter".into(),
                );
            }
            if view.range.is_some_and(|range| range[1] != target.maximum) {
                return Err(
                    "Auto Below Zero maximum disagrees with the current parameter view".into(),
                );
            }
            if target
                .minimum
                .is_some_and(|minimum| !minimum.is_finite() || minimum >= target.maximum)
                || view.range.is_none() && target.minimum.is_none()
                || view
                    .range
                    .is_some_and(|range| target.minimum.is_some_and(|minimum| minimum != range[0]))
            {
                return Err("Auto Below Zero requires valid current displayed bounds".into());
            }
        }
        for pair in &request.panels {
            if !ctx.axes.iter().any(|a| a.index == pair.x && a.visible)
                || !ctx.axes.iter().any(|a| a.index == pair.y && a.visible)
            {
                return Err("Bivariate preview axes are not in the sample's display domain".into());
            }
        }
        request.x_transform.prepare()?;
        request.y_transform.prepare()?;
        let masks = sample.masks()?;
        let population = if let Some(id) = &request.gate_id {
            let i = sample
                .gates
                .iter()
                .position(|g| &g.id == id)
                .ok_or("Bivariate population gate does not exist")?;
            Some(masks[i].as_slice()?)
        } else {
            None
        };
        let total = population.map_or(sample.original.events(), |p| {
            p.iter().filter(|v| **v).count()
        });
        let indices = window::Tail::new(total, population, request.max_events);
        let needed = window::parameters(&request, &ctx);
        let working = if let (Some(editor), Some(candidate)) = (&ctx.editor, candidate) {
            let model = match request.mode {
                Mode::Editing => candidate,
                Mode::PreEditing => editor.model.clone(),
                Mode::Blank => {
                    let mut blank = editor.model.clone();
                    if ctx.spectral {
                        blank.residual_matrix = None;
                    } else {
                        blank.matrix = identity(blank.channels.len());
                    }
                    blank
                }
            };
            std::borrow::Cow::Owned(indices.process(sample.base_data(), &needed, |block| {
                let (mut working, _) = model.apply(block)?;
                if let Some(full) = sample.native_residual_state() {
                    full.finalize_data(&mut working, sample.base_data().channels.len())?;
                }
                Ok(working)
            })?)
        } else {
            // Preview the very same measurements as a normal workspace plot:
            // preserve post-gain and prior unmixing, and do not refit anything.
            match request.mode {
                Mode::PreEditing => indices.direct(sample.data(), &needed),
                Mode::Blank
                    if !ctx.spectral
                        && sample.base_data().channels.len() == sample.data().channels.len() =>
                {
                    indices.direct(sample.base_data(), &needed)
                }
                _ => return Err("Unsupported plot-only preview mode".into()),
            }
        };
        if below_zero {
            let mut views = request.axis_views;
            let mut updated = Vec::new();
            let mut unavailable = Vec::new();
            let mut reasons = std::collections::BTreeMap::new();
            let gate_name = request
                .gate_id
                .as_ref()
                .and_then(|id| sample.gates.iter().find(|g| &g.id == id))
                .map(|g| g.name.clone());
            for target in request.below_zero_axes {
                let axis = ctx
                    .axes
                    .iter()
                    .find(|axis| axis.index == target.index && axis.visible)
                    .unwrap();
                match crate::bivariate_view::auto_below_zero_axis(
                    &views[&axis.name],
                    &working,
                    target.index,
                    (ctx.spectral && !request.plots_only) || fluorescence(&axis.name),
                    target.minimum,
                    target.maximum,
                    gate_name.clone(),
                ) {
                    Ok(value) => {
                        views.insert(axis.name.clone(), value);
                        updated.push(axis.name.clone());
                    }
                    Err(reason) => {
                        unavailable.push(axis.name.clone());
                        reasons.insert(axis.name.clone(), reason);
                    }
                }
            }
            return Ok(
                json!({"sample_id":sample.id,"mode":request.mode,"axis_views":views,
                "updated_parameters":updated,"unavailable_parameters":unavailable,"unavailable_reasons":reasons,
                "population_total":total,"sample_total":sample.original.events(),"preview_events":indices.len()}),
            );
        }
        if auto_scale {
            let mut views = request.axis_views;
            let mut updated = Vec::new();
            let mut unavailable = Vec::new();
            let mut reasons = std::collections::BTreeMap::new();
            for index in request.auto_scale_axes {
                let axis = ctx.axes.iter().find(|axis| axis.index == index).unwrap();
                let low = if ctx.spectral {
                    10.
                } else {
                    crate::axis_minima::log_low_range(sample.base_data(), index)
                };
                match crate::bivariate_view::auto_scale_axis(
                    &views[&axis.name],
                    &working,
                    index,
                    &axis.name,
                    (ctx.spectral && !request.plots_only) || fluorescence(&axis.name),
                    low,
                ) {
                    Ok(value) => {
                        views.insert(axis.name.clone(), value);
                        updated.push(axis.name.clone());
                    }
                    Err(reason) => {
                        unavailable.push(axis.name.clone());
                        reasons.insert(axis.name.clone(), reason);
                    }
                }
            }
            return Ok(
                json!({"sample_id":sample.id,"mode":request.mode,"axis_views":views,
                "updated_parameters":updated,"unavailable_parameters":unavailable,"unavailable_reasons":reasons,
                "population_total":total,"sample_total":sample.original.events(),"preview_events":indices.len()}),
            );
        }
        let mut axis_views = request.axis_views;
        if request.resolve_axes {
            let mut seen = HashSet::new();
            let endpoints: Vec<_> = request
                .initialize_axes
                .unwrap_or_else(|| request.panels.iter().flat_map(|p| [p.x, p.y]).collect());
            let axes: Vec<_> = endpoints
                .into_iter()
                .filter(|index| seen.insert(*index))
                .map(|index| {
                    let axis = ctx.axes.iter().find(|axis| axis.index == index).unwrap();
                    (
                        index,
                        axis.name.clone(),
                        (ctx.spectral && !request.plots_only) || fluorescence(&axis.name),
                    )
                })
                .collect();
            crate::bivariate_view::materialize_axes(
                sample,
                &axes,
                &working,
                None,
                &mut axis_views,
            )?;
        }
        let mut panels = Vec::new();
        let mut raster = window::Raster::default();
        let budget = if request.panels.is_empty() {
            0
        } else {
            (80_000 / request.panels.len()).min(50_000)
        };
        for (i, pair) in request.panels.iter().enumerate() {
            let mut plot = PlotState::new(
                format!("bivariate-{i}"),
                String::new(),
                PlotSettings {
                    x: pair.x,
                    y: pair.y,
                    x_transform: request.x_transform.clone(),
                    y_transform: request.y_transform.clone(),
                    max_points: request.max_events.clamp(100, 50_000),
                },
                i,
            );
            let x_name = &ctx
                .axes
                .iter()
                .find(|a| a.index == pair.x && a.visible)
                .unwrap()
                .name;
            let y_name = &ctx
                .axes
                .iter()
                .find(|a| a.index == pair.y && a.visible)
                .unwrap()
                .name;
            plot.kind = request
                .plot_type
                .clone()
                .unwrap_or_else(|| "scatter".into());
            plot.contour_percent = request.contour_percent;
            if request.diagonal_histograms && pair.x == pair.y {
                plot.kind = "histogram".into();
                plot.settings.y_transform = Transform::Linear;
                if let Some(axis) = axis_views.get(x_name) {
                    axis.apply_x(&mut plot);
                }
            } else {
                crate::bivariate_view::apply_axes(&mut plot, &axis_views, x_name, y_name);
            }
            let mut data = crate::plots::render_window_plot(&working, sample, &plot, budget, &|i| {
                indices.row(i)
            })?;
            if matches!(plot.kind.as_str(), "scatter" | "density")
                && indices.len() > budget && data["available"] == true
            {
                data["event_grid"] = raster.grid(&working, &plot.settings, &data)?;
            }
            let mapped = if plot.kind == "histogram" {
                Vec::new()
            } else {
                data["indices"]
                    .as_array()
                    .ok_or("Bivariate preview indices missing")?
                    .iter()
                    .map(|v| indices.row(v.as_u64().unwrap() as usize))
                    .collect()
            };
            data["indices"] = json!(mapped);
            data["preview"] = json!(true);
            data["bounds_is_preview"] = json!(true);
            data["population_total"] = json!(total);
            data["population_total_is_preview"] = json!(false);
            data["total"] = json!(sample.original.events());
            data["sample_total"] = json!(sample.original.events());
            panels.push(json!({"x":pair.x,"y":pair.y,"data":data}));
        }
        let mut result = json!({"sample_id":sample.id,"mode":request.mode,"panels":panels,"population_total":total,"sample_total":sample.original.events(),"preview_events":indices.len()});
        if request.resolve_axes {
            result["axis_views"] = json!(axis_views);
        }
        Ok(result)
    }

    fn create_bivariate_plots(&mut self, payload: Value) -> Result<Value, String> {
        let request: CreatePlots = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if let Some(view) = &request.view {
            view.validate()?;
        }
        let index = self
            .samples
            .iter()
            .position(|s| s.id == request.sample_id)
            .ok_or("Sample does not exist")?;
        let sample = &self.samples[index];
        let ctx = self.grid_context(sample, request.plots_only)?;
        let model = self.grid_candidate(sample, &ctx, &request.base, &request.matrix)?;
        let population = request
            .gate_id
            .as_ref()
            .map(|id| {
                sample
                    .gates
                    .iter()
                    .position(|g| &g.id == id)
                    .ok_or("Bivariate population gate does not exist")
            })
            .transpose()?;
        if let Some(view) = &request.view {
            // Plot-only grids persist an exact sample-local ID in the browser.
            // Check the label on that gate, including the ungated case. The
            // compensation editor still persists a name-only view in the sample.
            let selected_name = population.map(|i| &sample.gates[i].name);
            if selected_name != view.gate_name.as_ref()
                || (!request.plots_only
                    && population.is_some_and(|i| {
                        sample.gates[..i]
                            .iter()
                            .any(|g| g.name == sample.gates[i].name)
                    }))
            {
                return Err("Bivariate saved population disagrees with created plots".into());
            }
        }
        if request.panels.is_empty()
            || request.panels.len() > 256
            || sample.plots.len() + request.panels.len() > 256
        {
            return Err(
                "Bivariate creation requires selected plots within the 256-plot sample limit"
                    .into(),
            );
        }
        if !matches!(request.kind.as_str(), "scatter" | "density" | "contour") {
            return Err("Bivariate creation requires scatter, density or contour plots".into());
        }
        crate::contour::validate_percent(request.contour_percent)?;
        if let Some(gate) = population {
            sample.masks()?[gate].as_slice()?;
        }
        let mut pairs = HashSet::new();
        let mut reserved_ids = HashSet::new();
        let mut names: HashSet<_> = sample.plots.iter().map(|p| p.name.clone()).collect();
        let mut next_id = self.next_id;
        let mut next_name = 1usize;
        let mut additions = Vec::with_capacity(request.panels.len());
        for pair in &request.panels {
            let histogram = request.diagonal_histograms && pair.x == pair.y;
            if (!histogram && pair.x == pair.y) || !pairs.insert((pair.x, pair.y)) {
                return Err("Bivariate creation requires distinct unique parameter pairs".into());
            }
            if !ctx.axes.iter().any(|a| a.index == pair.x && a.visible)
                || !ctx.axes.iter().any(|a| a.index == pair.y && a.visible)
            {
                return Err("Bivariate preview axes are not in the sample's display domain".into());
            }
            sample.data().require_channels(&[pair.x, pair.y])?;
            // Reserve identities locally. A failed preflight or compensation
            // transaction must not consume IDs or leave a partial plot batch.
            let id = loop {
                next_id = next_id.wrapping_add(1);
                let id = format!("p{next_id}");
                if !self.identity_in_use(&id) && reserved_ids.insert(id.clone()) {
                    break id;
                }
            };
            let name = loop {
                let name = format!("Plot {next_name}");
                next_name += 1;
                if names.insert(name.clone()) {
                    break name;
                }
            };
            let mut plot = PlotState::new(
                id,
                name,
                PlotSettings {
                    x: pair.x,
                    y: pair.y,
                    x_transform: request.x_transform.clone(),
                    y_transform: request.y_transform.clone(),
                    // Authoring ends preview-tail semantics. Use the existing
                    // workspace drawing default, with full population counts.
                    max_points: PlotSettings::default().max_points,
                },
                sample.plots.len() + additions.len(),
            );
            if histogram {
                if pair.axis_ranges.y.is_some() {
                    return Err("Diagonal histograms require an automatic count axis".into());
                }
                plot.kind = "histogram".into();
                plot.settings.y_transform = Transform::Linear;
            } else {
                plot.kind = request.kind.clone();
            }
            plot.contour_percent = request.contour_percent;
            plot.population_gate_id = request.gate_id.clone();
            if let Some(view) = &request.view {
                let x_name = &ctx
                    .axes
                    .iter()
                    .find(|a| a.index == pair.x && a.visible)
                    .unwrap()
                    .name;
                let y_name = &ctx
                    .axes
                    .iter()
                    .find(|a| a.index == pair.y && a.visible)
                    .unwrap()
                    .name;
                // A diagonal represents a channel and its frequency, never a
                // second measurement. Share only the channel's X settings.
                if histogram {
                    if let Some(axis) = view.axes.get(x_name) {
                        axis.apply_x(&mut plot);
                    }
                } else {
                    crate::bivariate_view::apply_axes(&mut plot, &view.axes, x_name, y_name);
                }
            }
            // Creation freezes each accepted preview viewport, while copying
            // that parameter's transform and Logicle provenance separately.
            plot.axis_ranges.x = pair.axis_ranges.x.or(plot.axis_ranges.x);
            plot.axis_ranges.y = pair.axis_ranges.y.or(plot.axis_ranges.y);
            additions.push(plot);
        }
        let mut planned = sample.plots.clone();
        planned.extend(additions.iter().cloned());
        let active = additions.last().map(|p| p.id.clone());
        crate::plots::validate_metadata(sample.data(), &sample.gates, &planned, active.as_deref())?;

        let synchronize =
            !request.plots_only && self.emission_axis_preferences.reuse_across_populations;
        let commit = |session: &mut Self| -> Result<Value, String> {
            if let Some(model) = model.filter(|_| {
                ctx.editor
                    .as_ref()
                    .is_some_and(|editor| request.matrix != editor.matrix)
            }) {
                let previous = session.active_id.clone();
                session.active_id = Some(request.sample_id.clone());
                let applied = session.commit_compensation_model(Some(model));
                session.active_id = previous;
                applied?;
            }
            // Apply has its own history. Undoing creation restores the existing
            // plots and gates to their post-Apply state, including synchronized axes.
            let before = crate::edit_history::EditSnapshot::capture(&session.samples[index]);
            let mut plots = session.samples[index].plots.clone();
            let mut gates = session.samples[index].gates.clone();
            for plot in additions {
                // Insert and push in selection order. Later sources must keep
                // their accepted preview axes until their own insertion; they
                // must not receive earlier pushes before they exist.
                plots.push(plot.clone());
                if synchronize {
                    crate::plots::synchronize_dynamic(&mut gates, &plots)?;
                    crate::plots::synchronize_axis_transforms(
                        &mut gates,
                        &mut plots,
                        &plot,
                        session.samples[index].data(),
                        true,
                    )?;
                }
            }
            if !request.plots_only {
                crate::plots::synchronize_dynamic(&mut gates, &plots)?;
            }
            crate::plots::validate_metadata(
                session.samples[index].data(),
                &gates,
                &plots,
                active.as_deref(),
            )?;
            session.next_id = next_id;
            let sample = &mut session.samples[index];
            if let Some(view) = request
                .view
                .filter(|v| !request.plots_only && !v.axes.is_empty())
            {
                sample.bivariate_view = Some(view);
            }
            sample.plots = plots;
            sample.gates = gates;
            sample.active_plot_id = active;
            sample.sync_active_plot_aliases();
            // Reexpressed gates can be inputs to control axes and shared
            // automatic models. Use the ordinary plot-edit dependency pipeline;
            // a resulting model change can also refresh control plot axes.
            if synchronize {
                session.refresh_auto_after_metadata(&before)?;
            }
            session.select_edit_sample(Some(request.sample_id));
            session.record_edit(before, "create_bivariate_plots", false);
            session.view()
        };
        // Axis/gate mapping and downstream fits can fail AFTER Apply. Stage
        // the complete operation so failed creation cannot commit a matrix,
        // shared recipients, view memory, IDs or either history on its own.
        // This currently clones the in-memory session (including event arrays);
        // a future chunk store should replace this with revision staging.
        let mut candidate = self.clone();
        let result = commit(&mut candidate)?;
        *self = candidate;
        Ok(result)
    }
}
