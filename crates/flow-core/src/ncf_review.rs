//! One-shot import of a verified offline snapshot. Coordinates are raw instrument units.
//! The original and the derived workspace have separate ownership and provenance.
use super::*;

pub(super) const INPUT: &str =
    "NCF F32 normal events; imported plot definitions, gates and compensation. FlowForge recalculated counts; excludes filtered stream.";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    sd: String,
    sc: String,
    plate: String,
    well: String,
    events: usize,
    channels: Vec<String>,
    compensation: CompensationState,
    plots: Vec<SourcePlot>,
    gates: Vec<SourceGate>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourcePlot {
    id: String,
    name: String,
    kind: String,
    population: Option<String>,
    settings: PlotSettings,
    ranges: crate::axis_ranges::AxisRanges,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceGate {
    id: String,
    name: String,
    owner: String,
    parent: Option<String>,
    shape: Shape,
    #[serde(default)]
    polygon_rule: Option<crate::ncf_polygon::PolygonRule>,
}

#[derive(Deserialize)]
struct Acquisition {
    id: String,
    sc: String,
    events: usize,
}

impl Acquisition {
    fn verify(&self, data: &Dataset) -> Result<(), String> {
        if data.metadata.get("FLOWFORGE_NCF_SD") != Some(&self.id)
            || data.metadata.get("FLOWFORGE_NCF_SC") != Some(&self.sc)
            || data.events() != self.events
        {
            return Err("NCF acquisition does not match the inventory".into());
        }
        Ok(())
    }
}

impl Session {
    /// Add one independently validated raw acquisition to an existing workspace.
    /// No saved matrix, FCS spillover or active specimen settings are inherited.
    pub(crate) fn append_raw_ncf(
        &mut self,
        name: &str,
        bytes: &[u8],
        record: &str,
    ) -> Result<Value, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Addition {
            source: Acquisition,
            group: String,
            specimen_id: Option<String>,
        }
        let row: Addition = serde_json::from_str(record).map_err(|e| e.to_string())?;
        let data = fcs::parse_fcs(bytes, name)?;
        row.source.verify(&data)?;
        self.append_import(false, |session| {
            let id = session.raw_specimen(row.specimen_id.as_deref(), &row.group)?;
            session.add_dataset_at(data, None, Some(&id))?;
            session.view()
        })
    }

    /// Decode one acquisition without publishing a partial experiment. Each saved
    /// analysis is checked against its own bytes, including its compensation.
    pub(crate) fn stage_ncf_sample(name: &str, bytes: &[u8], record: &str) -> Result<Sample, String> {
        #[derive(Deserialize)]
        struct Record {
            #[serde(flatten)]
            source: Acquisition,
            spec: Option<Value>,
            alias: Option<String>,
        }
        let row: Record = serde_json::from_str(record).map_err(|e| e.to_string())?;
        let mut well = if let Some(spec) = row.spec {
            Self::from_ncf_review(name, bytes, &spec.to_string())?
        } else {
            let mut raw = Self::default();
            raw.add_dataset_with_import(fcs::parse_fcs(bytes, name)?, None)?;
            raw
        };
        let mut sample = well.samples.pop().ok_or("Missing NCF acquisition")?;
        row.source.verify(&sample.original)?;
        if let Some(alias) = row.alias {
            crate::workbench::validate_sample_name(&alias)?;
            sample.display_name = Some(alias);
        }
        Ok(sample)
    }

    pub(crate) fn ncf_experiment(
        samples: Vec<Sample>,
        placement: crate::organization::Placement,
        start: usize,
    ) -> Result<Self, String> {
        let mut draft = Self::default();
        let (mut hierarchy, destinations) = draft.plan_import(&placement, samples.len())?;
        let mut seen = std::collections::HashSet::new();
        let restored = samples.first().ok_or("Empty experiment")?.compact_ncf_review;
        for (mut sample, index) in samples.into_iter().zip(destinations) {
            let sd = sample.original.metadata.get("FLOWFORGE_NCF_SD").ok_or("Missing SD")?;
            if !seen.insert(sd.clone()) || sample.compact_ncf_review != restored {
                return Err("Duplicate SD or inconsistent NCF analysis mode".into());
            }
            sample.id = draft.id("s");
            if !restored {
                // Independent raw decodes each start at the same default plot ID.
                let plot_id = draft.id("p");
                sample.plots[0].id = plot_id.clone();
                sample.active_plot_id = Some(plot_id);
            }
            for id in sample.plots.iter().map(|p| &p.id).chain(sample.gates.iter().map(|g| &g.id)) {
                if draft.identity_in_use(id) || id == &sample.id {
                    return Err("Conflicting NCF plot or gate identity".into());
                }
            }
            hierarchy.nodes[index].sample_ids.push(sample.id.clone());
            draft.samples.push(sample);
        }
        let active = draft.samples.get(start).ok_or("Unknown starting acquisition")?;
        draft.select_edit_sample(Some(active.id.clone()));
        let mut states = Vec::new();
        for sample in &mut draft.samples {
            sample.compensation_group = hierarchy.scope_key(&sample.id);
            states.push(crate::compensation_session::CompensationSnapshot::from_sample(sample));
        }
        draft.validate_hierarchy_science(&hierarchy, &states)?;
        draft.experiment_hierarchy = Some(hierarchy);
        Ok(draft)
    }

    /// The NCF review includes the full source and compensation matrix. A second
    /// copy of millions of derived events can exceed the browser string limit.
    /// Project import already reconstructs this cache from the immutable input.
    /// Keep unmodelled (legacy) layers and other samples exactly as they were.
    pub(crate) fn export_review_project(&mut self) -> Result<String, String> {
        let mut caches = Vec::new();
        for (index, s) in self.samples.iter_mut().enumerate() {
            if !s.legacy_working
                && s.original.metadata.contains_key("FLOWFORGE_NCF_SD")
                && s.original.metadata.contains_key("FLOWFORGE_NCF_SC")
                && s.compensation_state.as_ref().is_some_and(|m| m.method == "compensation")
                && (s.compact_ncf_review || s.gates.iter().any(|g| {
                    g.geometry().is_some_and(|d| d.polygon_rule.is_some())
                }))
            {
                if let Some(data) = s.working.take() {
                    caches.push((index, data));
                }
            }
        }
        // Never let a JSON download trap and destroy a live well. Only
        // count decimal digits if the words can reach the 512 MiB ceiling.
        // Library versions and autosaves can store the exact binary words.
        let columns = self.samples.iter()
            .flat_map(|s| std::iter::once(&s.original).chain(s.working.as_ref()))
            .flat_map(|d| &d.columns);
        const LIMIT: usize = 512 * 1024 * 1024;
        let oversized = !crate::draft::writing()
            && columns.clone().map(Vec::len).sum::<usize>() > LIMIT / 11
            && columns.flatten().try_fold(0usize, |n, v| {
                let next = n + 2 + v.to_bits().checked_ilog10().unwrap_or(0) as usize;
                (next < LIMIT).then_some(next)
            }).is_none();
        let result = if oversized {
            Err("JSON exceeds 512 MiB. Save a library version to keep all events and edits.".into())
        } else {
            self.export_project()
        };
        for (index, data) in caches {
            self.samples[index].working = Some(data);
        }
        result
    }

    pub(crate) fn from_ncf_review(name: &str, bytes: &[u8], spec: &str) -> Result<Self, String> {
        let r: Review = serde_json::from_str(spec).map_err(|e| e.to_string())?;
        #[cfg(any(feature="server-channels",test))]
        let (mut data,limits) = if bytes.starts_with(b"FFNCF68!") {
            let (data,limits) = crate::acquisition_limits::decode(bytes, name)?;
            (data,Some(limits))
        } else {
            (fcs::parse_fcs(bytes,name)?,None)
        };
        #[cfg(not(any(feature="server-channels",test)))]
        let mut data = fcs::parse_fcs(bytes, name)?;
        if data.metadata.get("FLOWFORGE_NCF_SD") != Some(&r.sd)
            || data.metadata.get("FLOWFORGE_NCF_SC") != Some(&r.sc)
            || data.events() != r.events
            || !data.channels.iter().map(|c| &c.name).eq(r.channels.iter())
            || r.plots.is_empty()
            || r.plots.len() > 256
            || r.gates.len() > 4096
        {
            return Err("Snapshot and analysis identifiers do not match".into());
        }
        let model = r.compensation;
        model.validate(data.channels.len())?;
        if model.method != "compensation"
            || model.source_channels.is_some()
            || model.residual_matrix.is_some()
            || model.spectral_background.is_some()
            || model.weights.is_some()
            || model.event_weight_models.is_some()
            || model.spectral_bases.is_some()
            || model.residual_full_matrix
        {
            return Err("Offline preview requires ordinary compensation".into());
        }
        data.metadata.insert("PLATEID".into(), r.plate);
        data.metadata.insert("WELLID".into(), r.well);
        data.metadata.insert("FLOWFORGE_INPUT".into(), INPUT.into());
        let mut draft = Session::default();
        draft.add_dataset_with_import(data, None)?;
        let s = &mut draft.samples[0];
        // Deleting the final NCF polygon must not double the project size.
        s.compact_ncf_review = true;
        #[cfg(any(feature="server-channels",test))]
        { s.acquisition_limits=limits; }
        if s.location().is_none() {
            return Err("Invalid source well".into());
        }
        // Identity is exact even for signed zero. Avoid an O(events * detectors^2) solve.
        let identity = model.matrix.iter().enumerate().all(|(i, row)| {
            row.iter()
                .enumerate()
                .all(|(j, &a)| a == if i == j { 1. } else { 0. })
        });
        let working = if identity {
            // Skip only the solve. Project restore uses the same processed-layer metadata.
            let mut data = s.original.clone();
            model.mark_processed(&mut data);
            data
        } else {
            let (d, warnings) = model.apply(&s.original)?;
            s.warnings = warnings;
            d
        };
        s.working = Some(working);
        s.compensation_state = Some(model);
        s.plots.clear();
        for (i, plot) in r.plots.into_iter().enumerate() {
            let mut p = PlotState::new(plot.id, plot.name, plot.settings, i);
            p.population_gate_id = plot.population;
            p.kind = plot.kind;
            p.axis_ranges = plot.ranges;
            for (idx, t) in [
                (p.settings.x, &p.settings.x_transform),
                (p.settings.y, &p.settings.y_transform),
            ] {
                if matches!(t, Transform::Logicle { .. }) {
                    p.logicle_settings.insert(
                        idx,
                        crate::plot_logicle::LogicleSetting {
                            transform: t.clone(),
                            expired: false,
                            source: None,
                        },
                    );
                }
            }
            s.plots.push(p);
        }
        for gate in r.gates {
            let p = s
                .plots
                .iter()
                .find(|p| p.id == gate.owner)
                .ok_or("Missing gate owner")?;
            let a = &p.settings;
            let x = a.x_transform.prepare()?;
            let y = a.y_transform.prepare()?;
            let shape = match gate.shape {
                Shape::Rectangle {
                    x_min,
                    x_max,
                    y_min,
                    y_max,
                } => Shape::Rectangle {
                    x_min: x.forward(x_min)?,
                    x_max: x.forward(x_max)?,
                    y_min: y.forward(y_min)?,
                    y_max: y.forward(y_max)?,
                },
                Shape::Polygon { mut vertices } => {
                    for v in &mut vertices {
                        v[0] = x.forward(v[0])?;
                        v[1] = y.forward(v[1])?;
                    }
                    Shape::Polygon { vertices }
                }
                _ => return Err("Unsupported NCF gate geometry".into()),
            };
            s.gates.push(Gate {
                id: gate.id,
                name: gate.name,
                parent_id: gate.parent,
                definition: GateDefinition::Geometry(GeometricGate {
                    x: a.x,
                    y: a.y,
                    x_transform: a.x_transform.clone(),
                    y_transform: a.y_transform.clone(),
                    owner_plot_id: Some(gate.owner),
                    dynamic_axes: true,
                    polygon_rule: gate.polygon_rule,
                    ellipse_frame: None,
                    shape,
                }),
            });
        }
        s.settings = s.plots[0].settings.clone();
        s.active_plot_id = Some(s.plots[0].id.clone());
        s.validate()?;
        Ok(draft)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_additions_verify_identity_and_keep_non_adjacent_specimens_separate() {
        fn bytes(sd: &str) -> Vec<u8> {
            let mut data = crate::model::synthetic_demo(128);
            data.metadata.insert("FLOWFORGE_NCF_SD".into(), sd.into());
            data.metadata.insert("FLOWFORGE_NCF_SC".into(), "8".into());
            data.metadata.insert("FLOWFORGE_INPUT".into(), "NCF decoded".into());
            fcs::write_fcs(&data, None).unwrap()
        }
        let source = |sd: &str| json!({"id":sd,"sc":"8","events":128});
        let first = Session::stage_ncf_sample("T", &bytes("1"), &source("1").to_string()).unwrap();
        let plan = serde_json::from_value(json!({"paths":[["A"]]})).unwrap();
        let mut s = Session::ncf_experiment(vec![first], plan, 0).unwrap();
        let a = s.experiment_hierarchy.as_ref().unwrap().nodes[0].id.clone();
        let before = s.export_project().unwrap();
        for invalid in [
            json!({"source":source("3"),"group":"B"}),
            json!({"source":{"id":"2","sc":"9","events":128},"group":"B"}),
            json!({"source":{"id":"2","sc":"8","events":127},"group":"B"}),
            json!({"source":source("2"),"group":"B","specimen_id":"missing"}),
            json!({"source":source("2"),"group":"../B"}),
        ] {
            assert!(s.append_raw_ncf("T", &bytes("2"), &invalid.to_string()).is_err());
            assert_eq!(s.export_project().unwrap(), before);
        }
        let second = json!({"source":source("2"),"group":"A"});
        s.append_raw_ncf("T", &bytes("2"), &second.to_string()).unwrap();
        let third = json!({"source":source("3"),"group":"A","specimen_id":a});
        s.append_raw_ncf("T", &bytes("3"), &third.to_string()).unwrap();
        let h = s.experiment_hierarchy.as_ref().unwrap().clone();
        assert_eq!(h.nodes.len(), 2);
        assert_ne!(h.nodes[0].name, h.nodes[1].name);
        assert_eq!(h.nodes[0].sample_ids, [s.samples[0].id.clone(), s.samples[2].id.clone()]);
        assert_eq!(h.nodes[1].sample_ids, [s.samples[1].id.clone()]);
        assert!(s.samples.iter().all(|sample| sample.compensation_state.is_none()));
        let mut reopened = Session::default();
        reopened.import_project(&s.export_project().unwrap()).unwrap();
        assert_eq!(reopened.experiment_hierarchy, Some(h));
        assert_eq!(reopened.active().unwrap().original.metadata["FLOWFORGE_NCF_SD"], "3");
    }

    #[test]
    fn complete_experiment_keeps_specimens_and_independent_acquisitions() {
        let sample = |sd: &str| {
            let mut source = crate::model::synthetic_demo(128);
            source.metadata.insert("FLOWFORGE_NCF_SD".into(), sd.into());
            source.metadata.insert("FLOWFORGE_NCF_SC".into(), "8".into());
            source.metadata.insert("FLOWFORGE_INPUT".into(), "NCF decoded".into());
            let bytes = fcs::write_fcs(&source, None).unwrap();
            let mut row = json!({"id":sd,"sc":"8","events":source.events()});
            let result = Session::stage_ncf_sample("same", &bytes, &row.to_string()).unwrap();
            row["sc"] = json!("9");
            assert!(Session::stage_ncf_sample("same", &bytes, &row.to_string()).is_err());
            result
        };
        let plan = || serde_json::from_value(json!({"paths":[["A"],["B"],["A"]]})).unwrap();
        assert!(Session::ncf_experiment(vec![sample("1"), sample("2"), sample("1")], plan(), 1).is_err());
        let mut s = Session::ncf_experiment(vec![sample("7"), sample("2"), sample("6")], plan(), 1).unwrap();
        assert_eq!(s.active().unwrap().original.metadata["FLOWFORGE_NCF_SD"], "2");
        assert_ne!(s.samples[0].plots[0].id, s.samples[1].plots[0].id);
        let h = s.experiment_hierarchy.as_ref().unwrap().clone();
        assert_eq!(h.nodes[0].sample_ids, [s.samples[0].id.clone(), s.samples[2].id.clone()]);
        let mut reopened = Session::default();
        reopened.import_project(&s.export_review_project().unwrap()).unwrap();
        assert_eq!(reopened.experiment_hierarchy, Some(h));
        assert_eq!(reopened.samples.len(), 3);
    }

    #[test]
    fn deleting_last_polygon_keeps_verified_review_compact_across_reopen() {
        let mut source = crate::model::synthetic_demo(128);
        for (key, value) in [
            ("FLOWFORGE_NCF_SD", "7"),
            ("FLOWFORGE_NCF_SC", "8"),
            ("FLOWFORGE_INPUT", INPUT),
        ] {
            source.metadata.insert(key.into(), value.into());
        }
        let bytes = fcs::write_fcs(&source, None).unwrap();
        let model = json!({"method":"compensation","channels":[2,3],"matrix":[[1.,0.25],[0.,1.]]});
        let spec = json!({
            "sd":"7","sc":"8","well":"B2","plate":"Test","events":source.events(),
            "channels":source.channels.iter().map(|c| &c.name).collect::<Vec<_>>(),
            "compensation":model,
            "plots":[{"id":"p10","name":"Source","kind":"scatter","ranges":{},
                "settings":{"x":2,"y":3,"x_transform":{"type":"linear"},
                    "y_transform":{"type":"linear"},"max_points":100}}],
            "gates":[{"id":"g10","name":"P1","owner":"p10","polygon_rule":"ncf_grid_v1",
                "shape":{"type":"polygon","vertices":[[0.,0.],[200.,0.],[0.,200.]]}}]
        });
        let mut s = Session::from_ncf_review("well", &bytes, &spec.to_string()).unwrap();
        let before = s.export_project().unwrap();
        let mut plan = s.dispatch("plots_delete_impact", json!({"sample_id":s.active_id})).unwrap();
        plan["dependency_policy"] = json!("reset_populations");
        s.dispatch("delete_plots", plan).unwrap();
        let full = s.export_project().unwrap();
        let saved = s.export_review_project().unwrap();
        assert!(saved.len() < full.len());
        assert_eq!(s.export_project().unwrap(), full);
        let mut restored = Session::default();
        restored.import_project(&saved).unwrap();
        assert!(restored.samples[0].plots.is_empty());
        assert!(restored.samples[0].gates.is_empty());
        assert_eq!(restored.export_project().unwrap(), full);
        assert_eq!(restored.export_review_project().unwrap(), saved);
        s.dispatch("undo_edit", json!({})).unwrap();
        assert_eq!(s.export_project().unwrap(), before);

        // Metadata supplied by an ordinary FCS, even with identical markers,
        // cannot opt its modeled event cache into compact review exports.
        let mut ordinary = Session::default();
        ordinary.import_fcs("ordinary", &bytes).unwrap();
        ordinary.dispatch("compensate", model).unwrap();
        let uncompressed = ordinary.export_project().unwrap();
        assert_eq!(ordinary.export_review_project().unwrap(), uncompressed);
        restored.import_project(&uncompressed).unwrap();
        assert_eq!(restored.export_review_project().unwrap(), uncompressed);
    }
}
