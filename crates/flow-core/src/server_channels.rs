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
    let rows = rows?;
    let n = data.columns.len();
    if rows.len() < 16384 || !(4..=64).contains(&n)
        || rows.len().saturating_mul(n) > 8_388_608
        || (0..n).any(|i| data.require_channels(&[i]).is_err())
        || !start(n, ncf).ok()?
    {
        return None;
    }
    let mut selected = Vec::with_capacity(rows.len());
    for (i, values) in data.columns.iter().enumerate() {
        selected.clear();
        selected.extend(rows.iter().map(|&row| values[row]));
        column(i, &selected).ok()?;
    }
    let results: Vec<Value> = serde_json::from_str(&finish().ok()?).ok()?;
    if results.len() != n || results.iter().any(|v| v["count"].as_u64() != Some(rows.len() as u64)) {
        return None;
    }
    Some(results)
}
