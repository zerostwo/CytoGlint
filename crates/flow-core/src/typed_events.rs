//! Lossless source words. Scientific interpretation is a separate operation.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScalarType {
    U8,
    U16,
    U32,
    U64,
    I32,
    I64,
    F32,
    F64,
}

impl ScalarType {
    pub fn width(self) -> usize {
        match self {
            Self::U8 => 1,
            Self::U16 => 2,
            Self::U32 | Self::I32 | Self::F32 => 4,
            Self::U64 | Self::I64 | Self::F64 => 8,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::U8 => "u8",
            Self::U16 => "u16",
            Self::U32 => "u32",
            Self::U64 => "u64",
            Self::I32 => "i32",
            Self::I64 => "i64",
            Self::F32 => "f32",
            Self::F64 => "f64",
        }
    }
}

/// Canonical little-endian words, including float NaN payloads and signed zero.
/// No range masking, gain, time conversion, or compensation has been applied.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ColumnBlock {
    dtype: ScalarType,
    bytes: Vec<u8>,
}

impl ColumnBlock {
    pub fn new(dtype: ScalarType, bytes: Vec<u8>) -> Result<Self, String> {
        if !bytes.len().is_multiple_of(dtype.width()) {
            return Err("Typed column byte length is not divisible by its word width".into());
        }
        Ok(Self { dtype, bytes })
    }
    pub fn dtype(&self) -> ScalarType {
        self.dtype
    }
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
    pub fn len(&self) -> usize {
        self.bytes.len() / self.dtype.width()
    }
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
    pub fn slice(&self, start: usize, count: usize) -> Result<Self, String> {
        let end = start.checked_add(count).ok_or("Event interval overflow")?;
        if end > self.len() {
            return Err("Event interval exceeds column".into());
        }
        Self::new(
            self.dtype,
            self.bytes[start * self.dtype.width()..end * self.dtype.width()].to_vec(),
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventBatch {
    pub first_event: u64,
    pub columns: Vec<ColumnBlock>,
}

impl EventBatch {
    pub fn events(&self) -> Result<usize, String> {
        let len = self.columns.first().ok_or("Batch has no columns")?.len();
        if self.columns.iter().any(|c| c.len() != len) {
            return Err("Batch columns have unequal event counts".into());
        }
        self.first_event
            .checked_add(len as u64)
            .ok_or("Event ordinal overflow")?;
        Ok(len)
    }
}
