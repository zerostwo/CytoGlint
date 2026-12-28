//! Translate a verified saved spectral operator into the editable scientific model.
use crate::{ncf_spectral::NcfSpectralReport, Result};
use flow_core::{
    compensation::{
        BackgroundAddback, CompensationState, SpectralBackground, SpectralBasis, SpectralBasisKind,
    },
    model::{Channel, Dataset},
    ncf_compensation::NcfMatrix,
    ncf_spectral::SpectralPulse,
};

pub(crate) fn snapshot(
    report: &NcfSpectralReport,
    original: &Dataset,
) -> Result<CompensationState> {
    if report.projection_status != "decoded" {
        return Err(
            "NCF spectral references cannot be restored completely; no workspace was created"
                .into(),
        );
    }
    let mut pulses = vec![];
    for pulse in [&report.height, &report.area] {
        match pulse.status.as_str() {
            "ready" => pulses.push(
                pulse
                    .prepared
                    .as_ref()
                    .ok_or("Missing prepared NCF spectrum")?,
            ),
            "absent" => {}
            _ => {
                return Err(
                    format!("NCF spectral pulse cannot be restored: {}", pulse.message).into(),
                )
            }
        }
    }
    if pulses.is_empty() {
        return Err("NCF spectral snapshot has no usable reference outputs".into());
    }
    let detectors = pulses.iter().map(|p| p.input_indices.len()).sum();
    let sources = pulses.iter().map(|p| p.output_names.len()).sum();
    let method = if pulses.iter().any(|p| p.method == "wls_event") {
        "wls_event"
    } else {
        "ls"
    };
    let mut state = CompensationState {
        channels: vec![],
        matrix: vec![vec![0.; sources]; detectors],
        method: method.into(),
        weights: None,
        event_weight_models: (method == "wls_event").then(Vec::new),
        source_channels: Some(vec![]),
        residual_matrix: None,
        spectral_background: None,
        spectral_bases: Some(vec![]),
        residual_full_matrix: false,
    };
    let mut background = vec![];
    let mut addback = vec![];
    let mut row = 0;
    let mut column = 0;
    for p in pulses {
        let n = p.input_indices.len();
        let m = p.output_names.len();
        state.channels.extend(&p.input_indices);
        for (i, values) in p.mixing.iter().enumerate() {
            state.matrix[row + i][column..column + m].copy_from_slice(values);
        }
        for (j, name) in p.output_names.iter().enumerate() {
            let channel = &original.channels[p.input_indices[p.normalization_indices[j]]];
            state.source_channels.as_mut().unwrap().push(Channel {
                name: name.clone(),
                label: name.clone(),
                range: channel.range,
            });
        }
        state.spectral_bases.as_mut().unwrap().push(SpectralBasis {
            basis: match p.pulse {
                SpectralPulse::Height => SpectralBasisKind::Height,
                SpectralPulse::Area => SpectralBasisKind::Area,
            },
            detector_indices: (row..row + n).collect(),
            source_indices: (column..column + m).collect(),
        });
        if let Some(weights) = &mut state.event_weight_models {
            weights.extend(p.weights.clone());
        }
        background.extend(&p.detector_background);
        addback.extend(&p.output_addback);
        row += n;
        column += m;
    }
    state.spectral_background = Some(SpectralBackground {
        detector_values: background,
        addback: BackgroundAddback::Explicit { values: addback },
    });
    match report.residual.status.as_str() {
        "ready" => {
            let operator = report
                .residual
                .operator
                .as_ref()
                .ok_or("Missing saved NCF residual operator")?;
            let spillover = NcfMatrix {
                parameters: operator.parameters.clone(),
                negative_inverse: operator
                    .coefficients
                    .iter()
                    .map(|r| r.iter().map(|x| -x).collect())
                    .collect(),
                disabled_parameters: vec![],
                hidden_parameters: vec![],
                unsupported_fields: vec![],
                metadata_fields: vec![],
            }
            .spillover()?;
            let indices = report
                .residual
                .input_indices
                .iter()
                .copied()
                .collect::<Option<Vec<_>>>()
                .ok_or("NCF residual snapshot requires missing dye outputs")?;
            let mut full: Vec<Vec<f64>> = (0..sources)
                .map(|i| (0..sources).map(|j| if i == j { 1. } else { 0. }).collect())
                .collect();
            for (i, &target) in indices.iter().enumerate() {
                for (j, &source) in indices.iter().enumerate() {
                    full[target][source] = spillover[i][j];
                }
            }
            state.residual_matrix = Some(full);
            state.residual_full_matrix = true;
        }
        // Absence means no residual stage, not recovery of an archived identity model.
        "absent" | "empty" => {}
        _ => {
            return Err(
                "NCF saved residual cannot be restored completely; no workspace was created".into(),
            )
        }
    }
    state.validate(original.channels.len())?;
    Ok(state)
}
