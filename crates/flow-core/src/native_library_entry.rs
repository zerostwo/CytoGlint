//! Read-only native Add entrypoint policy. This is a view, not saved science.
//! The desktop is a single-user application with library-write permission.
use crate::{
    experiment_hierarchy::ControlBinding,
    native_library_capture::{nonempty, pending},
    ncf_acquisition_calibration::NcfAcquisitionCalibration,
    ncf_saved_state::SavedField,
    session::{Sample, Session},
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
pub struct NativeLibraryEntry {
    pub visible: bool,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub target: Value,
}
impl NativeLibraryEntry {
    fn hidden(target: Value) -> Self {
        Self {
            visible: false,
            enabled: false,
            reason: None,
            target,
        }
    }
    fn disable(&mut self, reason: &str) {
        self.enabled = false;
        self.reason = Some(reason.into());
    }
}
#[derive(Debug, Default, Serialize)]
pub struct NativeLibraryEntries {
    pub specimens: BTreeMap<String, NativeLibraryEntry>,
    pub samples: BTreeMap<String, NativeLibraryEntry>,
}

fn third_party(sample: &Sample) -> Result<bool, &'static str> {
    let field = sample
        .original
        .metadata
        .get("$FLOWFORGE_NCF_SNAPSHOT")
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| {
            serde_json::from_value::<SavedField<NcfAcquisitionCalibration>>(
                v.get("saved_acquisition_calibration")?.clone(),
            )
            .ok()
        });
    let Some(SavedField::Decoded { value }) = field else {
        return Err("Native Add to Library acquisition provenance is unavailable");
    };
    let SavedField::Decoded { value } = value.channels else {
        return Err("Native Add to Library channel provenance is unavailable");
    };
    match value.third_party {
        SavedField::Decoded { value } => Ok(value),
        // The serialized private bool is false when omitted in this profile.
        SavedField::Missing => Ok(false),
        _ => Err("Native Add to Library third-party acquisition flag is unavailable"),
    }
}

impl Session {
    pub fn native_library_entry_view(&self) -> NativeLibraryEntries {
        let mut out = NativeLibraryEntries::default();
        for sample in &self.samples {
            out.samples.insert(
                sample.id.clone(),
                NativeLibraryEntry::hidden(json!({"sample_id":sample.id})),
            );
        }
        for group in &self.spectral_specimens {
            let target = json!({"specimen_id":group.id});
            let Some(native) = group.config.native_projection.as_ref() else {
                // Generic spectral fits do not establish native AutoUnmix ownership.
                out.specimens
                    .insert(group.id.clone(), NativeLibraryEntry::hidden(target));
                continue;
            };
            let mut owner = NativeLibraryEntry {
                visible: true,
                enabled: true,
                reason: None,
                target,
            };
            let Some(context) = native.rebuild.as_ref() else {
                owner.disable("Native Add to Library source context is unavailable");
                out.specimens.insert(group.id.clone(), owner);
                continue;
            };
            let owned = self.experiment_hierarchy.as_ref().and_then(|h| h.nodes.iter().find(|n|
                matches!(&n.control, Some(ControlBinding::Spectral { specimen_id }) if specimen_id == &group.id)))
                .map(|n| n.sample_ids.as_slice())
                .or_else(|| context.source_registry.as_ref().map(|r| r.sample_order.as_slice()));
            let Some(owned) = owned else {
                owner.disable("Native Add to Library source registry is unavailable");
                out.specimens.insert(group.id.clone(), owner);
                continue;
            };
            let mut any_control_spectra = false;
            for id in owned {
                let Some(sample) = self.samples.iter().find(|s| &s.id == id) else {
                    owner.disable("Native Add to Library owned control is missing");
                    continue;
                };
                let mut entry = NativeLibraryEntry {
                    visible: true,
                    enabled: true,
                    reason: None,
                    target: json!({"specimen_id":group.id,"sample_id":id}),
                };
                match third_party(sample) {
                    Ok(true) => {
                        // Specimen visibility checks HasData && IsThirdParty;
                        // the individual sample predicate has no HasData guard.
                        if sample.original.events() > 0 {
                            owner.visible = false;
                        }
                        entry.visible = false;
                    }
                    Err(reason) => {
                        if sample.original.events() > 0 {
                            owner.disable(reason);
                        }
                        entry.disable(reason);
                    }
                    Ok(false) => {}
                }
                if sample
                    .compensation_state
                    .as_ref()
                    .is_some_and(|m| m.method == "compensation")
                {
                    entry.visible = false;
                }
                if pending(sample) {
                    owner.disable(
                        "Native Add to Library requires control update or validation first",
                    );
                    entry.disable(
                        "Native Add to Library requires control update or validation first",
                    );
                }
                let unstained = native
                    .af_profile
                    .as_ref()
                    .is_some_and(|a| a.control(id).is_some());
                let ordinary = context
                    .source_registry
                    .as_ref()
                    .is_some_and(|r| r.controls.iter().any(|c| &c.sample_id == id));
                let has_setup = ordinary || unstained;
                let has_spectra = has_setup
                    && native
                        .sources
                        .get(id)
                        .is_some_and(|r| nonempty(r, unstained));
                any_control_spectra |= has_spectra;
                if !has_setup {
                    // Native dereferences a missing CompSetup here. Report unavailable
                    // rather than invent membership or reproduce a null dereference.
                    entry.disable("Native Add to Library associated control setup is unavailable");
                    entry.target = json!({"sample_id":id});
                } else if !has_spectra {
                    entry.disable("Native Add to Library source has no nonempty reference spectra");
                }
                if !entry.visible {
                    entry.enabled = false;
                }
                out.samples.insert(id.clone(), entry);
            }
            // Native enables a specimen for any saved library setup, even an
            // empty row. The picker separately filters unusable candidates.
            if context.library_order.is_empty() && !any_control_spectra {
                owner.disable("Native Add to Library source has no nonempty reference spectra");
            }
            if !owner.visible {
                owner.enabled = false;
            }
            out.specimens.insert(group.id.clone(), owner);
        }
        out
    }
}
