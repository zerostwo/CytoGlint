//! Saved automatic and local-control baselines, not inferred load-time state.
//! Invalid auxiliary records do not erase an independently readable applied model.
use crate::{
    ncf_compensation::{self, NcfMatrix},
    ncf_spectral::{self, NcfSpectral},
    nrbf::{Class, Document, Value},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SavedField<T> {
    #[default]
    Missing,
    Null,
    Decoded {
        value: T,
    },
    Invalid {
        error: String,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct NcfSavedStates {
    pub auto_ordinary: SavedField<NcfMatrix>,
    pub control_ordinary: SavedField<NcfMatrix>,
    pub control_auto_ordinary: SavedField<NcfMatrix>,
    pub control_residual: SavedField<NcfMatrix>,
    pub control_spectral: SavedField<NcfSpectral>,
    pub manual_validate_parameters: SavedField<Vec<String>>,
    /// Original values remain in the archived NRBF Graph/ExpGraph.
    pub unprojected_fields: Vec<String>,
}

fn field<T>(
    doc: &Document,
    c: &Class,
    name: &str,
    parse: impl FnOnce(&Value) -> Result<T, String>,
) -> SavedField<T> {
    let Some(value) = c.member(name) else {
        return SavedField::Missing;
    };
    let parsed = (|| {
        let value = doc.resolve(value)?;
        if matches!(value, Value::Null) {
            Ok(None)
        } else {
            parse(value).map(Some)
        }
    })();
    match parsed {
        Ok(None) => SavedField::Null,
        Ok(Some(value)) => SavedField::Decoded { value },
        Err(error) => SavedField::Invalid { error },
    }
}

pub(crate) fn inspect(doc: &Document, c: &Class) -> NcfSavedStates {
    let matrix = |name| field(doc, c, name, |v| ncf_compensation::matrix(doc, v));
    // The common mode/weight model belongs to the enclosing Compensation;
    // the reference vectors come only from _controlRefSpectras.
    let control_spectral = field(doc, c, "_controlRefSpectras", |_| {
        ncf_spectral::inspect_control_class(doc, c)?
            .ok_or_else(|| "Missing local control reference snapshot".into())
    });
    const MODELED: &[&str] = &[
        "_id",
        "_unmixType",
        "_compMatrix",
        "_compMatrixForUnmixed",
        "_refSpectras",
        "_channelWeightModelss",
        "_autoCalCompMatrix",
        "_controlCompMatrix",
        "_controlAutoCalCompMatrix",
        "_controlCompMatrixForUnmixed",
        "_controlRefSpectras",
        "_needManualValidateDiffParas",
        "_enableLink",
        "_expired",
        "_linkExpired",
        "_needManualUpdate",
        "_needManualValidate",
        "_needManualUnmix",
        "_unmixExpired",
        "_syncExpiredFromSpecimenToControlSample",
        "_needManualSyncFromSpecimenToControlSample",
        "_needManualSyncFromSampleToControlSpecimen",
    ];
    NcfSavedStates {
        auto_ordinary: matrix("_autoCalCompMatrix"),
        control_ordinary: matrix("_controlCompMatrix"),
        control_auto_ordinary: matrix("_controlAutoCalCompMatrix"),
        control_residual: matrix("_controlCompMatrixForUnmixed"),
        control_spectral,
        manual_validate_parameters: field(doc, c, "_needManualValidateDiffParas", |v| {
            ncf_compensation::names(doc, v)
        }),
        unprojected_fields: c
            .metadata
            .member_names
            .iter()
            .filter(|name| !MODELED.contains(&name.as_str()))
            .cloned()
            .collect(),
    }
}
