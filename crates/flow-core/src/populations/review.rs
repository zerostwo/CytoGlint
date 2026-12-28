//! Per-worker, one-sample preview cache. Only immutable queries may reuse it.
//! The wrapped session stays private so even new mutable entry points invalidate
//! the fit before a change (including failed imports, undo and sample switches).
use super::*;
use std::ops::{Deref, DerefMut};

struct Review {
    key: Vec<u8>,
    k: f64,
    background: Option<immune::Background>,
    plan: Proposal,
}

#[derive(Default)]
pub(crate) struct ReviewSession {
    inner: Session,
    last: Option<Review>,
}

impl Deref for ReviewSession {
    type Target = Session;

    fn deref(&self) -> &Session {
        &self.inner
    }
}

impl DerefMut for ReviewSession {
    fn deref_mut(&mut self) -> &mut Session {
        self.last = None;
        &mut self.inner
    }
}

// Compare the complete typed request except k, which controls only the contour.
fn key(payload: &Value) -> Result<(Input, Vec<u8>, f64), String> {
    let mut input: Input =
        serde_json::from_value(payload["input"].clone()).map_err(|e| e.to_string())?;
    let k = input.tumor.take();
    let bytes = serde_json::to_vec(&input).map_err(|e| e.to_string())?;
    input.tumor = k;
    Ok((input, bytes, k.ok_or("Missing strictness")?))
}

impl ReviewSession {
    pub(crate) fn preview(&mut self, payload: Value) -> Result<Value, String> {
        if payload["input"]["tumor"].is_null() {
            return self.inner.population_preview(payload);
        }
        let (input, key, k) = key(&payload)?;
        let mut background = None;
        if let Some(old) = self.last.take().filter(|r| r.key == key) {
            if old.k == k {
                let report = old.plan.report.clone();
                self.last = Some(old);
                return Ok(report);
            }
            background = old.background;
        }
        let sample = self
            .inner
            .samples
            .iter()
            .find(|s| s.id == input.sample_id)
            .ok_or("Missing sample")?;
        let plan = self
            .inner
            .propose_populations(sample, &input, &mut background)?;
        let report = plan.report.clone();
        self.last = Some(Review {
            key,
            k,
            background,
            plan,
        });
        Ok(report)
    }

    pub(crate) fn dispatch(&mut self, command: &str, payload: Value) -> Result<Value, String> {
        let previous = self.last.take();
        if command == "smart_population_apply" && !payload["input"]["tumor"].is_null() {
            if let Some(old) = previous {
                let (_, key, k) = key(&payload)?;
                if old.key == key && old.k == k {
                    // Still checks the preview token, active sample and metadata.
                    return self.inner.apply_review(payload, Some(old.plan));
                }
            }
        }
        self.inner.dispatch(command, payload)
    }
}
