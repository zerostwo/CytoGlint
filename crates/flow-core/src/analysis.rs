//! User-facing advanced analyses. All histograms use the complete selected population.
use crate::{advanced, cell_models, model::Dataset};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Request {
    kind: String,
    channel: usize,
    bins: usize,
    min: f64,
    max: f64,
    g1_mean: Option<f64>,
    g2_mean: Option<f64>,
    g1_sd: Option<f64>,
    g2_sd: Option<f64>,
    parent_mean: Option<f64>,
    sigma: Option<f64>,
    generations: Option<usize>,
    ratio: Option<f64>,
}
fn required(value: Option<f64>, name: &str) -> Result<f64, String> {
    value
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("请指定有限数值参数 {name}"))
}
pub fn analyze(data: &Dataset, mask: Option<&[bool]>, payload: Value) -> Result<Value, String> {
    data.validate()?;
    let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
    if !matches!(
        r.kind.as_str(),
        "histogram" | "djf" | "watson" | "proliferation"
    ) {
        return Err("未知高级分析方法".into());
    }
    if r.channel >= data.columns.len() || !(16..=512).contains(&r.bins) {
        return Err("通道无效或直方图分箱不在16至512之间".into());
    }
    data.require_channels(&[r.channel])?;
    if mask.is_some_and(|m| m.len() != data.events()) {
        return Err("门事件数不匹配".into());
    }
    let values: Vec<f32> = data.columns[r.channel]
        .iter()
        .enumerate()
        .filter(|(i, _)| mask.is_none_or(|m| m[*i]))
        .map(|(_, v)| {
            if r.kind == "proliferation" {
                if *v > 0.0 {
                    v.log10()
                } else {
                    f32::NAN
                }
            } else {
                *v
            }
        })
        .collect();
    let h = advanced::histogram(&values, r.bins, r.min, r.max)?;
    let x: Vec<f64> = h.edges.windows(2).map(|p| (p[0] + p[1]) * 0.5).collect();
    let counts: Vec<f64> = h.counts.iter().map(|n| *n as f64).collect();
    let total = h.included as f64;
    let width = (r.max - r.min) / r.bins as f64;
    if r.kind != "histogram" && total < 100.0 {
        return Err("拟合范围内至少需要100个事件；请检查通道、门和范围".into());
    }
    let result = match r.kind.as_str() {
        "histogram" => Value::Null,
        "djf" | "watson" => {
            let m1 = required(r.g1_mean, "G1 mean")?;
            let m2 = required(r.g2_mean, "G2 mean")?;
            let sd1 = required(r.g1_sd, "G1 SD")?;
            let sd2 = required(r.g2_sd, "G2 SD")?;
            if m1 <= 0.0
                || m1 <= r.min
                || m2 >= r.max
                || m1 >= m2
                || sd1 < width * 0.25
                || sd2 < width * 0.25
                || sd1 > (m2 - m1) * 0.4
                || sd2 > (m2 - m1) * 0.4
            {
                return Err(
                    "G1/G2均值须为正、在范围内且有序，SD须介于1/4分箱宽度和两峰间距的40%之间"
                        .into(),
                );
            }
            if r.kind == "djf" {
                let p = advanced::DjfParameters {
                    g1_area: total * 0.6,
                    g2_area: total * 0.2,
                    s_area: total * 0.2,
                    g1_mean: m1,
                    g2_mean: m2,
                    g1_sd: sd1,
                    g2_sd: sd2,
                    s_shape: [1.0, 1.0, 1.0],
                };
                let gap = m2 - m1;
                let bounds = advanced::DjfBounds {
                    lower: [
                        0.0,
                        0.0,
                        0.0,
                        (m1 - gap * 0.2).max(width * 0.01),
                        m2 - gap * 0.2,
                        width * 0.25,
                        width * 0.25,
                    ],
                    upper: [
                        total * 2.0,
                        total * 2.0,
                        total * 2.0,
                        m1 + gap * 0.2,
                        m2 + gap * 0.2,
                        gap * 0.4,
                        gap * 0.4,
                    ],
                };
                serde_json::to_value(advanced::fit_djf(
                    &x,
                    &counts,
                    &p,
                    &bounds,
                    &advanced::DjfFitOptions::default(),
                )?)
                .map_err(|e| e.to_string())?
            } else {
                let p = cell_models::WatsonParameters {
                    g1: cell_models::GaussianPeak {
                        area: total * 0.6,
                        mean: m1,
                        sd: sd1,
                    },
                    g2: cell_models::GaussianPeak {
                        area: total * 0.2,
                        mean: m2,
                        sd: sd2,
                    },
                    shift1: -1.0,
                    shift2: 1.0,
                };
                serde_json::to_value(cell_models::fit_watson(
                    &x,
                    &counts,
                    &p,
                    &cell_models::WatsonOptions::default(),
                )?)
                .map_err(|e| e.to_string())?
            }
        }
        "proliferation" => {
            let n = r.generations.ok_or("请指定峰数 generations（含第0代）")?;
            let ratio = required(r.ratio, "ratio")?;
            let parent_mean = required(r.parent_mean, "parent_mean")?;
            let sigma = required(r.sigma, "sigma")?;
            if !(1..=16).contains(&n)
                || !(0.45..=0.55).contains(&ratio)
                || parent_mean >= r.max
                || parent_mean <= r.min
                || parent_mean + (n - 1) as f64 * ratio.log10() <= r.min
                || sigma < width * 0.25
            {
                return Err(
                    "请检查峰数(1–16)、稀释比(0.45–0.55)、log10范围和SD；所有初始峰须在范围内"
                        .into(),
                );
            }
            let p = cell_models::ProliferationModel::Standard {
                areas: vec![total / n as f64; n],
                parent_mean,
                spacing: -ratio.log10(),
                sigma,
            };
            serde_json::to_value(cell_models::fit_proliferation(
                &x,
                &counts,
                &p,
                &cell_models::ProliferationFitOptions::default(),
            )?)
            .map_err(|e| e.to_string())?
        }
        _ => return Err("未知高级分析方法".into()),
    };
    Ok(
        json!({"kind":r.kind,"channel":r.channel,"channel_name":data.channels[r.channel].name,
        "coordinate_space":if r.kind=="proliferation" {"log10_intensity"} else {"raw_intensity"},
        "parameter_units":if r.kind=="proliferation" {"min,max,parent_mean,sigma are log10 intensity; ratio is linear fluorescence dilution"} else {"min,max,means,SDs use original channel intensity units; fitted areas are events"},
        "bin_width":width,"selected_events":values.len(),"x":x,"counts":counts,"included":h.included,"excluded":h.excluded,"result":result}),
    )
}
