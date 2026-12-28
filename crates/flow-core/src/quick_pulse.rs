//! Ordinary quick-adjustment finalization across detector pulse parameters.
//! The selected-pair interactive solve runs first. Finalization is atomic:
//! all mapped coefficients are validated together before entering a session.
use crate::{compensation::CompensationState, model::Dataset};

pub(crate) fn finalize(
    model: CompensationState,
    original: &Dataset,
    source: usize,
    target: usize,
) -> Result<CompensationState, String> {
    if model.method != "compensation" {
        // Dye-output residual stages have their own independent H/A bases.
        return Ok(model);
    }
    model.validate(original.channels.len())?;
    let source_position = model
        .channels
        .iter()
        .position(|i| *i == source)
        .ok_or("Quick pulse source is absent from the accepted model")?;
    let target_position = model
        .channels
        .iter()
        .position(|i| *i == target)
        .ok_or("Quick pulse target is absent from the accepted model")?;
    // Preserve the accepted ratio exactly, including retry boundary values.
    // A percent round trip can change a successful coefficient by one ULP.
    let ratio = model.matrix[target_position][source_position];
    if !ratio.is_finite() || !(-0.001..=8.001).contains(&ratio) {
        return Err("Quick pulse finalization requires a valid accepted coefficient".into());
    }
    let pairs = crate::quick_pulse_identity::linked_pairs(original, source, target)?;
    let mut candidate = model;
    // A sparse ordinary model implicitly has identity on missing detectors.
    // Materialize only the matched pulse pairs, preserving every existing term.
    for &(source, target) in &pairs {
        for index in [source, target] {
            if !candidate.channels.contains(&index) {
                let n = candidate.channels.len();
                candidate.channels.push(index);
                for row in &mut candidate.matrix {
                    row.push(0.);
                }
                let mut row = vec![0.; n + 1];
                row[n] = 1.;
                candidate.matrix.push(row);
                if let Some(weights) = &mut candidate.weights {
                    weights.push(1.);
                }
            }
        }
    }
    for (source, target) in pairs {
        let source = candidate
            .channels
            .iter()
            .position(|i| *i == source)
            .unwrap();
        let target = candidate
            .channels
            .iter()
            .position(|i| *i == target)
            .unwrap();
        candidate.matrix[target][source] = ratio;
    }
    candidate.validate(original.channels.len())?;
    Ok(candidate)
}
