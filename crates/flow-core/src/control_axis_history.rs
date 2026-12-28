//! Scoped replay of automatic axis changes within a compensation transaction.
//! No events, names, visibility, plot order or selection are restored here.
use crate::{
    model::Dataset,
    plots::{self, EllipseAxisOrder, PlotState},
    session::{Gate, GeometricGate, Sample},
};
use std::collections::BTreeSet;

#[derive(Clone, Debug)]
pub struct ControlAxisEdit {
    pub(crate) sample_id: String,
    original_count: usize,
    channel_names: Vec<String>,
    plots: Vec<PlotEdit>,
}
#[derive(Clone, Debug)]
struct PlotEdit {
    before: PlotState,
    after: PlotState,
    gates: Vec<(Gate, Gate)>,
}

fn same_axes(a: &PlotState, b: &PlotState) -> bool {
    a.settings.x == b.settings.x
        && a.settings.y == b.settings.y
        && a.settings.x_transform == b.settings.x_transform
        && a.settings.y_transform == b.settings.y_transform
        && a.axis_ranges == b.axis_ranges
        && a.axis_minima == b.axis_minima
        && a.logicle_settings == b.logicle_settings
}

impl ControlAxisEdit {
    pub(crate) fn capture(
        sample_id: &str,
        original_count: usize,
        data: &Dataset,
        before: &[PlotState],
        after: &[PlotState],
        before_gates: &[Gate],
        after_gates: &[Gate],
    ) -> Option<Self> {
        let plots: Vec<_> = before
            .iter()
            .filter_map(|p| {
                let q = after.iter().find(|q| q.id == p.id)?;
                let gates: Vec<_> = before_gates
                    .iter()
                    .filter(|g| g.owner_plot_id() == Some(p.id.as_str()))
                    .filter_map(|g| {
                        let next = after_gates.iter().find(|h| h.id == g.id)?;
                        (g.geometry() != next.geometry()).then(|| (g.clone(), next.clone()))
                    })
                    .collect();
                (!same_axes(p, q) || !gates.is_empty()).then(|| PlotEdit {
                    before: p.clone(),
                    after: q.clone(),
                    gates,
                })
            })
            .collect();
        (!plots.is_empty()).then(|| Self {
            sample_id: sample_id.into(),
            original_count,
            channel_names: data.channels.iter().map(|c| c.name.clone()).collect(),
            plots,
        })
    }

    fn channel(&self, index: usize, data: &Dataset) -> Option<usize> {
        // Original event columns never move within a sample; duplicated names
        // are permitted there. Derived channels map by unique output identity.
        if index < self.original_count {
            return (index < data.channels.len()).then_some(index);
        }
        let name = self.channel_names.get(index)?;
        let mut candidates = data
            .channels
            .iter()
            .enumerate()
            .skip(self.original_count)
            .filter(|(_, c)| &c.name == name);
        let candidate = candidates.next()?.0;
        candidates.next().is_none().then_some(candidate)
    }

    fn mapped_plot(&self, plot: &PlotState, data: &Dataset) -> Option<PlotState> {
        let mut p = plot.clone();
        p.settings.x = self.channel(p.settings.x, data)?;
        p.settings.y = self
            .channel(p.settings.y, data)
            .or_else(|| (p.kind == "histogram").then_some(p.settings.x))?;
        p.logicle_settings = p
            .logicle_settings
            .iter()
            .filter_map(|(&c, s)| self.channel(c, data).map(|i| (i, s.clone())))
            .collect();
        Some(p)
    }

    fn mapped_geometry(&self, gate: &Gate, data: &Dataset) -> Option<GeometricGate> {
        let mut g = gate.geometry()?.clone();
        g.x = self.channel(g.x, data)?;
        g.y = self
            .channel(g.y, data)
            .or_else(|| matches!(g.shape, crate::gates::Shape::Range { .. }).then_some(g.x))?;
        Some(g)
    }

    /// Compare-and-restore only fields still owned by the automatic operation.
    /// Later edited/new geometry is re-expressed into restored axes; unchanged
    /// geometry receives its exact saved shape and canonical ellipse frame.
    pub(crate) fn replay(
        &self,
        sample: &Sample,
        data: &Dataset,
        plots: &mut [PlotState],
        gates: &mut [Gate],
        undo: bool,
    ) -> Result<(), String> {
        // Parent viewports must be restored before dependent populations render.
        for index in crate::control_axis_refresh::plot_order(plots, gates)? {
            let Some(edit) = self.plots.iter().find(|e| e.before.id == plots[index].id) else {
                continue;
            };
            let (expected, desired) = if undo {
                (&edit.after, &edit.before)
            } else {
                (&edit.before, &edit.after)
            };
            let (Some(expected), Some(desired)) = (
                self.mapped_plot(expected, data),
                self.mapped_plot(desired, data),
            ) else {
                continue;
            };
            let old = plots[index].clone();
            if old.kind != expected.kind
                || old.population_gate_id != expected.population_gate_id
                || old.settings.x != expected.settings.x
                || old.settings.y != expected.settings.y
            {
                continue;
            }
            let mut new = old.clone();
            let mut restore_x = old.settings.x_transform == expected.settings.x_transform
                && old.logicle_settings.get(&old.settings.x)
                    == expected.logicle_settings.get(&expected.settings.x);
            let mut restore_y = old.settings.y_transform == expected.settings.y_transform
                && (old.kind == "histogram"
                    || old.logicle_settings.get(&old.settings.y)
                        == expected.logicle_settings.get(&expected.settings.y));
            // Both visible Logicle axes can share one parameter setting. A
            // later numerical transform edit cannot be split into two cached
            // identities, whereas a later zoom remains independently owned.
            if old.kind != "histogram"
                && old.settings.x == old.settings.y
                && restore_x != restore_y
                && matches!(
                    old.settings.x_transform,
                    crate::numerics::Transform::Logicle { .. }
                )
                && matches!(
                    old.settings.y_transform,
                    crate::numerics::Transform::Logicle { .. }
                )
            {
                restore_x = false;
                restore_y = false;
            }
            if restore_x {
                new.settings.x_transform = desired.settings.x_transform.clone();
                if old.axis_ranges.x == expected.axis_ranges.x
                    && old.axis_minima.x == expected.axis_minima.x
                {
                    new.axis_ranges.x = desired.axis_ranges.x;
                    new.axis_minima.x = desired.axis_minima.x.clone();
                }
            }
            if restore_y {
                new.settings.y_transform = desired.settings.y_transform.clone();
                if old.axis_ranges.y == expected.axis_ranges.y
                    && old.axis_minima.y == expected.axis_minima.y
                {
                    new.axis_ranges.y = desired.axis_ranges.y;
                    new.axis_minima.y = desired.axis_minima.y.clone();
                }
            }
            let channels: BTreeSet<_> = expected
                .logicle_settings
                .keys()
                .chain(desired.logicle_settings.keys())
                .copied()
                .collect();
            for c in channels {
                if (c == old.settings.x && !restore_x)
                    || (old.kind != "histogram" && c == old.settings.y && !restore_y)
                {
                    continue;
                }
                if old.logicle_settings.get(&c) == expected.logicle_settings.get(&c) {
                    if let Some(value) = desired.logicle_settings.get(&c) {
                        new.logicle_settings.insert(c, value.clone());
                    } else {
                        new.logicle_settings.remove(&c);
                    }
                }
            }
            let mut exact = Vec::new();
            for (before, after) in &edit.gates {
                let (from, to) = if undo {
                    (after, before)
                } else {
                    (before, after)
                };
                let Some(i) = gates.iter().position(|g| g.id == from.id) else {
                    continue;
                };
                let (Some(from_geometry), Some(to_geometry)) = (
                    self.mapped_geometry(from, data),
                    self.mapped_geometry(to, data),
                ) else {
                    continue;
                };
                if gates[i].parent_id == from.parent_id
                    && gates[i].geometry() == Some(&from_geometry)
                    && to_geometry.x == new.settings.x
                    && to_geometry.y == new.settings.y
                    && to_geometry.x_transform == new.settings.x_transform
                    && to_geometry.y_transform == new.settings.y_transform
                {
                    exact.push((i, to_geometry));
                }
            }
            // Exclude exact restores from numerical round-tripping (including
            // ill-conditioned inverse transforms). Preserve all gate IDs/parents
            // so population dependencies can still be evaluated normally.
            let mut staged = gates.to_vec();
            for (i, _) in &exact {
                staged[*i].geometry_mut().unwrap().dynamic_axes = false;
            }
            let mut old_frame = old.clone();
            if staged.iter().filter_map(|g| g.geometry()).any(|g| {
                g.dynamic_axes
                    && g.owner_plot_id.as_deref() == Some(old.id.as_str())
                    && matches!(g.shape, crate::gates::Shape::Ellipse { .. })
            }) {
                crate::control_axis_refresh::freeze_viewport(
                    sample,
                    &mut old_frame,
                    data,
                    &staged,
                )?;
            }
            plots::reexpress_gates(
                &mut staged,
                &old_frame,
                &new,
                data,
                EllipseAxisOrder::Transform,
                None,
            )?;
            for (i, geometry) in exact {
                *staged[i].geometry_mut().unwrap() = geometry;
            }
            gates.clone_from_slice(&staged);
            plots[index] = new;
        }
        plots::synchronize_dynamic(gates, plots)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        model::{Channel, Dataset},
        session::Session,
    };
    use serde_json::json;
    #[test]
    fn rejected_axis_history_is_atomic_for_models_metadata_and_history_positions() {
        let mut s = Session::default();
        s.add_dataset(Dataset {
            name: "atomic history".into(),
            channels: ["A", "B"]
                .map(|n| Channel {
                    name: n.into(),
                    label: n.into(),
                    range: 1000.,
                })
                .into(),
            columns: vec![vec![100., 200.], vec![10., 20.]],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
        s.dispatch(
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.],[0.,1.]],"method":"compensation"}),
        )
        .unwrap();
        s.dispatch("set_compensation_control", json!({"source_id":s.active_id}))
            .unwrap();
        let p = s.samples[0].plots[0].id.clone();
        s.dispatch("set_plot",json!({"plot_id":p,"settings":{"x":0,"y":1,
            "x_transform":{"type":"linear"},"y_transform":{"type":"logicle","t":1000.,"m":3.,"w":0.5,"a":0.},"max_points":100},
            "axis_ranges":{"x":[0.,500.],"y":[-250.,500.]}})).unwrap();
        s.dispatch(
            "compensate",
            json!({"channels":[0,1],"matrix":[[1.,0.],[0.25,1.]],"method":"compensation"}),
        )
        .unwrap();
        s.compensation_history.last_mut().unwrap().axis_edits[0].plots[0]
            .before
            .axis_ranges
            .y = Some([5., 4.]);
        let before = s.export_project().unwrap();
        let lengths = (s.compensation_history.len(), s.compensation_future.len());
        let pointer = s.samples[0].data().columns[1].as_ptr();
        assert!(s.navigate_compensation_transaction(true).is_err());
        assert_eq!(s.export_project().unwrap(), before);
        assert_eq!(
            (s.compensation_history.len(), s.compensation_future.len()),
            lengths
        );
        assert_eq!(s.samples[0].data().columns[1].as_ptr(), pointer);
    }
}
