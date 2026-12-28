//! Logical populations derived from complete event masks and strict shared ancestors.
use crate::{
    edit_history::EditSnapshot,
    plots,
    session::{Gate, GateDefinition, LogicalGate, Session},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LogicExpression {
    pub op: LogicOp,
    pub left_id: Option<String>,
    pub right_id: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogicOp {
    And,
    Or,
    Not,
}
impl LogicExpression {
    pub fn operands(&self) -> impl Iterator<Item = &str> {
        self.left_id
            .as_deref()
            .into_iter()
            .chain(std::iter::once(self.right_id.as_str()))
    }
    fn validate(&self) -> Result<(), String> {
        match self.op {
            LogicOp::Not if self.left_id.is_some() => {
                Err("NOT requires a null left operand".into())
            }
            LogicOp::And | LogicOp::Or
                if self.left_id.as_deref().is_none_or(|id| id == self.right_id) =>
            {
                Err("AND and OR require two different operands".into())
            }
            _ => Ok(()),
        }
    }
}
pub(crate) fn dependency_order(
    gates: &[Gate],
    include_logical_parent: bool,
) -> Result<Vec<usize>, String> {
    let mut ids = HashMap::new();
    for (i, g) in gates.iter().enumerate() {
        if g.id.trim().is_empty() || ids.insert(g.id.as_str(), i).is_some() {
            return Err("Gate IDs must be unique and nonempty".into());
        }
    }
    let mut children = vec![vec![]; gates.len()];
    let mut degree = vec![0; gates.len()];
    for (i, g) in gates.iter().enumerate() {
        let mut deps = HashSet::new();
        if g.logic().is_none() || include_logical_parent {
            if let Some(parent) = g.parent_id.as_deref() {
                deps.insert(parent);
            }
        }
        if let Some(logic) = g.logic() {
            logic.validate()?;
            deps.extend(logic.operands());
        }
        for id in deps {
            let parent = *ids
                .get(id)
                .ok_or("Gate dependency does not exist in this sample")?;
            children[parent].push(i);
            degree[i] += 1;
        }
    }
    let mut ready: VecDeque<_> = degree
        .iter()
        .enumerate()
        .filter_map(|(i, d)| (*d == 0).then_some(i))
        .collect();
    let mut order = vec![];
    while let Some(i) = ready.pop_front() {
        order.push(i);
        for &child in &children[i] {
            degree[child] -= 1;
            if degree[child] == 0 {
                ready.push_back(child)
            }
        }
    }
    if order.len() != gates.len() {
        return Err("Gate dependency cycle is not allowed".into());
    }
    Ok(order)
}
fn ancestors(
    gates: &[Gate],
    index: usize,
    ids: &HashMap<String, usize>,
) -> Result<Vec<String>, String> {
    let mut result = vec![];
    let mut next = gates[index].parent_id.as_ref();
    let mut seen = HashSet::new();
    while let Some(id) = next {
        if !seen.insert(id) {
            return Err("Gate dependency cycle is not allowed".into());
        }
        result.push(id.clone());
        next = gates[*ids.get(id).ok_or("Gate parent does not exist")?]
            .parent_id
            .as_ref();
    }
    Ok(result)
}
pub(crate) fn refresh_parents(gates: &mut [Gate]) -> Result<(), String> {
    let order = dependency_order(gates, false)?;
    let ids: HashMap<_, _> = gates
        .iter()
        .enumerate()
        .map(|(i, g)| (g.id.clone(), i))
        .collect();
    for i in order {
        if let Some(logic) = gates[i].logic() {
            let right = *ids
                .get(&logic.right_id)
                .ok_or("Gate dependency does not exist in this sample")?;
            let parent = if logic.op == LogicOp::Not {
                gates[right].parent_id.clone()
            } else {
                let left = *ids
                    .get(logic.left_id.as_ref().unwrap())
                    .ok_or("Gate dependency does not exist in this sample")?;
                let right_ancestors: HashSet<_> =
                    ancestors(gates, right, &ids)?.into_iter().collect();
                ancestors(gates, left, &ids)?
                    .into_iter()
                    .find(|id| right_ancestors.contains(id))
            };
            gates[i].parent_id = parent;
        }
    }
    Ok(())
}
pub(crate) fn validate(gates: &[Gate]) -> Result<(), String> {
    let mut expected = gates.to_vec();
    refresh_parents(&mut expected)?;
    for (g, e) in gates.iter().zip(&expected) {
        if g.logic().is_some() {
            if g.parent_id != e.parent_id {
                return Err("Logical gate parent must equal its derived strict ancestor".into());
            }
            if g.name.trim() != g.name || g.name.is_empty() || g.name.encode_utf16().count() > 32 {
                return Err(
                    "Logical gate name must contain 1..=32 UTF-16 units without outer whitespace"
                        .into(),
                );
            }
            if gates
                .iter()
                .any(|other| other.id != g.id && other.name == g.name)
            {
                return Err("Logical gate name must be unique in its sample".into());
            }
        }
    }
    Ok(())
}
impl Session {
    pub(crate) fn dispatch_logical_gate(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let index = if command == "create_logical_gate" {
            let id = payload["sample_id"]
                .as_str()
                .or(self.active_id.as_deref())
                .ok_or("No active sample")?;
            self.samples
                .iter()
                .position(|s| s.id == id)
                .ok_or("Sample does not exist")?
        } else {
            let id = payload["id"].as_str().ok_or("Missing gate ID")?;
            self.samples
                .iter()
                .position(|s| s.gates.iter().any(|g| g.id == id))
                .ok_or("Gate does not exist")?
        };
        let before = EditSnapshot::capture(&self.samples[index]);
        let mut gates = self.samples[index].gates.clone();
        let next_id = self.next_id;
        let result = (|| -> Result<(), String> {
            if command == "create_logical_gate" {
                let name = payload["name"]
                    .as_str()
                    .ok_or("Missing gate name")?
                    .trim()
                    .to_owned();
                let logic: LogicExpression =
                    serde_json::from_value(payload["logic"].clone()).map_err(|e| e.to_string())?;
                gates.push(Gate {
                    id: self.id("g"),
                    name,
                    parent_id: None,
                    definition: GateDefinition::Logical(LogicalGate { logic }),
                });
            } else {
                let g = gates.iter_mut().find(|g| payload["id"] == g.id).unwrap();
                let GateDefinition::Logical(definition) = &mut g.definition else {
                    return Err("Gate is not logical".into());
                };
                if let Some(name) = payload.get("name") {
                    g.name = name.as_str().ok_or("Invalid gate name")?.trim().into();
                }
                if let Some(logic) = payload.get("logic") {
                    definition.logic =
                        serde_json::from_value(logic.clone()).map_err(|e| e.to_string())?;
                }
            }
            refresh_parents(&mut gates)?;
            let s = &self.samples[index];
            plots::validate_metadata(s.data(), &gates, &s.plots, s.active_plot_id.as_deref())?;
            Ok(())
        })();
        if let Err(error) = result {
            self.next_id = next_id;
            return Err(error);
        }
        let changed = self.samples[index].gates != gates;
        let selected = if command == "create_logical_gate" {
            gates.last().unwrap().id.clone()
        } else {
            payload["id"].as_str().unwrap().to_owned()
        };
        let sample_id = self.samples[index].id.clone();
        let sample = &mut self.samples[index];
        sample.gates = gates;
        sample.selected_gate = Some(selected.clone());
        if let Some(plot) = sample
            .plots
            .iter_mut()
            .find(|p| Some(&p.id) == sample.active_plot_id.as_ref())
        {
            plot.selected_gate_id = Some(selected);
        }
        if changed {
            if let Err(error) = self.refresh_auto_after_metadata(&before) {
                before.restore_metadata(&mut self.samples[index]);
                self.next_id = next_id;
                return Err(error);
            }
        }
        self.select_edit_sample(Some(sample_id));
        if changed {
            self.record_edit(before, command, false);
        }
        self.view()
    }
}
