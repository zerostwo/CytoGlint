//! Experiment organization and scientific sharing transitions.
use crate::{
    compensation_session::CompensationSnapshot,
    experiment_hierarchy::{ControlBinding, ExperimentHierarchy, HierarchyKind, HierarchyNode},
    session::Session,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
pub(crate) struct HierarchyImport {
    hierarchy: ExperimentHierarchy,
    history: Vec<crate::compensation_session::CompensationTransaction>,
}

impl ExperimentHierarchy {
    pub(crate) fn specimen_for(&self, sample_id: &str) -> Option<&HierarchyNode> {
        self.nodes
            .iter()
            .find(|n| n.sample_ids.iter().any(|s| s == sample_id))
    }
    pub(crate) fn control_for(&self, source_id: &str) -> Option<&HierarchyNode> {
        self.nodes.iter().find(|n| matches!(&n.control, Some(ControlBinding::Ordinary { source_id: s }) if s == source_id))
    }
    /// Root (None) contains every group. Inputs must have passed topology validation.
    fn contains_group<'a>(&'a self, ancestor: Option<&str>, mut child: Option<&'a str>) -> bool {
        loop {
            if ancestor == child {
                return true;
            }
            let Some(id) = child else {
                return false;
            };
            child = self
                .nodes
                .iter()
                .find(|n| n.id == id)
                .and_then(|n| n.parent_id.as_deref());
        }
    }
    pub(crate) fn scopes_overlap(&self, a: Option<&str>, b: Option<&str>) -> bool {
        self.contains_group(a, b) || self.contains_group(b, a)
    }
    pub(crate) fn effective_source(&self, sample_id: &str) -> Option<&str> {
        let specimen = self.specimen_for(sample_id)?;
        if specimen.control.is_some() {
            return None;
        }
        let mut parent = specimen.parent_id.as_deref();
        loop {
            if let Some(source) = self.nodes.iter().find_map(|n| {
                if n.parent_id.as_deref() != parent || !n.scope_enabled {
                    return None;
                }
                match &n.control {
                    Some(ControlBinding::Ordinary { source_id }) => Some(source_id.as_str()),
                    _ => None,
                }
            }) {
                return Some(source);
            }
            parent = self
                .nodes
                .iter()
                .find(|n| Some(n.id.as_str()) == parent)?
                .parent_id
                .as_deref();
        }
    }
    pub(crate) fn effective_ordinary_specimen(&self, sample_id: &str) -> Option<&str> {
        let specimen = self.specimen_for(sample_id)?;
        if specimen.control.is_some() {
            return None;
        }
        let mut parent = specimen.parent_id.as_deref();
        loop {
            if let Some(id) = self.nodes.iter().find_map(|n| {
                if n.parent_id.as_deref() != parent || !n.scope_enabled {
                    return None;
                }
                match &n.control {
                    Some(ControlBinding::OrdinarySpecimen { specimen_id }) => {
                        Some(specimen_id.as_str())
                    }
                    _ => None,
                }
            }) {
                return Some(id);
            }
            parent = self
                .nodes
                .iter()
                .find(|n| Some(n.id.as_str()) == parent)?
                .parent_id
                .as_deref();
        }
    }
    /// Compensation scope for a sample in a validated hierarchy.
    pub fn scope_key(&self, sample_id: &str) -> String {
        let node = self
            .control_for(sample_id)
            .or_else(|| {
                self.effective_source(sample_id)
                    .and_then(|id| self.control_for(id))
            })
            .or_else(|| self.effective_ordinary_specimen(sample_id).and_then(|id| self.nodes.iter().find(|n| matches!(&n.control, Some(ControlBinding::OrdinarySpecimen{specimen_id}) if specimen_id == id))))
            .or_else(|| self.specimen_for(sample_id));
        format!(
            "scope:{}",
            node.and_then(|n| n.parent_id.as_deref()).unwrap_or("root")
        )
    }
}

impl Session {
    pub(crate) fn validate_hierarchy_spectral_bindings(
        &self,
        h: &ExperimentHierarchy,
        specimens: &[crate::spectral_specimen::SpectralSpecimen],
    ) -> Result<(), String> {
        for node in &h.nodes {
            if let Some(ControlBinding::Spectral { specimen_id }) = &node.control {
                specimens
                    .iter()
                    .find(|g| &g.id == specimen_id)
                    .ok_or("Hierarchy spectral control does not exist")?;
                // Physical control ownership is explicitly reviewed. It is not
                // the generalized donor/recipient membership list. In particular,
                // an unstained raw control may receive no unmixed output at all.
                if node.sample_ids.iter().any(|id| {
                    specimens.iter().any(|g| {
                        &g.id != specimen_id && g.config.members.iter().any(|m| &m.sample_id == id)
                    })
                }) {
                    return Err("Spectral control belongs to another shared configuration".into());
                }
            }
        }
        Ok(())
    }
    fn roster(&self) -> Vec<String> {
        self.samples.iter().map(|s| s.id.clone()).collect()
    }
    pub(crate) fn hierarchy_id(&self, hierarchy: &ExperimentHierarchy) -> String {
        (1u64..)
            .map(|i| format!("hierarchy-{i}"))
            .find(|id| {
                !self.identity_in_use(id)
                    && !hierarchy.nodes.iter().any(|n| &n.id == id)
                    && !self
                        .compensation_history
                        .iter()
                        .chain(&self.compensation_future)
                        .any(|tx| {
                            [tx.before_hierarchy.as_ref(), tx.after_hierarchy.as_ref()]
                                .into_iter()
                                .flatten()
                                .any(|h| h.nodes.iter().any(|n| &n.id == id))
                        })
            })
            .unwrap()
    }
    pub(crate) fn unique_hierarchy_name(
        h: &ExperimentHierarchy,
        parent: Option<&str>,
        kind: HierarchyKind,
        name: &str,
    ) -> String {
        for i in 0u64.. {
            let suffix = if i == 0 {
                String::new()
            } else {
                format!(" {i}")
            };
            let base: String = name
                .trim()
                .chars()
                .take(32usize.saturating_sub(suffix.len()))
                .collect();
            let candidate = format!("{}{suffix}", base.trim_end());
            if !h.nodes.iter().any(|n| {
                n.kind == kind
                    && n.parent_id.as_deref() == parent
                    && n.name.to_uppercase() == candidate.to_uppercase()
            }) {
                return candidate;
            }
        }
        unreachable!()
    }
    /// Old group strings are projected explicitly as migration containers, never inferred vendor objects.
    pub fn resolved_experiment_hierarchy(&self) -> ExperimentHierarchy {
        if let Some(h) = &self.experiment_hierarchy {
            return h.clone();
        }
        let mut h = ExperimentHierarchy::default();
        let mut groups = Vec::<(String, String)>::new();
        for sample in &self.samples {
            if groups
                .iter()
                .any(|(name, _)| name == &sample.compensation_group)
            {
                continue;
            }
            let id = self.hierarchy_id(&h);
            let name = Self::unique_hierarchy_name(
                &h,
                None,
                HierarchyKind::Group,
                &sample.compensation_group,
            );
            h.nodes.push(HierarchyNode {
                id: id.clone(),
                parent_id: None,
                name,
                kind: HierarchyKind::Group,
                sample_ids: vec![],
                control: None,
                scope_enabled: false,
            });
            groups.push((sample.compensation_group.clone(), id));
        }
        for (legacy, parent) in groups {
            let ordinary: Vec<_> = self
                .samples
                .iter()
                .filter(|s| s.compensation_group == legacy && !s.compensation_control)
                .map(|s| s.id.clone())
                .collect();
            if !ordinary.is_empty() {
                let id = self.hierarchy_id(&h);
                h.nodes.push(HierarchyNode {
                    id,
                    parent_id: Some(parent.clone()),
                    name: "Samples".into(),
                    kind: HierarchyKind::Specimen,
                    sample_ids: ordinary,
                    control: None,
                    scope_enabled: false,
                });
            }
            for sample in self
                .samples
                .iter()
                .filter(|s| s.compensation_group == legacy && s.compensation_control)
            {
                let id = self.hierarchy_id(&h);
                h.nodes.push(HierarchyNode {
                    id,
                    parent_id: Some(parent.clone()),
                    name: "Compensation control".into(),
                    kind: HierarchyKind::Specimen,
                    sample_ids: vec![sample.id.clone()],
                    control: Some(ControlBinding::Ordinary {
                        source_id: sample.id.clone(),
                    }),
                    scope_enabled: true,
                });
            }
        }
        h
    }
    fn all_snapshots(&self, changes: &[CompensationSnapshot]) -> Vec<CompensationSnapshot> {
        self.samples
            .iter()
            .map(|s| {
                changes
                    .iter()
                    .find(|c| c.sample_id == s.id)
                    .cloned()
                    .unwrap_or_else(|| CompensationSnapshot::from_sample(s))
            })
            .collect()
    }
    pub(crate) fn validate_hierarchy_science(
        &self,
        h: &ExperimentHierarchy,
        states: &[CompensationSnapshot],
    ) -> Result<(), String> {
        h.validate(&self.roster())?;
        for node in &h.nodes {
            if self.non_hierarchy_identity_in_use(&node.id) {
                return Err("Hierarchy IDs must not collide with workspace IDs".into());
            }
            if let Some(ControlBinding::Ordinary { source_id }) = &node.control {
                if node.sample_ids.len() != 1
                    || !states
                        .iter()
                        .any(|s| &s.sample_id == source_id && s.control)
                {
                    return Err(
                        "Ordinary control specimen must contain its registered source only".into(),
                    );
                }
            }
        }
        let enabled: Vec<_> = h.nodes.iter().filter(|n| n.scope_enabled).collect();
        for (i, a) in enabled.iter().enumerate() {
            if enabled[i + 1..]
                .iter()
                .any(|b| h.scopes_overlap(a.parent_id.as_deref(), b.parent_id.as_deref()))
            {
                return Err("Published compensation scopes must not overlap".into());
            }
        }
        for s in states {
            if s.control != h.control_for(&s.sample_id).is_some() {
                return Err("Hierarchy control role does not match sample authority".into());
            }
            if s.group != h.scope_key(&s.sample_id) {
                return Err(
                    "Sample compensation scope does not match experiment organization".into(),
                );
            }
            if let Some(source) = &s.source_id {
                if h.effective_source(&s.sample_id) != Some(source.as_str()) {
                    return Err(
                        "Compensation source is not published for this sample's scope".into(),
                    );
                }
            }
        }
        Ok(())
    }
    pub(crate) fn normalized_hierarchy_states(
        &self,
        h: &ExperimentHierarchy,
        changes: &[CompensationSnapshot],
        detach: bool,
    ) -> Vec<CompensationSnapshot> {
        self.all_snapshots(changes)
            .into_iter()
            .map(|mut s| {
                s.group = h.scope_key(&s.sample_id);
                if detach
                    && s.source_id
                        .as_ref()
                        .is_some_and(|id| h.effective_source(&s.sample_id) != Some(id.as_str()))
                {
                    s.source_id = None;
                }
                if detach
                    && s.ordinary_source.as_ref().is_some_and(|r| {
                        h.effective_ordinary_specimen(&s.sample_id) != Some(r.specimen_id.as_str())
                    })
                {
                    s.ordinary_source = None;
                }
                s
            })
            .collect()
    }
    /// Normal model transactions can retire a control; this also retires its publication atomically.
    pub(crate) fn synchronize_hierarchy_roles(
        &self,
        changes: &[CompensationSnapshot],
    ) -> Result<(Vec<CompensationSnapshot>, Option<ExperimentHierarchy>), String> {
        let mut ids = HashSet::new();
        for c in changes {
            if !ids.insert(&c.sample_id) || !self.samples.iter().any(|s| s.id == c.sample_id) {
                return Err(
                    "Compensation transaction contains duplicate or unknown samples".into(),
                );
            }
        }
        let Some(mut h) = self.experiment_hierarchy.clone() else {
            return Ok((changes.to_vec(), None));
        };
        let all = self.all_snapshots(changes);
        for node in &mut h.nodes {
            if let Some(ControlBinding::Ordinary { source_id }) = &node.control {
                if all.iter().any(|s| &s.sample_id == source_id && !s.control) {
                    node.control = None;
                    node.scope_enabled = false;
                }
            }
        }
        let topology_changed = Some(&h) != self.experiment_hierarchy.as_ref();
        let normalized = self.normalized_hierarchy_states(&h, changes, topology_changed);
        let changed = normalized
            .into_iter()
            .filter(|s| {
                self.samples
                    .iter()
                    .find(|p| p.id == s.sample_id)
                    .is_some_and(|p| *s != CompensationSnapshot::from_sample(p))
            })
            .collect();
        Ok((changed, Some(h)))
    }
    pub(crate) fn commit_hierarchy(
        &mut self,
        mut h: ExperimentHierarchy,
        changes: &[CompensationSnapshot],
    ) -> Result<(), String> {
        h.rename_experiment(&h.name.clone(), &self.roster())?;
        let all = self.normalized_hierarchy_states(&h, changes, true);
        let all = self.reconcile_auto_candidates(all, &[], false)?;
        let changed: Vec<_> = all
            .into_iter()
            .filter(|s| {
                self.samples
                    .iter()
                    .find(|p| p.id == s.sample_id)
                    .is_some_and(|p| *s != CompensationSnapshot::from_sample(p))
            })
            .collect();
        self.apply_compensation_metadata_with_hierarchy(
            &changed,
            true,
            &self.spectral_specimens.clone(),
            &self.spectral_library.clone(),
            Some(&h),
        )
    }
    pub(crate) fn prepare_hierarchy_import(
        &self,
        sample_id: &str,
        destination: Option<&str>,
    ) -> Result<Option<HierarchyImport>, String> {
        let Some(mut h) = self.experiment_hierarchy.clone() else {
            return Ok(None);
        };
        let target = self
            .active_id
            .as_deref()
            .and_then(|id| h.specimen_for(id))
            .filter(|n| n.control.is_none())
            .map(|n| n.id.clone());
        self.place_import_in_hierarchy(&mut h, sample_id, destination.or(target.as_deref()));
        let mut roster = self.roster();
        roster.push(sample_id.into());
        h.validate(&roster)?;
        let history = self.rebase_hierarchy_import(sample_id, &h, &roster)?;
        Ok(Some(HierarchyImport {
            hierarchy: h,
            history,
        }))
    }
    fn place_import_in_hierarchy(
        &self,
        h: &mut ExperimentHierarchy,
        sample_id: &str,
        preferred: Option<&str>,
    ) {
        let destination = preferred
            .and_then(|id| {
                h.nodes.iter().position(|n| {
                    n.id == id && n.kind == HierarchyKind::Specimen && n.control.is_none()
                })
            })
            .or_else(|| {
                h.nodes.iter().position(|n| {
                    n.parent_id.is_none()
                        && n.kind == HierarchyKind::Specimen
                        && n.control.is_none()
                        && n.name == "Imported samples"
                })
            });
        if let Some(i) = destination {
            h.nodes[i].sample_ids.push(sample_id.into());
            return;
        }
        let id = self.hierarchy_id(h);
        let name =
            Self::unique_hierarchy_name(h, None, HierarchyKind::Specimen, "Imported samples");
        h.nodes.insert(
            0,
            HierarchyNode {
                id,
                parent_id: None,
                name,
                kind: HierarchyKind::Specimen,
                sample_ids: vec![sample_id.into()],
                control: None,
                scope_enabled: false,
            },
        );
    }
    pub(crate) fn finish_hierarchy_import(
        &mut self,
        sample_id: &str,
        import: Option<HierarchyImport>,
    ) {
        // A new import creates a history branch even before organization is explicit.
        self.compensation_future.clear();
        let Some(HierarchyImport {
            hierarchy: h,
            history,
        }) = import
        else {
            return;
        };
        let key = h.scope_key(sample_id);
        self.samples
            .iter_mut()
            .find(|s| s.id == sample_id)
            .unwrap()
            .compensation_group = key;
        self.experiment_hierarchy = Some(h);
        self.compensation_history = history;
    }
    fn rebase_hierarchy_import(
        &self,
        sample_id: &str,
        current: &ExperimentHierarchy,
        roster: &[String],
    ) -> Result<Vec<crate::compensation_session::CompensationTransaction>, String> {
        let target = current.specimen_for(sample_id).map(|n| n.id.clone());
        // Imports are not undoable. Rebase existing metadata history over the new
        // immutable roster so undoing organization never loses newly imported data.
        let mut history = self.compensation_history.clone();
        for tx in &mut history {
            for h in [&mut tx.before_hierarchy, &mut tx.after_hierarchy]
                .into_iter()
                .flatten()
            {
                // Preserve the import's stable container identity, including when
                // that container did not yet exist at this history position.
                // Ancestors needed by the newly imported sample become non-undoable
                // with the import; we never resurrect their old scientific roles.
                if let Some(target) = target.as_deref() {
                    let mut path = Vec::new();
                    let mut id = Some(target);
                    while let Some(next) = id {
                        let node = current.nodes.iter().find(|n| n.id == next).unwrap();
                        path.push(node.clone());
                        id = node.parent_id.as_deref();
                    }
                    for mut node in path.into_iter().rev() {
                        if h.nodes.iter().any(|n| n.id == node.id) {
                            continue;
                        }
                        node.name = Self::unique_hierarchy_name(
                            h,
                            node.parent_id.as_deref(),
                            node.kind,
                            &node.name,
                        );
                        node.sample_ids.clear();
                        node.control = None;
                        node.scope_enabled = false;
                        h.nodes.push(node);
                    }
                }
                self.place_import_in_hierarchy(h, sample_id, target.as_deref());
                h.rename_experiment(&h.name.clone(), roster)?;
            }
        }
        Ok(history)
    }
    pub(crate) fn hierarchy_history_states(
        &self,
        changes: &[CompensationSnapshot],
        h: Option<&ExperimentHierarchy>,
    ) -> Vec<CompensationSnapshot> {
        match h {
            Some(h) => self.normalized_hierarchy_states(h, changes, false),
            None => changes.to_vec(),
        }
    }
    pub(crate) fn register_hierarchy_control(&mut self, payload: Value) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            source_id: String,
            group: Option<String>,
        }
        let r: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        if r.group.is_some() {
            return Err("Use experiment organization to move samples between specimens".into());
        }
        let sample = self
            .samples
            .iter()
            .find(|s| s.id == r.source_id)
            .ok_or("Sample does not exist")?;
        if sample.spectral_control.is_some()
            || sample
                .compensation_state
                .as_ref()
                .is_none_or(|m| m.method != "compensation")
        {
            return Err("请先为对照应用传统补偿矩阵".into());
        }
        let mut h = self.resolved_experiment_hierarchy();
        if h.control_for(&sample.id).is_some() {
            return Ok(());
        }
        let old = h
            .specimen_for(&sample.id)
            .ok_or("Sample has no specimen")?
            .clone();
        if old.control.is_some() {
            return Err("Control samples cannot change specimen".into());
        }
        let mut source = CompensationSnapshot::from_sample(sample);
        source.control = true;
        source.source_id = None;
        // Registration creates an actual, independently disabled control specimen.
        let id = if old.sample_ids.len() == 1 {
            old.id.clone()
        } else {
            self.hierarchy_id(&h)
        };
        let name = Self::unique_hierarchy_name(
            &h,
            old.parent_id.as_deref(),
            HierarchyKind::Specimen,
            "Compensation control",
        );
        h.nodes
            .iter_mut()
            .find(|n| n.id == old.id)
            .unwrap()
            .sample_ids
            .retain(|s| s != &sample.id);
        if id == old.id {
            h.nodes.retain(|n| n.id != old.id);
        }
        h.nodes.push(HierarchyNode {
            id,
            name,
            parent_id: old.parent_id,
            kind: HierarchyKind::Specimen,
            sample_ids: vec![sample.id.clone()],
            control: Some(ControlBinding::Ordinary {
                source_id: sample.id.clone(),
            }),
            scope_enabled: false,
        });
        self.commit_hierarchy(h, &[source])
    }
    pub(crate) fn dispatch_experiment_hierarchy(
        &mut self,
        command: &str,
        payload: Value,
    ) -> Result<(), String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Create {
            parent_id: Option<String>,
            kind: HierarchyKind,
            name: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Rename {
            node_id: Option<String>,
            name: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct MoveNode {
            node_id: String,
            parent_id: Option<String>,
            index: Option<usize>,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct MoveSample {
            sample_id: String,
            specimen_id: String,
            index: Option<usize>,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Remove {
            node_id: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Scope {
            source_id: String,
            enabled: bool,
        }
        fn parse<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, String> {
            serde_json::from_value(v).map_err(|e| e.to_string())
        }
        let mut h = self.resolved_experiment_hierarchy();
        let roster = self.roster();
        let mut changes = Vec::new();
        match command {
            "create_experiment_node" => {
                let r: Create = parse(payload)?;
                let id = self.hierarchy_id(&h);
                h.create_node(
                    HierarchyNode {
                        id,
                        parent_id: r.parent_id,
                        name: r.name,
                        kind: r.kind,
                        sample_ids: vec![],
                        control: None,
                        scope_enabled: false,
                    },
                    &roster,
                )?;
            }
            "rename_experiment_node" => {
                let r: Rename = parse(payload)?;
                if let Some(id) = r.node_id {
                    h.rename_node(&id, &r.name, &roster)?;
                } else {
                    h.rename_experiment(&r.name, &roster)?;
                }
            }
            "move_experiment_sample" => {
                let r: MoveSample = parse(payload)?;
                let destination = h
                    .nodes
                    .iter()
                    .find(|n| n.id == r.specimen_id)
                    .ok_or("Hierarchy node does not exist")?;
                let index = r.index.unwrap_or_else(|| {
                    destination
                        .sample_ids
                        .iter()
                        .filter(|id| *id != &r.sample_id)
                        .count()
                });
                h.move_sample(&r.sample_id, &r.specimen_id, index, &roster)?;
            }
            "move_experiment_node" => {
                let r: MoveNode = parse(payload)?;
                let old = h.clone();
                let moving = old
                    .nodes
                    .iter()
                    .find(|n| n.id == r.node_id)
                    .ok_or("Hierarchy node does not exist")?;
                let moved_controls: HashSet<String> = old
                    .nodes
                    .iter()
                    .filter(|n| {
                        n.scope_enabled
                            && (n.id == moving.id
                                || (moving.kind == HierarchyKind::Group
                                    && old
                                        .contains_group(Some(&moving.id), n.parent_id.as_deref())))
                    })
                    .map(|n| n.id.clone())
                    .collect();
                // Pure validation forbids duplicate publications at one parent. Stage the move
                // disabled, then preserve each moved publication only if its new scope is free.
                for n in &mut h.nodes {
                    if moved_controls.contains(&n.id) {
                        n.scope_enabled = false;
                    }
                }
                let index = r.index.unwrap_or_else(|| {
                    h.children(r.parent_id.as_deref())
                        .iter()
                        .filter(|n| n.id != r.node_id)
                        .count()
                });
                h.move_node(&r.node_id, r.parent_id.as_deref(), index, &roster)?;
                for id in moved_controls {
                    let parent = h
                        .nodes
                        .iter()
                        .find(|n| n.id == id)
                        .unwrap()
                        .parent_id
                        .clone();
                    if !h.nodes.iter().any(|n| {
                        n.scope_enabled
                            && h.scopes_overlap(parent.as_deref(), n.parent_id.as_deref())
                    }) {
                        h.nodes
                            .iter_mut()
                            .find(|n| n.id == id)
                            .unwrap()
                            .scope_enabled = true;
                    }
                }
            }
            "remove_experiment_node" => {
                let r: Remove = parse(payload)?;
                let node = h
                    .nodes
                    .iter()
                    .find(|n| n.id == r.node_id)
                    .ok_or("Hierarchy node does not exist")?;
                if h.nodes.iter().any(|n| {
                    (n.id == node.id
                        || (node.kind == HierarchyKind::Group
                            && h.contains_group(Some(&node.id), n.parent_id.as_deref())))
                        && (!n.sample_ids.is_empty() || n.control.is_some())
                }) {
                    return Err(
                        "Only empty subtrees without control bindings can be removed".into(),
                    );
                }
                h.remove_subtree(&r.node_id, &roster)?;
            }
            "set_compensation_scope" => {
                let r: Scope = parse(payload)?;
                let control = h
                    .control_for(&r.source_id)
                    .ok_or("Register a compensation control before publishing its scope")?
                    .clone();
                if r.enabled {
                    let overlapping: HashSet<_> = h
                        .nodes
                        .iter()
                        .filter(|n| {
                            n.scope_enabled
                                && h.scopes_overlap(
                                    control.parent_id.as_deref(),
                                    n.parent_id.as_deref(),
                                )
                        })
                        .map(|n| n.id.clone())
                        .collect();
                    for n in &mut h.nodes {
                        if overlapping.contains(&n.id) {
                            n.scope_enabled = false;
                        }
                    }
                }
                h.nodes
                    .iter_mut()
                    .find(|n| n.id == control.id)
                    .unwrap()
                    .scope_enabled = r.enabled;
                if r.enabled {
                    let source = self
                        .samples
                        .iter()
                        .find(|s| s.id == r.source_id)
                        .ok_or("Sample does not exist")?;
                    let model = source
                        .compensation_state
                        .as_ref()
                        .filter(|m| m.method == "compensation")
                        .ok_or("请先为对照应用传统补偿矩阵")?;
                    for sample in &self.samples {
                        if h.effective_source(&sample.id) != Some(r.source_id.as_str())
                            || !sample.allows_ordinary_link()
                            || sample.spectral_control.is_some()
                            || sample.reference_spectra.is_some()
                            || !sample.declared_spectral_channels.is_empty()
                            || sample
                                .compensation_state
                                .as_ref()
                                .is_some_and(|m| m.method != "compensation")
                        {
                            continue;
                        }
                        let mut next = CompensationSnapshot::from_sample(sample);
                        next.model = Some(crate::sharing::remap_compensation(
                            model,
                            source.base_data(),
                            sample.base_data(),
                        )?);
                        next.legacy = false;
                        next.source_id = Some(source.id.clone());
                        changes.push(next);
                    }
                }
            }
            _ => return Err("Unknown experiment organization command".into()),
        }
        self.commit_hierarchy(h, &changes)
    }
}
