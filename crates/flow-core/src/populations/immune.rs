//! Exploratory enrichment for a minority population in a background-dominated
//! sample. No assumption of a fixed positive fraction, viability or lineage.
use super::*;
use crate::{
    gates::Shape,
    smart::{quality_gate, QcInput, QualityGate},
};

const STEP: f64 = 0.20;
const MIN: usize = 200;
fn robust(mut values: Vec<f32>) -> Option<(f64, f64)> {
    if values.len() < MIN {
        return None;
    }
    let m = median_in_place(&mut values);
    for v in &mut values {
        *v = (*v as f64 - m).abs() as f32;
    }
    let scale = 1.4826 * median(values);
    (scale > 1e-6).then_some((m, scale))
}

pub(super) struct Screen {
    pub quality: QualityGate,
    pub info: Value,
    pub points: Vec<[f64; 2]>,
    pub nodes: Vec<Node>,
}
type Bin = (i32, usize, [f64; 4]);
pub(super) struct Background {
    quality: QualityGate,
    points: Vec<[f64; 2]>,
    run: Vec<Bin>,
    floor: f64,
    max: [f64; 3],
    eligible: usize,
}

pub(super) fn fit(s: &Sample, input: &Input) -> Result<Background, String> {
    let d = s.data();
    let time = s
        .original
        .channels
        .iter()
        .position(|c| c.name.trim().eq_ignore_ascii_case("time"));
    let channels = (0..s.original.channels.len())
        .filter(|&j| Some(j) != time)
        .collect();
    let quality = quality_gate(
        &s.original,
        &QcInput {
            channels,
            time,
            window: 500,
            threshold: 6.,
        },
        false,
    )?;
    if quality.report["flagged"].as_u64().unwrap_or_default() as usize > d.events() / 4 {
        return Err("Review SmartQC first: over 25% flagged".into());
    }
    let good = quality.mask();
    let [height, area, side, cd45] =
        ["FSC-H", "FSC-A", "SSC-A", "CD45"].map(|key| &d.columns[input.channels[key]]);
    let mut bins = BTreeMap::<i32, Vec<usize>>::new();
    let mut deltas = vec![0.; good.len()];
    let mut max = [f64::NEG_INFINITY; 3];
    let floor = input.cuts.get("FSC-A").copied().unwrap_or_default();
    let mut eligible = 0usize;
    for (i, &ok) in good.iter().enumerate() {
        if !ok {
            continue;
        }
        let [h, a, b, c] = [height, area, side, cd45].map(|col| col[i] as f64);
        if h <= 0. || a <= 0. || a < floor || b <= 0. || ![h, a, b, c].iter().all(|x| x.is_finite())
        {
            continue;
        }
        let log_h = display(h);
        deltas[i] = display(a) - log_h;
        bins.entry((log_h / STEP).floor() as i32)
            .or_default()
            .push(i);
        for (j, x) in [a, b, c].into_iter().enumerate() {
            max[j] = max[j].max(x);
        }
        eligible += 1;
    }
    let max = max.map(|x| (display(x) + 0.01).max(0.));
    let mut runs: Vec<Vec<Bin>> = vec![];
    let mut prev = -2;
    for (bin, ids) in bins {
        let Some((m, sigma)) = robust(ids.iter().map(|&i| deltas[i] as f32).collect()) else {
            continue;
        };
        let background = ids
            .iter()
            .filter(|&&i| (deltas[i] - m).abs() <= 2.5 * sigma)
            .map(|&i| display(cd45[i] as f64) as f32)
            .collect();
        let Some((mu, sd)) = robust(background) else {
            continue;
        };
        if bin != prev + 1 {
            runs.push(vec![]);
        }
        runs.last_mut()
            .unwrap()
            .push((bin, ids.len(), [m - 2.5 * sigma, m + 2.5 * sigma, mu, sd]));
        prev = bin;
    }
    // Never interpolate across unsupported gaps or extrapolate into sparse tails.
    let run = runs
        .iter()
        .max_by_key(|r| r.iter().map(|t| t.1).sum::<usize>())
        .filter(|r| r.len() >= 4 && r.iter().map(|t| t.1).sum::<usize>() * 2 >= eligible)
        .ok_or("No stable FSC-H background. Check pulse and CD45 channels.")?;
    let points = preview_indices(d.events(), 2000)
        .into_iter()
        .filter(|&i| good[i])
        .map(|i| [display(height[i] as f64), display(cd45[i] as f64)])
        .filter(|p| p.iter().all(|x| x.is_finite()))
        .collect();
    Ok(Background {
        quality: QualityGate { quality },
        points,
        run: run.clone(),
        floor,
        max,
        eligible,
    })
}

// Only the CD45 contour depends on strictness. Retain summary statistics,
// never event buffers, when the same sample is reviewed at a different k.
pub(super) fn screen(background: &Background, k: f64) -> Screen {
    let Background {
        quality,
        points,
        run,
        floor,
        max,
        eligible,
    } = background;
    let lo = run[0].0 as f64 * STEP;
    let hi = (run.last().unwrap().0 + 1) as f64 * STEP;
    let mut lower = vec![];
    let mut upper = vec![];
    let mut tail = vec![];
    let mut top = max[2];
    for (x, [a, b, mu, sd]) in std::iter::once((lo, run[0].2))
        .chain(run.iter().map(|t| ((t.0 as f64 + 0.5) * STEP, t.2)))
        .chain(std::iter::once((hi, run.last().unwrap().2)))
    {
        lower.push([x, x + a]);
        upper.push([x, x + b]);
        let y = (mu + k * sd).max(0.);
        top = top.max(y + 0.01);
        tail.push([x, y]);
    }
    lower.extend(upper.into_iter().rev());
    tail.extend([[hi, top], [lo, top]]);
    let node = |name: &str, parent, x: &str, y: &str, shape| Node {
        name: name.into(),
        parent,
        x: x.into(),
        y: Some(y.into()),
        shape,
        classified: false,
    };
    let nodes = vec![
        node(
            "Scatter",
            None,
            "FSC-A",
            "SSC-A",
            Shape::Rectangle {
                x_min: display(*floor).max(1e-12),
                x_max: max[0],
                y_min: 1e-12,
                y_max: max[1],
            },
        ),
        node(
            "Pulse band",
            Some(0),
            "FSC-H",
            "FSC-A",
            Shape::Polygon { vertices: lower },
        ),
        node(
            &format!("CD45 candidate · {k:.1} MAD×1.4826"),
            Some(1),
            "FSC-H",
            "CD45",
            Shape::Polygon { vertices: tail },
        ),
    ];
    let info = json!({"qc":quality.quality.report,"eligible":eligible,"bins":run,"step":STEP,"k":k,"pulse_scale":2.5,"min_bin":MIN});
    Screen {
        quality: quality.clone(),
        info,
        points: points.clone(),
        nodes,
    }
}
