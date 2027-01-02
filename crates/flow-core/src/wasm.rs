use crate::{
    plots::{population_queries, PreviousView},
    session::Session,
    populations::ReviewSession,
};
use wasm_bindgen::prelude::*;
mod plot_transfer;
#[wasm_bindgen]
pub struct Analyzer {
    session: ReviewSession,
    #[cfg(feature = "server-channels")]
    limits: Option<crate::acquisition_limits::Staged>,
    pending: Vec<crate::editable_fcs::Staged>,
    ncf_samples: Vec<crate::session::Sample>,
    previous: Option<PreviousView>,
    plot_transfer: Option<Vec<f64>>,
}
fn transactional(command: &str) -> bool {
    matches!(command, "smart_population_apply" | "delete_gate" | "delete_plots" | "apply_template" | "replace_sample_analysis" | "apply_plate_templates" | "apply_specimen_templates" | "apply_compensation_transfer" | "paste_sample_events" | "set_plot_populations" | "set_post_gain" | "set_sample_annotations")
}
fn js_error(e: String) -> JsValue {
    JsValue::from_str(&e)
}
fn encode(v: serde_json::Value) -> Result<String, JsValue> {
    serde_json::to_string(&v).map_err(|e| js_error(e.to_string()))
}
impl Analyzer {
    fn encode_view(&mut self, mut view: serde_json::Value) -> Result<String, JsValue> {
        if let Some(out) = self.plot_transfer.as_mut() {
            plot_transfer::pack(&mut view, out);
        }
        encode(view)
    }
    fn population_query(&mut self, command: &str, payload: &str) -> Result<String, JsValue> {
        let p =
            serde_json::from_str(payload).map_err(|e| js_error(format!("Invalid request: {e}")))?;
        if command == "smart_population_preview" {
            return encode(self.session.preview(p).map_err(js_error)?);
        }
        encode(
            population_queries::query(&self.session, command, p, self.previous.as_ref())
                .map_err(js_error)?,
        )
    }
}
#[wasm_bindgen]
impl Analyzer {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        console_error_panic_hook::set_once();
        Self {
            session: ReviewSession::default(),
            #[cfg(feature = "server-channels")]
            limits: None,
            pending: vec![],
            ncf_samples: vec![],
            previous: None,
            plot_transfer: None,
        }
    }
    pub fn dispatch(&mut self, command: &str, payload: &str) -> Result<String, JsValue> {
        if population_queries::is_query(command) {
            return self.population_query(command, payload);
        }
        let p =
            serde_json::from_str(payload).map_err(|e| js_error(format!("Invalid request: {e}")))?;
        if !transactional(command) { self.previous = None; }
        let view = self.session.dispatch(command, p).map_err(js_error)?;
        self.previous = None;
        encode(view)
    }
    /// Only the local worker opts into one binary response at a time.
    /// Other clients keep the original, self-contained JSON API.
    pub fn begin_plot_transfer(&mut self) {
        self.plot_transfer = Some(Vec::new());
    }
    pub fn take_plot_transfer(&mut self) -> Vec<f64> {
        self.plot_transfer.take().unwrap_or_default()
    }
    /// Worker-only incremental protocol. dispatch() remains self-contained.
    pub fn dispatch_interactive(
        &mut self,
        command: &str,
        payload: &str,
    ) -> Result<String, JsValue> {
        if population_queries::is_query(command) {
            return self.population_query(command, payload);
        }
        let p =
            serde_json::from_str(payload).map_err(|e| js_error(format!("Invalid request: {e}")))?;
        if transactional(command) {
            // A rejected group must retain the caller's plot delta baseline.
            if command == "set_sample_annotations" {
                let view = self.session.set_sample_annotations(p, self.previous.as_ref()).map_err(js_error)?;
                self.previous = PreviousView::capture(&self.session, &view, self.previous.take());
                return self.encode_view(view);
            }
            let view = self.session.dispatch(command,p).map_err(js_error)?;
            self.previous = PreviousView::capture(&self.session,&view,None);
            return self.encode_view(view);
        }
        let mut previous = self.previous.take();
        let view = match previous.as_mut() {
            Some(old) => old.dispatch(&mut self.session, command, p),
            None => self.session.dispatch(command, p),
        }
        .map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, previous);
        self.encode_view(view)
    }
    /// Opt-in for workers that reconstruct active aliases and membership deltas.
    /// Older open pages can still use dispatch_interactive without these markers.
    pub fn dispatch_delta(&mut self, command: &str, payload: &str) -> Result<String, JsValue> {
        // Pure coefficient resolution and detached previews do not change
        // working columns. Keep the last accepted view for Cancel and edits.
        if matches!(command, "resolve_quick_compensation" | "preview_compensation" | "preview_quick_workspace") {
            let input = serde_json::from_str(payload).map_err(|e| js_error(format!("Invalid request: {e}")))?;
            let view = self.session.dispatch(command, input).map_err(js_error)?;
            if command == "preview_quick_workspace" {
                if let Some(previous) = self.previous.as_mut() {
                    previous.remember_quick(&self.session, &view["workspace"]);
                }
            }
            return self.encode_view(view);
        }
        if command == "preview_gate" {
            let old = self.previous.as_mut()
                .ok_or_else(|| js_error("Gate preview unavailable".into()))?;
            let payload = serde_json::from_str(payload).map_err(|e| js_error(format!("Invalid request: {e}")))?;
            let deltas = std::mem::replace(&mut old.deltas, true);
            let result = self.session.dispatch_gate(command, payload, Some(old));
            old.deltas = deltas;
            return self.encode_view(result.map_err(js_error)?);
        }
        if !population_queries::is_query(command) && !transactional(command) {
            if let Some(old) = &mut self.previous {
                old.deltas = true;
            }
        }
        self.dispatch_interactive(command, payload)
    }
    pub fn stage_fcs(&mut self, name: &str, bytes: &[u8]) -> Result<(), JsValue> {
        let dataset = crate::editable_fcs::Staged::parse(name, bytes).map_err(js_error)?;
        self.pending.push(dataset);
        Ok(())
    }
    pub fn clear_staged(&mut self) {
        self.pending.clear();
    }
    pub fn finish_organized(&mut self, placement: &str) -> Result<String, JsValue> {
        let pending = std::mem::take(&mut self.pending);
        let plan = serde_json::from_str(placement).map_err(|e| js_error(format!("Invalid import plan: {e}")))?;
        let view = self.session.import_staged_with_placement(pending, Some(plan)).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    /// Explicit independent import for control setup or a user opt-out.
    pub fn finish_control_fcs(&mut self) -> Result<String, JsValue> {
        let datasets = std::mem::take(&mut self.pending);
        let view = self.session.import_staged(datasets, false).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    pub fn finish_fcs(&mut self) -> Result<String, JsValue> {
        self.previous = None;
        let view = self
            .session
            .import_staged(std::mem::take(&mut self.pending), true)
            .map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    pub fn import_fcs(&mut self, name: &str, bytes: &[u8]) -> Result<String, JsValue> {
        self.previous = None;
        let view = self.session.import_fcs(name, bytes).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    pub fn append_raw_ncf(&mut self, name: &str, bytes: &[u8], record: &str) -> Result<String, JsValue> {
        if !self.pending.is_empty() || !self.ncf_samples.is_empty() {
            return Err(js_error("Finish the pending import first".into()));
        }
        let view = self.session.append_raw_ncf(name, bytes, record).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    pub fn stage_ncf(&mut self, name: &str, bytes: &[u8], record: &str) -> Result<(), JsValue> {
        if !self.session.samples.is_empty() || !self.pending.is_empty() {
            return Err(js_error("Use a fresh NCF experiment session".into()));
        }
        self.ncf_samples.push(Session::stage_ncf_sample(name, bytes, record).map_err(js_error)?);
        Ok(())
    }
    pub fn finish_ncf(&mut self, placement: &str, start: usize) -> Result<String, JsValue> {
        if !self.session.samples.is_empty() || !self.pending.is_empty() {
            return Err(js_error("Use a fresh NCF experiment session".into()));
        }
        let plan = serde_json::from_str(placement).map_err(|e| js_error(format!("Invalid NCF placement: {e}")))?;
        let mut draft = Session::ncf_experiment(std::mem::take(&mut self.ncf_samples), plan, start)
            .map_err(js_error)?;
        draft.emission_axis_preferences = self.session.emission_axis_preferences.clone();
        let view = draft.view().map_err(js_error)?;
        self.previous = PreviousView::capture(&draft, &view, None);
        *self.session = draft;
        self.encode_view(view)
    }
    /// Accept only in a fresh worker. Publish no partially imported sample on error.
    pub fn import_ncf_review(&mut self, name: &str, bytes: &[u8], spec: &str) -> Result<String, JsValue> {
        if !self.session.samples.is_empty() || !self.pending.is_empty() {
            return Err(js_error("Use a fresh NCF review session".into()));
        }
        let draft=Session::from_ncf_review(name,bytes,spec).map_err(js_error)?;
        let cold=PreviousView::cold();
        let view=draft.view_with_previous(Some(&cold)).map_err(js_error)?;
        self.previous=PreviousView::capture(&draft,&view,Some(cold));
        *self.session=draft;
        self.encode_view(view)
    }
    pub fn export_events(&self, format: &str, gated: bool) -> Result<Vec<u8>, JsValue> {
        self.session.export_events(format, gated).map_err(js_error)
    }
    pub fn export_event_selection(&self, payload: &str) -> Result<Vec<u8>, JsValue> {
        let input = serde_json::from_str(payload).map_err(|e| js_error(e.to_string()))?;
        self.session.export_event_selection(input).map_err(js_error)
    }
    pub fn export_post_gain_events(&self, payload: &str) -> Result<Vec<u8>, JsValue> {
        let input = serde_json::from_str(payload).map_err(|e| js_error(e.to_string()))?;
        self.session.export_post_gain_events(input).map_err(js_error)
    }
    pub fn export_raw_events(&self, format: &str, gated: bool) -> Result<Vec<u8>, JsValue> {
        self.session
            .export_raw_events(format, gated)
            .map_err(js_error)
    }
    // Keep small revisions in the existing JSON format. Restoring millions
    // of JSON integers through serde_json::Value is much more expensive than
    // reading the exact same IEEE-754 words from the autosave event block.
    pub fn large_ncf_revision(&self) -> bool {
        self.session.samples.iter().any(|s| s.original.metadata.contains_key("FLOWFORGE_NCF_SD"))
            && self.session.samples.iter()
                .flat_map(|s| &s.original.columns)
                .map(Vec::len)
                .sum::<usize>() >= 16 * 1024 * 1024
    }
    pub fn export_draft(&mut self) -> Result<Vec<u8>, JsValue> {
        crate::draft::export(|| self.session.export_review_project()).map_err(js_error)
    }
    #[cfg(feature = "server-channels")]
    pub fn import_revision(&mut self, frame: Vec<u8>) -> Result<String, JsValue> {
        let (text, data) = crate::draft::unpack(frame).map_err(js_error)?;
        self.previous = None;
        let view = crate::draft::import(data, ||
            self.session.import_with_source(&text, self.limits.take())
        ).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    #[cfg(not(feature = "server-channels"))]
    pub fn import_draft(&mut self, text: &str, data: Vec<u8>) -> Result<String, JsValue> {
        self.previous = None;
        let view = crate::draft::import(data, || self.session.import_project(text)).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
    pub fn export_project(&mut self) -> Result<String, JsValue> {
        self.session.export_review_project().map_err(js_error)
    }
    /// Only the server restores a saved well against a freshly decoded source.
    #[cfg(feature = "server-channels")]
    pub fn stage_acquisition_limits(&mut self, frame: &[u8]) -> Result<(), JsValue> {
        if self.limits.is_some() || !self.session.samples.is_empty() || !self.pending.is_empty() {
            return Err(js_error("Use a fresh NCF review session".into()));
        }
        self.limits = Some(crate::acquisition_limits::Staged::new(frame).map_err(js_error)?);
        Ok(())
    }
    pub fn import_project(&mut self, text: &str) -> Result<String, JsValue> {
        self.previous = None;
        #[cfg(feature = "server-channels")]
        let view = self.session.import_with_source(text,self.limits.take()).map_err(js_error)?;
        #[cfg(not(feature = "server-channels"))]
        let view = self.session.import_project(text).map_err(js_error)?;
        self.previous = PreviousView::capture(&self.session, &view, None);
        self.encode_view(view)
    }
}
