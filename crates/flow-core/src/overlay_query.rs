//! Read-only projection of a sample population onto another plot's axes.
//! Shapes are expressed in display coordinates. They are evaluated on complete
//! event masks by the ordinary gate engine, independent of the drawing budget.
use crate::{
    gates::Shape,
    ncf_polygon::PolygonRule,
    plots,
    session::{Gate, GateDefinition, GeometricGate, Sample, Session},
    stats,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    base_sample_id: String,
    plot_id: String,
    sample_id: String,
    // Omitting a population must never silently select all events.
    #[serde(deserialize_with = "Option::deserialize")]
    gate_id: Option<String>,
    preview: bool,
    shapes: Vec<OverlayShape>,
    #[serde(default)]
    hpcv: bool,
    #[serde(default)]
    percentiles: Vec<f64>,
}

// Preserve one rule per gate, including for mixed queries containing the
// exact same vertices evaluated with different membership conventions.
#[derive(Serialize, Deserialize)]
struct OverlayShape {
    #[serde(flatten)]
    shape: Shape,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "overlay_rule"
    )]
    polygon_rule: Option<PolygonRule>,
}

fn overlay_rule<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<PolygonRule>, D::Error> {
    PolygonRule::read(&Value::deserialize(d)?)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

fn mapped_axis(base: &Sample, sample: &Sample, index: usize) -> Result<usize, String> {
    let data = base.data();
    data.require_channels(&[index])?;
    if base.id == sample.id {
        return Ok(index);
    }
    let channel = &data.channels[index];
    if channel.name.trim().is_empty() {
        return Err("Missing overlay channel identity".into());
    }
    let unique = |s: &Sample| {
        let mut indices = s
            .data()
            .channels
            .iter()
            .enumerate()
            .filter(|(_, c)| c.name == channel.name && c.label == channel.label);
        match (indices.next(), indices.next()) {
            (Some((i, _)), None) => Ok(i),
            _ => Err("Missing or ambiguous overlay channel or marker".to_string()),
        }
    };
    unique(base)?;
    let i = unique(sample)?;
    sample.data().require_channels(&[i])?;
    Ok(i)
}

fn percent(n: usize, d: usize) -> Option<f64> {
    (d > 0).then(|| 100. * n as f64 / d as f64)
}

pub(crate) fn query(session: &Session, payload: Value) -> Result<Value, String> {
    let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    let lookup = |id: &str| {
        session
            .samples
            .iter()
            .find(|s| s.id == id)
            .ok_or("Overlay sample is not loaded")
    };
    let base = lookup(&req.base_sample_id)?;
    let sample = lookup(&req.sample_id)?;
    let mut plot = base
        .plots
        .iter()
        .find(|p| p.id == req.plot_id && p.visible)
        .ok_or("Overlay base plot is unavailable")?
        .clone();
    if !matches!(plot.kind.as_str(), "scatter" | "histogram") {
        return Err("Only scatter and histogram overlays are supported".into());
    }
    let hist = plot.kind == "histogram";
    if req.shapes.len() > 8 || (!req.preview && req.shapes.is_empty()) {
        return Err("Invalid number of overlay gates".into());
    }
    if req.percentiles.len() > 16 || req.percentiles.iter().any(|p| !(0.0..=100.0).contains(p)) {
        return Err("Request at most 16 percentiles in the range 0–100".into());
    }
    for request in &req.shapes {
        let shape = &request.shape;
        shape.validate()?;
        if let Some(rule) = request.polygon_rule {
            rule.prepare(shape)?;
        }
        let allowed = match shape {
            Shape::Range { min, max } => hist && min < max,
            Shape::Rectangle {
                x_min,
                x_max,
                y_min,
                y_max,
            } => !hist && x_min < x_max && y_min < y_max,
            // Native plot gates are already expressed in the base axis domain.
            // Keep every vertex and all four rays, including their boundary rules.
            Shape::Polygon { .. } | Shape::Ellipse { .. } | Shape::Quadrant { .. } => !hist,
        };
        if !allowed {
            return Err("Invalid gate geometry for this overlay".into());
        }
    }
    let x = mapped_axis(base, sample, plot.settings.x)?;
    let y = if hist {
        None
    } else {
        Some(mapped_axis(base, sample, plot.settings.y)?)
    };
    let data = sample.data();
    plot.settings.x = x;
    plot.settings.y = y.unwrap_or(x);
    plot.population_gate_id = req.gate_id.clone();
    plot.selected_gate_id = None;
    // Only metadata is copied. No event matrix or mutable session is cloned.
    let mut gates = if req.gate_id.is_some() {
        sample.gates.clone()
    } else {
        Vec::new()
    };
    let parent_index = req
        .gate_id
        .as_deref()
        .map(|id| {
            gates
                .iter()
                .position(|g| g.id == id)
                .ok_or("Overlay parent not found on this sample")
        })
        .transpose()?;
    let first = gates.len();
    for (i, request) in req.shapes.iter().enumerate() {
        let id = format!("overlay-query-{i}");
        if gates.iter().any(|g| g.id == id) {
            return Err("Overlay gate identifier conflict".into());
        }
        gates.push(Gate {
            id,
            name: format!("Overlay {}", i + 1),
            parent_id: req.gate_id.clone(),
            definition: GateDefinition::Geometry(GeometricGate {
                shape: request.shape.clone(),
                x,
                y: plot.settings.y,
                x_transform: plot.settings.x_transform.clone(),
                y_transform: plot.settings.y_transform.clone(),
                owner_plot_id: None,
                dynamic_axes: false,
                polygon_rule: request.polygon_rule,
                ellipse_frame: None,
            }),
        });
    }
    let masks = plots::gate_masks(data, &gates)?;
    let total = data.events();
    let parent_count = match parent_index {
        None => total,
        Some(i) => masks[i].as_slice()?.iter().filter(|&&v| v).count(),
    };
    let mut results = Vec::with_capacity(req.shapes.len());
    for (shape, mask) in req.shapes.iter().zip(&masks[first..]) {
        let mask = mask.as_slice()?;
        let summary = |axis: usize| -> Result<_, String> {
            let column = &data.columns[axis];
            let stat = stats::compute_stats(column, Some(mask))?;
            let mut result = json!(stat);
            // Same linear post-compensation / post-gain values and rank rules as
            // population_statistics. The preview and axis transforms never enter
            // this calculation. Empty or unresolved peaks serialize as null.
            if req.hpcv || !req.percentiles.is_empty() {
                let mut values: Vec<f32> = column
                    .iter()
                    .zip(mask)
                    .filter_map(|(&v, &keep)| (keep && v.is_finite()).then_some(v))
                    .collect();
                if req.hpcv {
                    result["hpcv"] = json!(stat.mean.and_then(|m| stats::half_peak_cv(&values, m)));
                }
                if !req.percentiles.is_empty() {
                    result["percentiles"] =
                        json!(stats::percentiles(&mut values, &req.percentiles));
                }
            }
            Ok((stat.count, result))
        };
        let (count, x_stats) = summary(x)?;
        let y_stats = y.map(summary).transpose()?.map(|(_, stat)| stat);
        results.push(json!({"shape":shape,"count":count,
            "percent_parent":percent(count,parent_count),"percent_total":percent(count,total),
            "x":x_stats,"y":y_stats}));
    }
    let preview = if req.preview {
        let value = plots::render_plot(data, &sample.id, &plot, &gates, &masks, 10_000)?;
        if value["available"] != true || value["population_total"] != parent_count {
            return Err("Overlay population unavailable".into());
        }
        Some(value)
    } else {
        None
    };
    Ok(json!({
        "base_sample_id":base.id,"plot_id":plot.id,"sample_id":sample.id,
        "gate_id":req.gate_id,"total":total,"parent_count":parent_count,
        "kind":plot.kind,"settings":plot.settings,
        "preview":preview,"results":results,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::synthetic_demo, numerics::Transform, session::PlotSettings};

    fn fixture() -> (Session, Value) {
        let mut session = Session::default();
        for i in 0..2 {
            let mut data = synthetic_demo(2000);
            for n in 0..2000 {
                data.columns[0][n] = n as f32;
                data.columns[1][n] = 3.;
            }
            if i == 1 {
                data.channels.swap(0, 1);
                data.columns.swap(0, 1);
            }
            session.add_dataset(data).unwrap();
        }
        let p = &mut session.samples[0].plots[0];
        p.settings = PlotSettings {
            x: 0,
            y: 1,
            x_transform: Transform::Linear,
            y_transform: Transform::Linear,
            max_points: 100,
        };
        let second = &mut session.samples[1];
        second.plots.clear();
        second.active_plot_id = None;
        second.gates.push(Gate {
            id: "parent".into(),
            name: "P".into(),
            parent_id: None,
            definition: GateDefinition::Geometry(GeometricGate {
                x: 1,
                y: 0,
                x_transform: Transform::Linear,
                y_transform: Transform::Linear,
                owner_plot_id: None,
                dynamic_axes: false,
                polygon_rule: None,
                ellipse_frame: None,
                shape: Shape::Range {
                    min: 500.,
                    max: 1499.,
                },
            }),
        });
        let q = json!({"base_sample_id":session.samples[0].id,"plot_id":session.samples[0].plots[0].id,
       "sample_id":session.samples[1].id,"gate_id":"parent","preview":true,
       "shapes":[{"type":"rectangle","x_min":0.,"x_max":749.,"y_min":2.,"y_max":4.},
          {"type":"polygon","vertices":[[750,2],[999,2],[999,4],[750,4]]}]});
        (session, q)
    }
    #[test]
    fn overlay_query_maps_axes_counts_all_events_and_preserves_session() {
        let (mut session, mut q) = fixture();
        let before = serde_json::to_vec(&session).unwrap();
        let value = session.dispatch("overlay_query", q.clone()).unwrap();
        assert_eq!(value["parent_count"], 1000);
        assert_eq!(value["preview"]["shown"], 100);
        assert_eq!(value["settings"]["x"], 1);
        assert_eq!(value["settings"]["y"], 0);
        assert_eq!(value["results"][0]["count"], 250);
        assert_eq!(value["results"][0]["percent_parent"], 25.);
        assert_eq!(value["results"][0]["percent_total"], 12.5);
        assert_eq!(value["results"][0]["x"]["mean"], 624.5);
        assert_eq!(value["results"][0]["y"]["median"], 3.);
        assert_eq!(value["results"][1]["count"], 250);
        q["gate_id"] = Value::Null;
        q["preview"] = json!(false);
        let all = query(&session, q).unwrap();
        assert_eq!(all["results"][0]["count"], 750);
        assert_eq!(all["parent_count"], 2000);
        assert!(all["preview"].is_null());
        assert_eq!(before, serde_json::to_vec(&session).unwrap());
    }
    #[test]
    fn overlay_query_range_uses_compensated_data_and_no_y_axis_match() {
        let (mut session, mut q) = fixture();
        session.samples[0].plots[0].kind = "histogram".into();
        session.samples[0].plots[0].settings.x_transform = Transform::Log10;
        let mut working = session.samples[1].original.clone();
        working.channels[0].name = "Different".into();
        for v in &mut working.columns[1] {
            *v *= 2.;
        }
        session.samples[1].working = Some(working);
        q["shapes"] = json!([{"type":"range","min":2.,"max":3.}]);
        let row = query(&session, q.clone()).unwrap();
        assert_eq!(row["parent_count"], 500);
        assert_eq!(row["preview"]["histogram"]["included"], 500);
        assert_eq!(row["results"][0]["count"], 251);
        assert_eq!(row["results"][0]["x"]["mean"], 750.);
        assert!(row["results"][0]["y"].is_null());
        session.samples[1].gates[0].geometry_mut().unwrap().shape = Shape::Range {
            min: 8000.,
            max: 9000.,
        };
        let empty = query(&session, q).unwrap();
        assert_eq!(empty["parent_count"], 0);
        assert_eq!(empty["results"][0]["count"], 0);
        assert!(empty["results"][0]["percent_parent"].is_null());
        assert!(empty["results"][0]["x"]["mean"].is_null());
    }
    #[test]
    fn overlay_query_optional_stats_use_full_post_gain_parent_mask_and_linear_units() {
        let (mut session, mut q) = fixture();
        let target = &mut session.samples[1];
        let mut working = target.original.clone();
        // 998 observations in a single interior bin plus two points marking
        // the extent. The other 1000 observations are outside the gained parent.
        working.columns[1].fill(6.);
        working.columns[1][..1000].fill(314.);
        working.columns[1][0] = 250.;
        working.columns[1][999] = 378.;
        target.working = Some(working);
        let mut gain = vec![1.; target.data().channels.len()];
        gain[1] = 2.;
        target.gained = Some(
            crate::post_gain::gained_data(target.ungained_data(), &gain)
                .unwrap()
                .into(),
        );
        target.post_gain = Some(gain);
        session.samples[0].plots[0].settings.x_transform = Transform::Log10;
        q["shapes"] = json!([
            {"type":"rectangle","x_min":0.,"x_max":3.,"y_min":2.,"y_max":4.},
            {"type":"rectangle","x_min":0.,"x_max":1.,"y_min":2.,"y_max":4.}
        ]);
        let basic = query(&session, q.clone()).unwrap();
        assert!(basic["results"][0]["x"].get("hpcv").is_none());
        assert!(basic["results"][0]["x"].get("percentiles").is_none());
        q["hpcv"] = json!(true);
        q["percentiles"] = json!([0., 37.5, 100.]);
        let before = serde_json::to_vec(&session).unwrap();
        let result = query(&session, q.clone()).unwrap();
        assert_eq!(result["preview"]["shown"], 100);
        let full = &result["results"][0];
        assert_eq!(full["count"], 1000);
        assert_eq!(full["x"]["percentiles"], json!([500., 628., 756.]));
        let expected = 100. / (2.36 * 628.);
        assert!((full["x"]["hpcv"].as_f64().unwrap() - expected).abs() < 1e-12);
        assert_eq!(full["y"].get("hpcv"), Some(&Value::Null)); // constant
        let empty = &result["results"][1];
        assert_eq!(empty["count"], 0);
        assert_eq!(empty["x"].get("hpcv"), Some(&Value::Null));
        assert_eq!(empty["x"]["percentiles"], json!([null, null, null]));
        session.samples[0].plots[0].kind = "histogram".into();
        q["preview"] = json!(false);
        q["shapes"] = json!([{"type":"range","min":0.,"max":3.}]);
        let histogram = query(&session, q).unwrap();
        assert_eq!(histogram["results"][0]["x"], full["x"]);
        assert_eq!(histogram["results"][0]["y"], Value::Null);
        session.samples[0].plots[0].kind = "scatter".into();
        assert_eq!(before, serde_json::to_vec(&session).unwrap());
    }

    #[test]
    fn overlay_query_exact_tilted_partition_and_long_polygon() {
        let (session, mut q) = fixture();
        // Target x = 500..1499 at y = 3. Left ray owns ties, the exact
        // center belongs to Q2, and every point to its right falls below
        // the tilted right ray in Q4.
        let mut shapes: Vec<_> = (0..4)
            .map(|part| {
                json!({
                    "type":"quadrant","center":[1000.,3.],
                    "rays":[[1.,1.],[0.,1.],[-1.,0.],[0.,-1.]],"part":part
                })
            })
            .collect();
        let mut vertices: Vec<_> = (0..=128).map(|i| [500. + f64::from(i), 2.]).collect();
        vertices.extend([[790., 2.], [790., 4.], [500., 4.]]);
        shapes.push(json!({"type":"polygon","vertices":vertices}));
        q["shapes"] = json!(shapes);
        q["preview"] = json!(false);
        let result = query(&session, q).unwrap();
        for (i, n) in [500, 1, 0, 499, 291].into_iter().enumerate() {
            assert_eq!(result["results"][i]["shape"], shapes[i]);
            assert_eq!(result["results"][i]["count"], n);
        }
    }

    #[test]
    fn overlay_query_rejects_unknown_and_ambiguous_sources_and_bad_geometry() {
        let (mut session, q) = fixture();
        for patch in [
            json!({"gate_id":"absent"}),
            json!({"sample_id":"absent"}),
            json!({"plot_id":"absent"}),
            json!({"shapes":[{"type":"range","min":0.,"max":1.}]}),
            json!({"shapes":[{"type":"rectangle","x_min":2,"x_max":2,"y_min":2,"y_max":3}]}),
            json!({"shapes":[{"type":"ellipse","cx":1,"cy":0,"rx":0,"ry":1,"angle":0}]}),
            json!({"shapes":vec![q["shapes"][0].clone();9]}),
            json!({"shapes":[{"type":"quadrant","center":[2.,3.],"rays":[[1.,1.],[0.,1.],[-1.,0.],[0.,-1.]],"part":4}]}),
            json!({"percentiles":vec![20.;17]}),
            json!({"percentiles":[101.]}),
            json!({"percentiles":[-0.5]}),
        ] {
            let mut bad = q.clone();
            bad.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(query(&session, bad).is_err());
        }
        let mut missing = q.clone();
        missing.as_object_mut().unwrap().remove("gate_id");
        assert!(query(&session, missing).is_err());
        let mut data = session.samples[1].original.clone();
        data.channels[2] = data.channels[1].clone();
        session.samples[1].working = Some(data);
        assert!(query(&session, q.clone()).is_err());
        let mut data = session.samples[1].original.clone();
        data.channels[1].label = "other".into();
        session.samples[1].working = Some(data);
        assert!(query(&session, q).is_err());
    }
}
