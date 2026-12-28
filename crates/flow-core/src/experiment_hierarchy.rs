//! Pure experiment topology; compensation scope transitions belong to Session.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExperimentHierarchy {
    pub name: String,
    pub nodes: Vec<HierarchyNode>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HierarchyNode {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: HierarchyKind,
    pub sample_ids: Vec<String>,
    pub control: Option<ControlBinding>,
    /// Ordinary-control publication is independent of the control role and recipient links.
    #[serde(default)]
    pub scope_enabled: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HierarchyKind {
    Group,
    Specimen,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ControlBinding {
    Ordinary { source_id: String },
    OrdinarySpecimen { specimen_id: String },
    Spectral { specimen_id: String },
}
impl Default for ExperimentHierarchy {
    fn default() -> Self {
        Self {
            name: "Experiment".into(),
            nodes: vec![],
        }
    }
}
const MAX_DEPTH: usize = 10;
const MAX_NODES: usize = 100_000;

fn valid_name(name: &str) -> bool {
    !name.trim().is_empty() && name == name.trim()
}
fn edited_name(old: Option<&str>, proposed: &str) -> Result<String, String> {
    let trimmed = proposed.trim();
    if trimmed.is_empty() {
        return old
            .map(str::to_owned)
            .ok_or_else(|| "Hierarchy names must be nonempty".into());
    }
    // Historical long labels survive; ordinary new/short labels use the vendor's limit.
    Ok(if old.is_none_or(|s| s.chars().count() <= 32) {
        trimmed.chars().take(32).collect::<String>().trim_end().to_owned()
    } else {
        trimmed.into()
    })
}
impl ExperimentHierarchy {
    pub fn validate(&self, sample_ids: &[String]) -> Result<(), String> {
        if !valid_name(&self.name) {
            return Err("Experiment name must be nonempty and trimmed".into());
        }
        if self.nodes.len() > MAX_NODES {
            return Err("Experiment hierarchy exceeds its node limit".into());
        }
        let expected: HashSet<_> = sample_ids.iter().collect();
        if expected.len() != sample_ids.len() || sample_ids.iter().any(|s| s.trim().is_empty()) {
            return Err("Session sample identities must be nonempty and unique".into());
        }
        let mut nodes = HashMap::new();
        let mut names = HashSet::new();
        let mut assigned = HashSet::new();
        let mut bindings = HashSet::new();
        let mut published_scopes = HashSet::new();
        for n in &self.nodes {
            if n.id.trim().is_empty() || nodes.insert(n.id.as_str(), n).is_some() {
                return Err("Hierarchy node identities must be nonempty and unique".into());
            }
            if !valid_name(&n.name) {
                return Err("Hierarchy names must be nonempty and trimmed".into());
            }
            let kind = match n.kind {
                HierarchyKind::Group => 0,
                HierarchyKind::Specimen => 1,
            };
            if !names.insert((n.parent_id.as_deref(), kind, n.name.to_uppercase())) {
                return Err(
                    "Hierarchy names must be unique within the same parent and node kind".into(),
                );
            }
            if n.kind == HierarchyKind::Group && (!n.sample_ids.is_empty() || n.control.is_some()) {
                return Err("Only specimens may contain samples or control bindings".into());
            }
            for id in &n.sample_ids {
                if !expected.contains(id) || !assigned.insert(id) {
                    return Err("Every sample must belong to exactly one specimen".into());
                }
            }
            if n.scope_enabled {
                if !matches!(
                    n.control,
                    Some(ControlBinding::Ordinary { .. } | ControlBinding::OrdinarySpecimen { .. })
                ) {
                    return Err(
                        "Only ordinary control specimens may publish a hierarchy scope".into(),
                    );
                }
                if !published_scopes.insert(n.parent_id.as_deref()) {
                    return Err(
                        "Only one ordinary control may publish within a parent scope".into(),
                    );
                }
            }
            if let Some(binding) = &n.control {
                let key = match binding {
                    ControlBinding::Ordinary { source_id } => {
                        if !n.sample_ids.contains(source_id) {
                            return Err(
                                "Ordinary control source must belong to its control specimen"
                                    .into(),
                            );
                        }
                        (0, source_id)
                    }
                    ControlBinding::Spectral { specimen_id } => (1, specimen_id),
                    ControlBinding::OrdinarySpecimen { specimen_id } => (2, specimen_id),
                };
                if key.1.trim().is_empty() || !bindings.insert(key) {
                    return Err("Control binding identities must be nonempty and unique".into());
                }
            }
        }
        if assigned != expected {
            return Err("Every sample must belong to exactly one specimen".into());
        }
        // Walk every node, including components disconnected by a cycle. Root level is zero.
        for n in &self.nodes {
            let mut seen = HashSet::new();
            let mut current = n;
            let mut depth = 1;
            loop {
                if !seen.insert(current.id.as_str()) {
                    return Err("Hierarchy cannot contain cycles".into());
                }
                if depth > MAX_DEPTH {
                    return Err("Hierarchy depth must not exceed 10".into());
                }
                let Some(parent) = current.parent_id.as_deref() else {
                    break;
                };
                current = nodes
                    .get(parent)
                    .copied()
                    .ok_or("Hierarchy parent does not exist")?;
                if current.kind != HierarchyKind::Group {
                    return Err("Specimens cannot contain hierarchy nodes".into());
                }
                depth += 1;
            }
        }
        Ok(())
    }
    /// Sibling order, with specimens before groups; never sorts by identity or label.
    pub fn children(&self, parent_id: Option<&str>) -> Vec<&HierarchyNode> {
        let mut result: Vec<_> = self
            .nodes
            .iter()
            .filter(|n| n.parent_id.as_deref() == parent_id)
            .collect();
        result.sort_by_key(|n| match n.kind {
            HierarchyKind::Specimen => 0,
            HierarchyKind::Group => 1,
        });
        result
    }
    fn index(&self, id: &str) -> Result<usize, String> {
        self.nodes
            .iter()
            .position(|n| n.id == id)
            .ok_or_else(|| "Hierarchy node does not exist".into())
    }
    fn specimen_index(&self, id: &str) -> Result<usize, String> {
        let i = self.index(id)?;
        if self.nodes[i].kind != HierarchyKind::Specimen {
            return Err("Samples require a specimen destination".into());
        }
        Ok(i)
    }
    fn commit(&mut self, mut draft: Self, sample_ids: &[String]) -> Result<(), String> {
        draft.validate(sample_ids)?;
        // The validated depth bound makes recursion bounded; build adjacency once.
        let mut children: HashMap<Option<&str>, Vec<&HierarchyNode>> = HashMap::new();
        for node in &draft.nodes {
            children
                .entry(node.parent_id.as_deref())
                .or_default()
                .push(node);
        }
        for siblings in children.values_mut() {
            siblings.sort_by_key(|n| match n.kind {
                HierarchyKind::Specimen => 0,
                HierarchyKind::Group => 1,
            });
        }
        fn visit(
            children: &HashMap<Option<&str>, Vec<&HierarchyNode>>,
            parent: Option<&str>,
            out: &mut Vec<HierarchyNode>,
        ) {
            if let Some(nodes) = children.get(&parent) {
                for node in nodes {
                    out.push((*node).clone());
                    visit(children, Some(&node.id), out);
                }
            }
        }
        let mut ordered = Vec::with_capacity(draft.nodes.len());
        visit(&children, None, &mut ordered);
        draft.nodes = ordered;
        *self = draft;
        Ok(())
    }
    pub fn create_node(
        &mut self,
        mut node: HierarchyNode,
        sample_ids: &[String],
    ) -> Result<(), String> {
        node.name = edited_name(None, &node.name)?;
        let mut draft = self.clone();
        draft.nodes.push(node);
        self.commit(draft, sample_ids)
    }
    pub fn rename_node(
        &mut self,
        id: &str,
        name: &str,
        sample_ids: &[String],
    ) -> Result<(), String> {
        let mut draft = self.clone();
        let i = draft.index(id)?;
        draft.nodes[i].name = edited_name(Some(&draft.nodes[i].name), name)?;
        self.commit(draft, sample_ids)
    }
    pub fn rename_experiment(&mut self, name: &str, sample_ids: &[String]) -> Result<(), String> {
        let mut draft = self.clone();
        draft.name = edited_name(Some(&draft.name), name)?;
        self.commit(draft, sample_ids)
    }
    /// `index` is a position among destination siblings after removing the moving node.
    pub fn move_node(
        &mut self,
        id: &str,
        parent_id: Option<&str>,
        index: usize,
        sample_ids: &[String],
    ) -> Result<(), String> {
        let mut draft = self.clone();
        let old_index = draft.index(id)?;
        let mut node = draft.nodes.remove(old_index);
        node.parent_id = parent_id.map(str::to_owned);
        let siblings = draft.children(parent_id);
        if index > siblings.len() {
            return Err("Hierarchy insertion index is out of bounds".into());
        }
        let specimens = siblings
            .iter()
            .filter(|n| n.kind == HierarchyKind::Specimen)
            .count();
        let index = match node.kind {
            HierarchyKind::Specimen => index.min(specimens),
            HierarchyKind::Group => index.max(specimens),
        };
        let before = siblings.get(index).map(|n| n.id.clone());
        let insertion = before
            .as_deref()
            .map(|id| draft.index(id))
            .transpose()?
            .unwrap_or(draft.nodes.len());
        draft.nodes.insert(insertion, node);
        self.commit(draft, sample_ids)
    }
    pub fn move_sample(
        &mut self,
        sample_id: &str,
        specimen_id: &str,
        index: usize,
        sample_ids: &[String],
    ) -> Result<(), String> {
        let mut draft = self.clone();
        let source = draft
            .nodes
            .iter()
            .position(|n| n.sample_ids.iter().any(|id| id == sample_id))
            .ok_or("Hierarchy sample does not exist")?;
        let dest = draft.specimen_index(specimen_id)?;
        if source != dest
            && (draft.nodes[source].control.is_some() || draft.nodes[dest].control.is_some())
        {
            return Err("Control specimen samples cannot move across specimen boundaries".into());
        }
        draft.nodes[source].sample_ids.retain(|id| id != sample_id);
        if index > draft.nodes[dest].sample_ids.len() {
            return Err("Sample insertion index is out of bounds".into());
        }
        draft.nodes[dest].sample_ids.insert(index, sample_id.into());
        self.commit(draft, sample_ids)
    }
    pub fn reorder_samples(
        &mut self,
        specimen_id: &str,
        order: Vec<String>,
        sample_ids: &[String],
    ) -> Result<(), String> {
        let mut draft = self.clone();
        let index = draft.specimen_index(specimen_id)?;
        let old: HashSet<_> = draft.nodes[index].sample_ids.iter().collect();
        if order.len() != old.len() || order.iter().collect::<HashSet<_>>() != old {
            return Err("Sample reorder must contain every specimen sample exactly once".into());
        }
        draft.nodes[index].sample_ids = order;
        self.commit(draft, sample_ids)
    }
    /// Remove metadata only and return samples Session must delete in the same transaction.
    pub fn remove_subtree(
        &mut self,
        id: &str,
        sample_ids: &[String],
    ) -> Result<Vec<String>, String> {
        self.validate(sample_ids)?;
        self.index(id)?;
        let mut removed = HashSet::from([id.to_owned()]);
        loop {
            let descendants: Vec<_> = self
                .nodes
                .iter()
                .filter(|n| n.parent_id.as_ref().is_some_and(|p| removed.contains(p)))
                .map(|n| n.id.clone())
                .collect();
            let before = removed.len();
            removed.extend(descendants);
            if before == removed.len() {
                break;
            }
        }
        let deleted: Vec<_> = self
            .nodes
            .iter()
            .filter(|n| removed.contains(&n.id))
            .flat_map(|n| n.sample_ids.clone())
            .collect();
        let deleted_set: HashSet<_> = deleted.iter().collect();
        let remaining: Vec<_> = sample_ids
            .iter()
            .filter(|id| !deleted_set.contains(id))
            .cloned()
            .collect();
        let mut draft = self.clone();
        draft.nodes.retain(|n| !removed.contains(&n.id));
        self.commit(draft, &remaining)?;
        Ok(deleted)
    }
}
