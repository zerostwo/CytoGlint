//! Optional worker transport. Only the drawing leaves the JSON response. Keep
//! the original f64 coordinates, acquisition indices and event membership.
use serde_json::Value;

pub(super) fn pack(response: &mut Value, out: &mut Vec<f64>) {
    let view = if response.get("workspace").is_some() {
        &mut response["workspace"]
    } else {
        response
    };
    let Some(plots) = view["plot_views"].as_array() else {
        return;
    };
    // Full views may carry a second copy of the active drawing. Deltas
    // already have their own reuse protocol, which must remain untouched.
    let active = plots.iter().position(|p| {
        p["id"] == view["active_plot_id"]
            && p["sample_id"] == view["active_id"]
            && p["data"].get("points").is_some()
            && p["data"] == view["plot"]
    });
    let mut mirrored = false;
    for (index, plot) in view["plot_views"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        let data = &mut plot["data"];
        let (Some(points), Some(rows)) = (data["points"].as_array(), data["indices"].as_array())
        else {
            continue;
        };
        let len = points.len();
        if len < 256 || rows.len() != len || data["shown"].as_u64() != Some(len as u64) {
            continue;
        }
        // Each block starts with [plot position, length, also active].
        let start = out.len();
        let mirror = Some(index) == active;
        out.reserve(3 + 4 * len);
        out.extend([index as f64, len as f64, u8::from(mirror) as f64]);
        for (point, row) in points.iter().zip(rows) {
            let (Some(x), Some(y), Some(selected), Some(i)) = (
                point[0].as_f64(),
                point[1].as_f64(),
                point[2].as_bool(),
                row.as_u64(),
            ) else {
                break;
            };
            if point.as_array().map(Vec::len) != Some(3) || i > u32::MAX as u64 {
                break;
            }
            out.extend([x, y, u8::from(selected) as f64, i as f64]);
        }
        if out.len() != start + 3 + 4 * len {
            // A future drawing format can still use ordinary JSON.
            out.truncate(start);
            continue;
        }
        data["points"] = Value::Array(Vec::new());
        data["indices"] = Value::Array(Vec::new());
        mirrored |= mirror;
    }
    if mirrored {
        view["plot"] = Value::Null;
    }
}
