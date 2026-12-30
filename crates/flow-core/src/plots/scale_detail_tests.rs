use super::*;
use crate::{model::synthetic_demo, numerics::Transform};

fn fixture() -> (Sample, PlotState) {
    let mut data = synthetic_demo(8);
    data.channels[0].range = 100.;
    data.channels[1].range = 100.;
    data.columns[0] = vec![100., 101., 2., 3., 4., f32::INFINITY, 6., 7.];
    data.columns[1] = vec![110., 1., 120., 2., 3., 4., f32::NAN, 6.];
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    let mut sample = session.samples.remove(0);
    let mut working = sample.original.clone();
    working.columns[0] = vec![1., 10., 50., 0.5, 101., f32::NAN, 0., 100.];
    working.columns[1] = vec![2., 2., 101., 1., 0., 100., f32::NAN, 1.];
    sample.working = Some(working);
    let mut plot = sample.active_plot().unwrap().clone();
    plot.settings = PlotSettings {
        x: 0,
        y: 1,
        x_transform: Transform::Log10,
        y_transform: Transform::Linear,
        max_points: 100,
    };
    plot.axis_ranges.x = Some([1., 100.]);
    plot.axis_ranges.y = Some([1., 100.]);
    (sample, plot)
}

fn view(sample: &Sample, plot: &PlotState) -> Value {
    render_sample_plot(sample, plot, &[], 1, None, None, None).unwrap()
}

#[test]
fn display_layer_and_acquisition_are_independent_and_unions_deduplicate_rows() {
    let (sample, mut plot) = fixture();
    for kind in ["scatter", "density", "contour"] {
        plot.kind = kind.into();
        let data = view(&sample, &plot);
        assert_eq!(data["sampled"], 1);
        assert_eq!(
            data["scale_detail"],
            json!({
                "total":8, "outside":5, "upper":3, "saturated":null, "affected":7,
                "x":{"below":1,"above":1,"invalid":2,"limit":100.,"upper":2,"saturated":null},
                "y":{"below":1,"above":1,"invalid":1,"limit":100.,"upper":2,"saturated":null}
            }),
            "{kind}"
        );
        if kind == "contour" {
            assert_eq!(data["contour"]["transform_excluded"], 2);
            assert_eq!(data["contour"]["excluded"], 3);
        } else {
            assert_eq!(data["scale_counts"], json!({"total":8, "outside":5}));
        }
    }
    // X and Y overlay exactly, including the two upper-limit hits.
    plot.kind = "scatter".into();
    plot.settings.y = 0;
    plot.settings.y_transform = Transform::Log10;
    let d = &view(&sample, &plot)["scale_detail"];
    assert_eq!(d["x"], d["y"]);
    assert_eq!(d["outside"], 4);
    assert_eq!(d["upper"], 2);
    assert_eq!(d["affected"], 6);
}

#[test]
fn histogram_tracks_transform_and_position_but_never_tests_the_counts_axis() {
    let (sample, mut plot) = fixture();
    plot.kind = "histogram".into();
    plot.axis_ranges.y = Some([900., 1000.]);
    let data = view(&sample, &plot);
    assert_eq!(
        data["scale_detail"],
        json!({
            "total":8,"outside":4,"upper":2,"saturated":null,"affected":6,"y":null,
            "x":{"below":1,"above":1,"invalid":2,"limit":100.,"upper":2,"saturated":null},
        })
    );
    assert_eq!(data["histogram"]["range_excluded"], 2);
    assert_eq!(data["histogram"]["transform_excluded"], 2);
    assert_eq!(data["histogram"]["included"], 4);
}

#[test]
fn contour_exclusions_match_nearest_grid_boundaries_including_half_ties() {
    let (mut sample, mut plot) = fixture();
    plot.kind = "contour".into();
    plot.settings.x_transform = Transform::Linear;
    plot.axis_ranges.x = Some([0., 255.]);
    plot.axis_ranges.y = Some([0., 255.]);
    let working = sample.working.as_mut().unwrap();
    working.columns[0] = vec![-0.49, -0.5, 255.49, 255.5, -0.5, 2., f32::NAN, 3.];
    working.columns[1] = vec![255.49, 1., -0.49, 2., 255.5, f32::INFINITY, 5., 3.];
    let data = view(&sample, &plot);
    let d = &data["scale_detail"];
    assert_eq!(data["contour"]["included"], 3);
    assert_eq!(data["contour"]["excluded"], 3);
    assert_eq!(data["contour"]["transform_excluded"], 2);
    assert_eq!(d["outside"], 5);
    assert_eq!(d["x"]["below"], 2);
    assert_eq!(d["x"]["above"], 1);
    assert_eq!(d["y"]["above"], 1);
    assert_eq!(d["y"]["below"], 0);
    assert_eq!(d["upper"], 3);
    assert_eq!(d["affected"], 7);
}

#[test]
fn no_false_detector_assignment_for_time_derived_channels_or_processed_input() {
    let (mut sample, mut plot) = fixture();
    let working = sample.working.as_mut().unwrap();
    let mut channel = working.channels[2].clone();
    channel.name = "derived".into();
    working.channels.push(channel);
    working.columns.push(vec![10_000.; 8]);
    plot.settings.x = 6;
    plot.settings.y = 5;
    let d = &view(&sample, &plot)["scale_detail"];
    for axis in ["x", "y"] {
        assert!(d[axis]["limit"].is_null());
        assert!(d[axis]["upper"].is_null());
    }
    assert_eq!(d["x"]["above"], 8);
    assert!(d["upper"].is_null());
    assert_eq!(d["affected"], 8);
    plot.settings.y = 0;
    let d = &view(&sample, &plot)["scale_detail"];
    assert!(d["x"]["upper"].is_null());
    assert_eq!(d["y"]["upper"], 2);
    assert_eq!(d["upper"], 2);
    for key in [
        "#NCUnmixed",
        "$flowforge_processing",
        "FLOWFORGE_NCF_SD",
        "$NCPostGainP1G",
    ] {
        sample.original.metadata.insert(key.into(), "True".into());
        assert!(view(&sample, &plot)["scale_detail"]["upper"].is_null());
        sample.original.metadata.remove(key);
    }
    sample.original.channels[0].name = "unrelated".into();
    assert!(view(&sample, &plot)["scale_detail"]["upper"].is_null());
}

#[test]
fn automatic_range_still_counts_upper_hits_and_only_full_views_get_detail() {
    let (mut sample, mut plot) = fixture();
    plot.axis_ranges = Default::default();
    let working = sample.working.as_mut().unwrap();
    working.columns[0].fill(20.);
    working.columns[1].fill(30.);
    let d = &view(&sample, &plot)["scale_detail"];
    assert_eq!(d["outside"], 0);
    assert_eq!(d["upper"], 3);
    assert_eq!(d["affected"], 3);
    let internal = render_plot(sample.data(), &sample.id, &plot, &[], &[], 1).unwrap();
    assert!(internal.get("scale_detail").is_none());
    let bounds_only = render_sample_plot(&sample, &plot, &[], 0, None, None, None).unwrap();
    assert!(bounds_only.get("scale_detail").is_none());
}

#[test]
fn measured_limits_and_instrument_flags_are_distinct_on_exact_event_rows() {
    let mut data = synthetic_demo(10);
    data.channels[0].name = "FSC-H".into();
    data.channels[1].name = "SSC-H".into();
    data.columns[0].fill(1.);
    data.columns[1].fill(1.);
    data.columns[0][2] = 300_000.;
    data.columns[1][3] = 300_000.;
    data.columns[0][6] = -1.;
    data.metadata.insert("FLOWFORGE_NCF_SD".into(), "1".into());
    data.metadata.insert("FLOWFORGE_NCF_SC".into(), "1".into());
    let raw = crate::fcs::write_fcs(&data, None).unwrap();
    let mut bytes = Vec::from(*b"FFNCF68!");
    bytes.extend((raw.len() as u32).to_le_bytes());
    bytes.extend(raw);
    bytes.extend(10u32.to_le_bytes());
    bytes.extend(6u32.to_le_bytes());
    // X: a measured limit, flagged rows 2, 6, 8. Y: no measured
    // limit, flagged rows 3, 6, 9. Remaining axes have no flags.
    bytes.extend([3, 0b01000100, 1, 2, 0b01001000, 2, 0, 0, 0, 0]);
    let (input, limits) = crate::acquisition_limits::decode(&bytes, "flagged").unwrap();
    let mut session = Session::default();
    session.add_dataset(input).unwrap();
    let sample = &mut session.samples[0];
    sample.acquisition_limits = Some(limits);
    let mut plot = sample.active_plot().unwrap().clone();
    plot.settings.x = 0;
    plot.settings.y = 1;
    plot.settings.x_transform = Transform::Log10;
    plot.settings.y_transform = Transform::Linear;
    let d = &view(sample, &plot)["scale_detail"];
    assert_eq!(d["x"]["upper"], 1);
    assert!(d["y"]["upper"].is_null());
    assert_eq!(d["x"]["saturated"], 3);
    assert_eq!(d["y"]["saturated"], 3);
    assert_eq!(d["saturated"], 5);
    assert_eq!(d["outside"], 1);
    assert_eq!(d["affected"], 5);
    // Noncontiguous gated window, including a shared flag and a raw limit.
    // Preview row 0 corresponds to acquisition row 2. A one-point drawing
    // budget must not truncate the statistics or renumber the detector flags.
    let rows = [2, 5, 6, 9];
    let mut window = sample.data().clone();
    for col in &mut window.columns {
        *col = rows.iter().map(|&i| col[i]).collect();
    }
    for kind in ["scatter", "density", "histogram", "contour"] {
        let mut p = plot.clone();
        p.kind = kind.into();
        let result = render_window_plot(&window, sample, &p, 1, &|i| rows[i]).unwrap();
        let d = &result["scale_detail"];
        assert_eq!(d["total"], 4);
        assert_eq!(d["x"]["saturated"], 2);
        assert_eq!(d["upper"], 1);
        assert_eq!(d["outside"], 1);
        if kind == "histogram" {
            assert!(d["y"].is_null());
            assert_eq!(d["affected"], 2);
        } else {
            assert_eq!(d["y"]["saturated"], 2);
            assert_eq!(d["saturated"], 3);
            assert_eq!(d["affected"], 3);
        }
    }
    // Recent rows 6..=9 retain the common flag on row 6 exactly once.
    let req = json!({"sample_id":sample.id,"plot_id":plot.id,"count":4});
    sample.plots = vec![plot];
    let tail = session.dispatch("recent_plot", req).unwrap();
    let d = &tail["scale_detail"];
    assert_eq!(d["total"], 4);
    assert_eq!(d["x"]["saturated"], 2);
    assert_eq!(d["y"]["saturated"], 2);
    assert_eq!(d["saturated"], 3);
    assert_eq!(d["upper"], 0);
    assert_eq!(d["outside"], 1);
    assert_eq!(d["affected"], 3);
}
