//! Source-derived acquisition contexts and acquired-sample reference previews.
use crate::{
    digest,
    ncf::NcfDescriptor,
    ncf_calibration::{NcfCalibrationOperation, NcfCalibrationRequest},
    ncf_spectral::NcfSpectralReport,
    Project, Result, SourceDescriptor,
};
use flow_core::{
    ncf_acquisition_effective::{self, NcfEffectiveAcquisition},
    ncf_saved_state::SavedField,
    ncf_spectral::{NcfSpectral, SavedReferencePulse, SavedReferenceSpectra},
    ncf_spectral_transition::{self, SavedGainTarget},
};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize)]
pub struct NcfEffectiveAcquisitionReport {
    pub recipe: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub stream_id: String,
    pub context: NcfEffectiveAcquisition,
}
#[derive(Debug, Clone, Serialize)]
pub struct NcfAcquiredBasis {
    pub recipe: String,
    pub stream_id: String,
    pub source_sha256: String,
    pub graph_sha256: String,
    pub context_sha256: String,
    pub qc_origin: String,
    pub diagnostics: Vec<String>,
}
/// Preserve independently resolved acquired evidence without selecting a source
/// specimen or filling absent recipient QC from a copied reference.
pub(crate) fn native_sample_acquisition(
    report: &NcfEffectiveAcquisitionReport,
) -> flow_core::native_acquisition::NativeAcquisition {
    fn map<T, U>(field: &SavedField<T>, f: impl FnOnce(&T) -> SavedField<U>) -> SavedField<U> {
        match field {
            SavedField::Missing => SavedField::Missing,
            SavedField::Null => SavedField::Null,
            SavedField::Invalid { error } => SavedField::Invalid {
                error: error.clone(),
            },
            SavedField::Decoded { value } => f(value),
        }
    }
    fn optional<T: Clone>(value: &Option<T>) -> SavedField<T> {
        value
            .as_ref()
            .map_or(SavedField::Null, |value| SavedField::Decoded {
                value: value.clone(),
            })
    }
    let acquisition = &report.context;
    let mut detector_channels = BTreeMap::new();
    let mut layout_errors = Vec::new();
    for (family, channels, parameters) in [
        (
            "height",
            &acquisition.selection.height_channels,
            &acquisition.selection.height_parameters,
        ),
        (
            "area",
            &acquisition.selection.area_channels,
            &acquisition.selection.area_parameters,
        ),
    ] {
        match (channels, parameters) {
            (
                SavedField::Decoded { value: channels },
                SavedField::Decoded { value: parameters },
            ) if channels.len() == parameters.len() => {
                for (channel, parameter) in channels.iter().zip(parameters) {
                    if channel.is_empty()
                        || parameter.is_empty()
                        || detector_channels.contains_key(parameter)
                    {
                        layout_errors
                            .push(format!("Invalid or duplicate {family} detector identity"));
                    } else {
                        detector_channels.insert(parameter.clone(), channel.clone());
                    }
                }
            }
            _ => layout_errors.push(format!("Unresolved {family} physical acquisition layout")),
        }
    }
    // An ambiguous layout must not be admitted merely because a useful subset
    // happened to parse. Keep its original field states in source provenance.
    if !layout_errors.is_empty() {
        detector_channels.clear();
    }
    flow_core::native_acquisition::NativeAcquisition {
        detector_channels,
        linear_gain: acquisition.linear_gain.clone(),
        channel_gains: map(&acquisition.gains, |g| SavedField::Decoded {
            value: g.channel_gains.clone(),
        }),
        height_qc: map(&acquisition.qc, |q| optional(&q.height)),
        area_qc: map(&acquisition.qc, |q| optional(&q.area)),
        laser_powers: map(&acquisition.lasers, |l| optional(&l.target.laser_powers)),
        laser_power_percentages: map(&acquisition.lasers, |l| {
            optional(&l.target.laser_power_percentages)
        }),
        provenance: serde_json::json!({
            "recipe":"ncf-native-acquisition-v1",
            "source_sha256":report.source_sha256,
            "graph_sha256":report.graph_sha256,
            "stream_id":report.stream_id,
            "layout":acquisition.selection,
            "layout_errors":layout_errors,
            "diagnostics":acquisition.diagnostics,
            "qc_origin":"saved-recipient-acquisition",
            "source_qc":acquisition.source_qc
        }),
    }
}

fn required<'a, T>(v: &'a SavedField<T>, name: &str) -> Result<&'a T> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        SavedField::Invalid { error } => {
            Err(format!("Acquisition {name} unavailable: {error}").into())
        }
        _ => Err(format!("Acquisition {name} unavailable: missing or null").into()),
    }
}
fn saved_qc(pulse: &Option<SavedReferencePulse>) -> Result<Option<BTreeMap<String, f64>>> {
    let p = pulse
        .as_ref()
        .ok_or("Saved reference pulse missing for acquisition QC fallback")?;
    match &p.channel_parameter_qc_gain_coefficients {
        SavedField::Null => Ok(None),
        other => Ok(Some(
            required(other, "saved reference QC fallback")?.clone(),
        )),
    }
}
fn references(model: &NcfSpectral) -> SavedReferenceSpectra {
    SavedReferenceSpectra {
        calibration: model.calibration.clone(),
        height: model.height.clone(),
        area: model.area.clone(),
        disabled_dyes: model.disabled_dyes.clone(),
        unstained_controls: model.unstained_controls.clone(),
        active_unstained_owner: model.active_unstained_owner.clone(),
        archived_metadata_fields: model.archived_metadata_fields.clone(),
    }
}
// Only used on a freshly parsed archived graph. Missing fields in older JSON
// projections remain unknown to the general explicit-calibration API.
pub(crate) fn restore_reference_defaults(model: &mut NcfSpectral, diagnostics: &mut Vec<String>) {
    fn null_default<T>(field: &mut SavedField<T>, name: &str, diagnostics: &mut Vec<String>) {
        if matches!(field, SavedField::Missing) {
            *field = SavedField::Null;
            diagnostics.push(format!(
                "Missing saved reference {name}: restored native null default in preview"
            ));
        }
    }
    null_default(
        &mut model.calibration.laser_powers,
        "laser_powers",
        diagnostics,
    );
    null_default(
        &mut model.calibration.laser_power_percentages,
        "laser_power_percentages",
        diagnostics,
    );
    null_default(
        &mut model.calibration.channel_gains,
        "channel_gains",
        diagnostics,
    );
    for (name, pulse) in [
        ("height QC", &mut model.height),
        ("area QC", &mut model.area),
    ] {
        if let Some(pulse) = pulse {
            null_default(
                &mut pulse.channel_parameter_qc_gain_coefficients,
                name,
                diagnostics,
            );
        }
    }
}
fn empty(pulse: &Option<SavedReferencePulse>) -> bool {
    pulse.as_ref().is_none_or(|p| {
        p.channels.is_empty()
            || p.channel_parameters.is_empty()
            || (!p.spectra.iter().any(|s| {
                s.dye.as_ref().is_some_and(|v| !v.is_empty())
                    && s.parameter.as_ref().is_some_and(|v| !v.is_empty())
                    && s.values.as_ref().is_some_and(|v| !v.is_empty())
            }) && !p.backgrounds.iter().any(|s| {
                [&s.name, &s.parameter, &s.unstained_owner]
                    .iter()
                    .all(|v| v.as_ref().is_some_and(|v| !v.is_empty()))
                    && s.values.as_ref().is_some_and(|v| !v.is_empty())
            }))
    })
}

impl Project {
    pub fn ncf_effective_acquisition_report(
        &self,
        stream: &str,
    ) -> Result<NcfEffectiveAcquisitionReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        self.effective_acquisition_in_snapshot(stream, &d)
    }
    fn effective_acquisition_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
    ) -> Result<NcfEffectiveAcquisitionReport> {
        let graph = self.ncf_graph(stream, d)?;
        if !d.layout.graph_present {
            return Err("No source SampleGraph for acquisition context".into());
        }
        let source_sha256 = self.conn.query_row(
            "SELECT source_sha256 FROM streams WHERE id=?1",
            [stream],
            |r| r.get(0),
        )?;
        Ok(NcfEffectiveAcquisitionReport {
            recipe: "ncf-effective-acquisition-v1".into(),
            source_sha256,
            graph_sha256: digest(&graph),
            stream_id: stream.into(),
            context: ncf_acquisition_effective::resolve_graph(&graph)?,
        })
    }
    pub fn ncf_acquired_spectral_report(
        &self,
        stream: &str,
        owner: Option<i32>,
    ) -> Result<NcfSpectralReport> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let SourceDescriptor::Ncf(d) = self.descriptor(stream)? else {
            return Err("Expected NCF stream".into());
        };
        let mut report = self.ncf_spectral_in_snapshot(stream, &d, owner)?;
        self.apply_acquisition_in_snapshot(stream, &d, &mut report)?;
        Ok(report)
    }
    pub(crate) fn apply_acquisition_in_snapshot(
        &self,
        stream: &str,
        d: &NcfDescriptor,
        report: &mut NcfSpectralReport,
    ) -> Result<()> {
        // Every imported stream is bound to a saved SampleData row. Native
        // HasData tests SampleData != null, independently of the event count.
        let context = self.effective_acquisition_in_snapshot(stream, d)?;
        let mut model = report
            .model
            .clone()
            .ok_or("No saved reference model to calibrate")?;
        let mut diagnostics = context.context.diagnostics.clone();
        restore_reference_defaults(&mut model, &mut diagnostics);
        let lasers = required(&context.context.lasers, "laser context")?;
        let after_laser =
            ncf_spectral_transition::validate_lasers(&references(&model), &lasers.target)?;
        let mut operations = vec![NcfCalibrationOperation::Lasers(lasers.target.clone())];
        diagnostics.extend(lasers.diagnostics.clone());
        let qc_origin;
        if empty(&after_laser.references.height) && empty(&after_laser.references.area) {
            qc_origin = "not_required_empty_references";
            diagnostics
                .push("Acquired gain wrapper skips empty references after laser validation".into());
        } else {
            let gains = required(&context.context.gains, "channel gains")?;
            let qc = required(&context.context.qc, "QC context")?;
            let linear_gain = *required(&context.context.linear_gain, "gain representation")?;
            diagnostics.extend(gains.diagnostics.clone());
            for channel in &gains.channels {
                diagnostics.extend(channel.diagnostics.clone());
            }
            diagnostics.extend(qc.diagnostics.clone());
            let (height_qc, area_qc) = if qc.height.is_none() && qc.area.is_none() {
                qc_origin = "retained_reference_maps";
                (
                    saved_qc(&after_laser.references.height)?,
                    saved_qc(&after_laser.references.area)?,
                )
            } else {
                qc_origin = "saved_acquisition_rows";
                (qc.height.clone(), qc.area.clone())
            };
            operations.push(NcfCalibrationOperation::Gains(SavedGainTarget {
                linear_gain,
                channel_gains: Some(gains.channel_gains.clone()),
                height_qc,
                area_qc,
            }));
        }
        let basis = NcfAcquiredBasis {
            recipe: "ncf-acquired-reference-validation-v1".into(),
            stream_id: stream.into(),
            source_sha256: context.source_sha256,
            graph_sha256: context.graph_sha256,
            context_sha256: digest(&serde_json::to_vec(&context.context)?),
            qc_origin: qc_origin.into(),
            diagnostics,
        };
        let original = report.model.replace(model);
        if let Err(error) = Self::calibrate_spectral_report(
            report,
            &d.layout.stored_names,
            &NcfCalibrationRequest {
                owner_id: report.model_owner_id,
                operations,
            },
        ) {
            report.model = original;
            return Err(error);
        }
        report.recipe = "ncf-acquired-spectral-v1".into();
        report
            .calibration
            .as_mut()
            .ok_or("Missing calibration audit")?
            .acquired_basis = Some(basis);
        report.limitations=vec![
            "Saved acquired-stream calibration: laser validation followed by the acquired gain/QC wrapper; no machine-global defaults".into(),
            "No live source selection, owner aggregation, native load-trigger inference or automatic gate fitting".into(),
            "Source data, accepted models and residual coefficients are unchanged; unknown required instrument fields remain unavailable".into(),
        ];
        Ok(())
    }
}
