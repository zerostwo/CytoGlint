use flow_core::{fcs, session::Session, stats};
use serde_json::json;

#[test]
fn known_single_stain_spillover_aligns_negative_and_positive_targets() {
    let data = fcs::parse_fcs(
        include_bytes!("../../../fixtures/mock-compensation.fcs"),
        "mock-compensation",
    )
    .unwrap();
    let original = data.columns.clone();
    let negative: Vec<_> = original[2].iter().map(|t| *t == 0.).collect();
    let positive: Vec<_> = original[2].iter().map(|t| *t == 1.).collect();
    let before_neg = stats::compute_stats(&original[1], Some(&negative))
        .unwrap()
        .mean
        .unwrap();
    let before_pos = stats::compute_stats(&original[1], Some(&positive))
        .unwrap()
        .mean
        .unwrap();
    assert!(before_pos - before_neg > 1900.);
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    session
        .dispatch(
            "quick_compensate",
            json!({"source":0,"target":1,"percent":20.}),
        )
        .unwrap();
    let result = &session.active().unwrap().data().columns;
    let neg = stats::compute_stats(&result[1], Some(&negative)).unwrap();
    let pos = stats::compute_stats(&result[1], Some(&positive)).unwrap();
    assert!((neg.mean.unwrap() - 100.).abs() < 1.);
    assert!((pos.mean.unwrap() - 100.).abs() < 1.);
    assert!((neg.median.unwrap() - pos.median.unwrap()).abs() < 1.);
    assert!(neg.sd.unwrap() > 20. && pos.sd.unwrap() > 20.);
    assert_eq!(session.active().unwrap().original.columns, original);
    assert_eq!(result[2], original[2]);
    let exported = session.export_events("fcs", false).unwrap();
    let reloaded = fcs::parse_fcs(&exported, "adjusted").unwrap();
    assert_eq!(reloaded.columns, *result);
}
