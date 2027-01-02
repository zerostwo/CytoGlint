//! Server-only acceleration. A channel is never split across workers; copy
//! original f32s in row order and invoke the same summarizer on each column.
use crate::{model::Dataset, stats::summarize_population};
use serde_json::Value;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_namespace = globalThis, js_name = flowStart)]
    fn start(channels: usize, ncf: bool) -> Result<bool, JsValue>;
    #[wasm_bindgen(catch, js_namespace = globalThis, js_name = flowColumn)]
    fn column(index: usize, values: &[f32]) -> Result<(), JsValue>;
    #[wasm_bindgen(catch, js_namespace = globalThis, js_name = flowFinish)]
    fn finish() -> Result<String, JsValue>;
}

#[wasm_bindgen]
pub fn summarize_channel(values: &[f32], ncf: bool) -> String {
    serde_json::to_string(&summarize_population(values.iter().copied(), ncf)).unwrap()
}

pub(crate) fn compute(data: &Dataset, rows: Option<&[usize]>, ncf: bool) -> Option<Vec<Value>> {
    let count = rows.map_or_else(|| data.events(), <[usize]>::len);
    let n = data.columns.len();
    if !(16_384..=2_097_152).contains(&count) || !(4..=64).contains(&n)
        || (0..n).any(|i| data.require_channels(&[i]).is_err())
    {
        return None;
    }
    // Keep at most 32 MiB of f32s in flight even for wide panels. Never
    // split a column across workers or reuse a partially successful batch.
    let mut results = Vec::with_capacity(n);
    let mut selected = Vec::with_capacity(rows.map_or(0, <[usize]>::len));
    for group in data.columns.chunks(8_388_608 / count) {
        if !start(group.len(), ncf).ok()? {
            return None;
        }
        for (i, values) in group.iter().enumerate() {
            if let Some(rows) = rows {
                selected.clear();
                selected.extend(rows.iter().map(|&row| values[row]));
                column(i, &selected).ok()?;
            } else {
                column(i, values).ok()?;
            }
        }
        let batch: Vec<Value> = serde_json::from_str(&finish().ok()?).ok()?;
        if batch.len() != group.len() || batch.iter().any(|v| v["count"].as_u64() != Some(count as u64)) {
            return None;
        }
        results.extend(batch);
    }
    Some(results)
}
