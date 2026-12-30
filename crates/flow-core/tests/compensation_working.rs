//! Compare the working-only path against the public full diagnostic solve.
use flow_core::{
    compensation::CompensationState,
    model::{Channel, Dataset},
    numerics::compensate,
};
use serde_json::json;

fn input(n: usize, events: usize) -> Dataset {
    Dataset {
        name: "synthetic detector test".into(),
        channels: (0..n)
            .map(|i| Channel {
                name: format!("FL{i}-A"),
                label: String::new(),
                range: 262144.,
            })
            .collect(),
        columns: (0..n)
            .map(|i| {
                (0..events)
                    .map(|j| match (i + j) % 11 {
                        0 => -0.,
                        1 => 0.,
                        2 => f32::from_bits(7),
                        3 => -f32::from_bits(7),
                        _ => ((i * 457 + j * 379) % 4367) as f32 - 2000.,
                    })
                    .collect()
            })
            .collect(),
        metadata: [
            ("$SPILLOVER".into(), "old".into()),
            ("$CYT".into(), "test".into()),
        ]
        .into(),
        unavailable_channels: Default::default(),
    }
}

fn model(n: usize, dense: bool) -> CompensationState {
    let channels: Vec<_> = (1..=n).rev().collect();
    let matrix: Vec<Vec<_>> = (0..n)
        .map(|r| {
            (0..n)
                .map(|c| {
                    if r == c {
                        1.
                    } else if r == 0 && c == 1 {
                        0.135
                    } else if r == 2 && c == 0 {
                        1e-15
                    } else if dense {
                        ((r * 13 + c * 17) % 97) as f64 / 10000.
                    } else {
                        0.
                    }
                })
                .collect()
        })
        .collect();
    serde_json::from_value(json!({"method":"compensation","channels":channels,"matrix":matrix}))
        .unwrap()
}

fn check(data: &Dataset, state: &CompensationState) {
    let selected: Vec<_> = state
        .channels
        .iter()
        .map(|&i| data.columns[i].clone())
        .collect();
    let full = compensate(&selected, &state.matrix).unwrap();
    let (working, warnings) = state.apply(data).unwrap();
    assert_eq!(warnings, full.diagnostics.warnings);
    assert_eq!(working.channels, data.channels);
    assert_eq!(working.metadata["$CYT"], "test");
    assert!(!working.metadata.contains_key("$SPILLOVER"));
    assert!(data.metadata.contains_key("$SPILLOVER"));
    let mut expected = data.columns.clone();
    for (&i, column) in state.channels.iter().zip(full.columns) {
        expected[i] = column;
    }
    for (actual, reference) in working.columns.iter().zip(expected) {
        assert!(actual
            .iter()
            .map(|v| v.to_bits())
            .eq(reference.iter().map(|v| v.to_bits())));
    }
}

#[test]
fn ordinary_working_values_match_every_bit_across_block_and_sparsity_boundaries() {
    for n in [1, 2, 4, 13] {
        for events in [0, 1, 511, 512, 513, 4095, 4096, 4101] {
            let data = input(n + 2, events);
            for dense in [false, true] {
                check(&data, &model(n, dense));
            }
        }
    }
}

#[test]
fn ordinary_identity_rows_retain_all_signed_zero_and_nonzero_bits() {
    for n in [2, 8] {
        let mut data = input(n + 1, 4127);
        let mut state = model(n, false);
        for (row, terms) in state.matrix.iter_mut().enumerate() {
            for (col, k) in terms.iter_mut().enumerate() {
                *k = if row == col { 1. } else { 0. };
            }
        }
        check(&data, &state);
        for column in &mut data.columns {
            for value in column {
                if *value == 0. {
                    *value = value.signum() * f32::from_bits(1);
                }
            }
        }
        check(&data, &state);
        state.matrix[0][1] = 1e-13;
        check(&data, &state);
    }
}

#[test]
fn warning_carriers_bad_inputs_and_range_checks_match_the_full_solver() {
    let mut data = input(4, 1025);
    let mut state = model(2, false);
    state.matrix[0][0] = 1e-7;
    check(&data, &state);
    state.matrix = vec![vec![1e101, 0.], vec![0., 1e101]];
    check(&data, &state);
    state.matrix = vec![vec![0.25, 0.], vec![0., 1.]];
    for value in [f32::NAN, f32::INFINITY, f32::MAX] {
        data.columns[2][1024] = value;
        let columns = vec![data.columns[2].clone(), data.columns[1].clone()];
        assert_eq!(
            state.apply(&data).unwrap_err(),
            compensate(&columns, &state.matrix).unwrap_err()
        );
    }
}
