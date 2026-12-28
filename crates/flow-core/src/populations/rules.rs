//! Mouse panel hypotheses. Intermediate gates expose negative selections.
//! A mapped but unresolved lineage splitter blocks its downstream branch.
use super::{density::display, Fit, Input};
use crate::{gates::Shape, model::Dataset};
use std::collections::BTreeMap;

pub(super) struct Node {
    pub name: String,
    pub parent: Option<usize>,
    pub x: String,
    pub y: Option<String>,
    pub shape: Shape,
    pub classified: bool,
}

pub(super) struct Tree<'a> {
    pub nodes: Vec<Node>,
    pub denominator: Option<usize>,
    pub fits: BTreeMap<String, Fit>,
    pub input: &'a Input,
    pub data: &'a Dataset,
}

impl Tree<'_> {
    fn mapped(&self, key: &str) -> bool {
        self.input.channels.contains_key(key)
    }

    fn interval(&self, key: &str, positive: bool) -> Option<[f64; 2]> {
        let threshold = display(self.fits.get(key)?.cut?);
        let col = &self.data.columns[self.input.channels[key]];
        let mut min = f32::INFINITY;
        let mut max = f32::NEG_INFINITY;
        for &v in col.iter().filter(|v| v.is_finite()) {
            min = min.min(v);
            max = max.max(v);
        }
        if !min.is_finite() {
            return None;
        }
        // Both range ends are inclusive in FlowForge. Equality is positive.
        let l = display(min as f64).min(threshold) - 0.001;
        let h = display(max as f64).max(threshold) + 0.001;
        Some(if positive {
            [threshold, h]
        } else {
            [l, threshold.next_down()]
        })
    }

    fn add(
        &mut self,
        parent: Option<usize>,
        name: &str,
        x: (&str, bool),
        y: Option<(&str, bool)>,
        classified: bool,
    ) -> Option<usize> {
        let [min, max] = self.interval(x.0, x.1)?;
        let shape = if let Some((key, pos)) = y {
            let [y_min, y_max] = self.interval(key, pos)?;
            Shape::Rectangle {
                x_min: min,
                x_max: max,
                y_min,
                y_max,
            }
        } else {
            Shape::Range { min, max }
        };
        let idx = self.nodes.len();
        self.nodes.push(Node {
            name: name.into(),
            parent,
            x: x.0.into(),
            y: y.map(|k| k.0.into()),
            shape,
            classified,
        });
        Some(idx)
    }

    fn positive(
        &mut self,
        parent: usize,
        key: &str,
        name: &str,
        classified: bool,
    ) -> Option<usize> {
        self.add(Some(parent), name, (key, true), None, classified)
    }

    pub fn markers(&mut self) {
        let mut base = None;
        if self.mapped("dead") {
            base = self.add(None, "Live dye−", ("dead", false), None, false);
            if base.is_none() {
                return;
            }
        }
        let Some(mut remaining) = self.add(base, "CD45+", ("CD45", true), None, false) else {
            return;
        };
        self.denominator = Some(remaining);
        if self.mapped("CD3") {
            let Some(t) = self.positive(remaining, "CD3", "T-like · CD3+", true) else {
                return;
            };
            let both = self.mapped("CD4") && self.mapped("CD8");
            for (k, other) in [("CD4", "CD8"), ("CD8", "CD4")] {
                self.add(
                    Some(t),
                    &format!("{k}+ T-like"),
                    (k, true),
                    both.then_some((other, false)),
                    false,
                );
            }
            self.positive(t, "IFNg", "IFN-γ+ · T", false);
            if !["CD19", "NK1.1", "CD11b"].iter().any(|k| self.mapped(k)) {
                return;
            }
            remaining = self
                .add(Some(remaining), "CD3−", ("CD3", false), None, false)
                .unwrap();
        }
        if self.mapped("CD19") {
            if self
                .positive(remaining, "CD19", "B-like · CD19+", true)
                .is_none()
            {
                return;
            }
            if !self.mapped("NK1.1") && !self.mapped("CD11b") {
                return;
            }
            remaining = self
                .add(Some(remaining), "CD19−", ("CD19", false), None, false)
                .unwrap();
        }
        if self.mapped("NK1.1") {
            let cd3 = self.mapped("CD3");
            let label = if cd3 { "NK-like · NK1.1+" } else { "NK1.1+" };
            let Some(nk) = self.positive(remaining, "NK1.1", label, cd3) else {
                return;
            };
            self.positive(nk, "IFNg", "IFN-γ+ · NK1.1+", false);
            if !self.mapped("CD11b") {
                return;
            }
            remaining = self
                .add(Some(remaining), "NK1.1−", ("NK1.1", false), None, false)
                .unwrap();
        }
        let Some(my) = self.positive(remaining, "CD11b", "CD11b+", false) else {
            return;
        };
        let both = self.mapped("Ly6G") && self.mapped("F4/80");
        self.add(
            Some(my),
            "Ly6G+ myeloid-like",
            ("Ly6G", true),
            both.then_some(("F4/80", false)),
            true,
        );
        if let Some(mac) = self.add(
            Some(my),
            "Macrophage-like · F4/80+",
            ("F4/80", true),
            both.then_some(("Ly6G", false)),
            true,
        ) {
            self.positive(mac, "CD86", "CD86+", false);
            self.positive(mac, "CD206", "CD206+", false);
        }
        self.positive(my, "Arg1", "Arg1+", false);
        self.positive(my, "iNOS", "iNOS+", false);
    }
}
