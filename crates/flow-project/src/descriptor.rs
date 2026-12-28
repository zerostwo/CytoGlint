use crate::{ncf::NcfDescriptor, Result};
use flow_core::{typed_events::ScalarType, typed_fcs::FcsDescriptor};
use serde::{Deserialize, Serialize};

/// FCS keeps its experimental-0 wire representation; NCF is explicitly tagged.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SourceDescriptor {
    Fcs(FcsDescriptor),
    Ncf(Box<NcfDescriptor>),
}
impl SourceDescriptor {
    pub fn events(&self) -> u64 {
        match self {
            Self::Fcs(d) => d.events,
            Self::Ncf(d) => d.events,
        }
    }
    pub fn channel_count(&self) -> usize {
        match self {
            Self::Fcs(d) => d.channels.len(),
            Self::Ncf(d) => d.layout.stored_names.len(),
        }
    }
    pub fn dtype(&self, channel: usize) -> Option<ScalarType> {
        match self {
            Self::Fcs(d) => d.channels.get(channel).map(|c| c.dtype),
            Self::Ncf(d) => d.layout.stored_names.get(channel).map(|_| d.dtype()),
        }
    }
    pub fn stage(&self) -> &'static str {
        // NCF source interpretation has not applied gains, saturation decoding,
        // compensation or residual correction. No model stage is inferred.
        "unknown"
    }
    pub(crate) fn check(&self) -> Result<()> {
        if let Self::Ncf(d) = self {
            d.check()?;
        }
        Ok(())
    }
    pub(crate) fn metadata_lengths_valid(&self, header: usize, text: usize) -> bool {
        match self {
            Self::Fcs(_) => header == 58 && text <= 16 * 1024 * 1024,
            Self::Ncf(_) => header == 16 && text <= 16 * 1024 * 1024,
        }
    }
}
