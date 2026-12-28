//! Project-owned bivariate display preferences, separate from scientific drafts.
use crate::session::Session;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BiVariateSettings {
    pub is_height: bool,
    pub show_matrix: bool,
    pub hide_af: bool,
    pub max_events: usize,
    pub quick: bool,
    pub plot_type: String,
    #[serde(
        default = "crate::contour::default_percent",
        skip_serializing_if = "crate::contour::is_default_percent"
    )]
    pub contour_percent: u8,
    pub layout: String,
    pub live: bool,
    pub zoom: f64,
}

impl Default for BiVariateSettings {
    fn default() -> Self {
        Self {
            is_height: true,
            show_matrix: true,
            hide_af: true,
            max_events: 50_000,
            quick: false,
            plot_type: "density".into(),
            contour_percent: crate::contour::default_percent(),
            layout: "all".into(),
            live: true,
            zoom: 0.5,
        }
    }
}

impl BiVariateSettings {
    pub fn validate(&self) -> Result<(), String> {
        if self.max_events > crate::model::MAX_VALUES {
            return Err("Bivariate preview event limit must be between 0 and 100000000".into());
        }
        if !matches!(self.plot_type.as_str(), "scatter" | "density" | "contour") {
            return Err("Bivariate display plot type must be scatter, density or contour".into());
        }
        crate::contour::validate_percent(self.contour_percent)?;
        if !matches!(self.layout.as_str(), "all" | "anchor") {
            return Err("Bivariate display layout must be all or anchor".into());
        }
        // The source exposes a 20% minimum. 100% is our bounded UI policy;
        // the vendor slider's external-library default maximum is unverified.
        if !self.zoom.is_finite() || !(0.2..=1.0).contains(&self.zoom) {
            return Err("Bivariate plot size must be between 20% and 100%".into());
        }
        Ok(())
    }
}

impl Session {
    pub(crate) fn bivariate_settings_command(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let settings = if command == "open_bivariate_settings" {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Open {
                profile: Option<BiVariateSettings>,
            }
            let input: Open = serde_json::from_value(payload).map_err(|e| e.to_string())?;
            if let Some(profile) = &input.profile {
                profile.validate()?;
            }
            let current = self.bivariate_settings.clone().unwrap_or_default();
            current.validate()?;
            // The inspected document uses equality with all defaults as its
            // empty sentinel, so even a saved default document inherits profile.
            if current == BiVariateSettings::default() {
                input.profile.unwrap_or_default()
            } else {
                current
            }
        } else {
            serde_json::from_value(payload).map_err(|e| e.to_string())?
        };
        settings.validate()?;
        let response = serde_json::to_value(&settings).map_err(|e| e.to_string())?;
        // No sample data, plot metadata, history or IDs change. In particular,
        // an existing scientific draft baseline remains valid after display edits.
        self.bivariate_settings = Some(settings);
        Ok(response)
    }
}
