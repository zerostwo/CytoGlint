//! Source-only inspection of embedded spectral setup records. Decoding a setup
//! is not execution: callers must not replace an accepted model with this report.
use crate::{fcs_spectral_wire, model::Dataset, session::Session};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn inspect(data: &Dataset) -> Value {
    match fcs_spectral_wire::decode(&data.metadata) {
        Ok(Some(metadata)) => json!({
            "status": "decoded",
            "scope": "original_file_metadata",
            "model_applied": false,
            "metadata": metadata,
        }),
        Ok(None) => json!({
            "status": "absent", "scope": "original_file_metadata",
            "model_applied": false, "metadata": null,
        }),
        Err(error) => json!({
            "status": "invalid", "scope": "original_file_metadata",
            "model_applied": false, "metadata": null, "error": error,
        }),
    }
}

/// Decode only the immutable instrument record; this never authorizes a model.
pub fn inspect_instrument(data: &Dataset) -> Value {
    match crate::fcs_native_acquisition::instrument_source(data) {
        Ok(None) => {
            json!({"status":"absent", "scope":"original_file_metadata", "model_applied":false})
        }
        Ok(Some(source)) => {
            json!({"status":"decoded", "scope":"original_file_metadata", "model_applied":false,
            "instrument":source.instrument,"source":source.provenance})
        }
        Err(error) => {
            json!({"status":"invalid", "scope":"original_file_metadata", "model_applied":false, "error":error})
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    sample_id: String,
}

impl Session {
    pub(crate) fn inspect_fcs_instrument(&self, payload: Value) -> Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Instrument inspection sample is missing")?;
        Ok(
            json!({"sample_id":sample.id,"source_name":sample.original.name,"inspection":inspect_instrument(&sample.original)}),
        )
    }
    pub(crate) fn inspect_fcs_spectral(&self, payload: Value) -> Result<Value, String> {
        let request: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == request.sample_id)
            .ok_or("Spectral import inspection sample is missing")?;
        Ok(
            json!({"sample_id": sample.id, "source_name": sample.original.name,
            "inspection": inspect(&sample.original)}),
        )
    }
}
