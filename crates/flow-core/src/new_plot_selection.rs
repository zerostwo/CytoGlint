//! Ordinary imported-data creation choices, separate from axis initialization.
//! Source parameter names are case-sensitive; marker labels are not identities.
use crate::{model::Dataset, plots::PlotState, session::Gate};

#[derive(Clone, Copy, PartialEq)]
enum Family {
    Height,
    Area,
    Other,
    Excluded,
}

fn debug_parameter(name: &str) -> bool {
    ["Ref-L", "Weight", "Pressure"]
        .iter()
        .any(|p| name.starts_with(p))
}

fn family(name: &str) -> Family {
    if matches!(name, "MFI-H" | "MFI-A" | "Channels" | "Width") || debug_parameter(name) {
        return Family::Excluded;
    }
    for (suffixes, kind) in [
        (["-Area", "_Area"], Family::Area),
        (["-Height", "_Height"], Family::Height),
    ] {
        if suffixes.iter().any(|s| name.ends_with(s)) {
            return kind;
        }
    }
    if name.contains("EventWidth") {
        return Family::Excluded;
    }
    if name.len() > 2 {
        if name.ends_with("-H") {
            return Family::Height;
        }
        if name.ends_with("-A") {
            return Family::Area;
        }
        if name.ends_with("-W") {
            return Family::Excluded;
        }
    }
    if matches!(name, "Time" | "Count") {
        Family::Excluded
    } else {
        Family::Other
    }
}

fn scatter(name: &str) -> bool {
    matches!(name.split(' ').next(), Some("FS" | "SS"))
        || [
            "FSC",
            "SSC",
            "BSSC",
            "VSSC",
            "LightLoss (Imaging)",
            "LightLoss (Violet)",
        ]
        .iter()
        .any(|p| name.starts_with(p))
}

pub(crate) fn parameters(
    data: &Dataset,
    plots: &[PlotState],
    kind: &str,
    preference: &str,
    hidden: &[usize],
) -> Result<(usize, usize), String> {
    let preferred = match preference {
        "height" => Family::Height,
        "area" => Family::Area,
        _ => return Err("New plot parameter selection must be height or area".into()),
    };
    if !matches!(kind, "scatter" | "density" | "contour" | "histogram") {
        return Err("Automatic parameter selection requires an ordinary plot".into());
    }
    // The imported model exposes availability, but not native Skip/Uncomp flags
    // or A10 channel/dye tabs. Debug parameters use the source's hidden default.
    let visible: Vec<_> = data
        .channels
        .iter()
        .enumerate()
        .filter(|(i, c)| {
            !hidden.contains(i)
                && !data.unavailable_channels.contains_key(i)
                && !debug_parameter(&c.name)
        })
        .map(|(i, _)| i)
        .collect();
    if visible.len() < 2 {
        return Err("Automatic plot creation requires at least two available parameters".into());
    }
    let name = |i: usize| data.channels.get(i).map(|c| c.name.as_str());
    let alternate = if preferred == Family::Height {
        Family::Area
    } else {
        Family::Height
    };
    for wanted in [preferred, alternate] {
        let candidates: Vec<_> = visible
            .iter()
            .copied()
            .filter(|i| {
                let f = family(&data.channels[*i].name);
                f == wanted || (wanted == Family::Height && f == Family::Other)
            })
            .collect();
        for &x in &candidates {
            if kind == "histogram" {
                if !plots
                    .iter()
                    .any(|p| p.kind == "histogram" && name(p.settings.x) == name(x))
                {
                    return Ok((x, visible[1]));
                }
            } else {
                for &y in &candidates {
                    if name(x) == name(y)
                        || scatter(&data.channels[x].name) != scatter(&data.channels[y].name)
                    {
                        continue;
                    }
                    let used = plots
                        .iter()
                        .filter(|p| matches!(p.kind.as_str(), "scatter" | "density" | "contour"))
                        .any(|p| {
                            (name(p.settings.x) == name(x) && name(p.settings.y) == name(y))
                                || (name(p.settings.x) == name(y) && name(p.settings.y) == name(x))
                        });
                    if !used {
                        return Ok((x, y));
                    }
                }
            }
        }
    }
    Ok((visible[0], visible[1]))
}

pub(crate) fn population(plots: &[PlotState], gates: &[Gate]) -> Option<String> {
    if let Some(id) = plots
        .iter()
        .rev()
        .find_map(|p| p.population_gate_id.as_ref())
    {
        return Some(id.clone());
    }
    // FlowForge-generated IDs carry a monotonic numeric suffix. Imported opaque
    // IDs have no source numeric ordering; use stored order instead of inventing it.
    let numbered: Option<Vec<_>> = gates
        .iter()
        .map(|g| {
            let suffix = g.id.strip_prefix('g')?;
            if suffix.is_empty() || !suffix.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            Some((suffix.parse::<u64>().ok()?, g))
        })
        .collect();
    match numbered {
        Some(items) => items
            .into_iter()
            .max_by_key(|(n, _)| *n)
            .map(|(_, g)| g.id.clone()),
        None => gates.last().map(|g| g.id.clone()),
    }
}
