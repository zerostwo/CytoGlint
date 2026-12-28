//! A compensation specimen starts as an ordinary, explicitly reserved node.
//! Fit and register it on a detached session. The preview and commit run
//! the same checks; no caller-supplied gates or matrix are trusted as output.
use crate::{auto_compensation_session::AutoCompensationInput, session::Session};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    node_id: String,
    input: AutoCompensationInput,
    link: bool,
    base: Option<String>,
}

impl Session {
    pub(crate) fn control_plan_command(
        &mut self,
        payload: Value,
        apply: bool,
    ) -> Result<Value, String> {
        let req: Request = serde_json::from_value(payload).map_err(|e| e.to_string())?;
        let Request {
            node_id,
            input,
            link,
            base,
        } = req;
        if self.fixed_source_plate()
            || apply != base.is_some()
            || input.controls.len() < 2
            || !input.empty_population_policy.is_require_events()
            || input.target_sample_id != input.controls[0].sample_id
        {
            return Err("Preview a complete ordinary control specimen before applying".into());
        }
        let h = self.resolved_experiment_hierarchy();
        let node = h
            .nodes
            .iter()
            .find(|n| n.id == node_id && n.control.is_none())
            .ok_or("Choose an unconfigured specimen")?;
        let members: HashSet<_> = input
            .controls
            .iter()
            .map(|r| &r.sample_id)
            .chain(input.universal_negative.iter().map(|n| &n.sample_id))
            .collect();
        if members.len() != input.controls.len() + usize::from(input.universal_negative.is_some())
            || node.sample_ids.len() != members.len()
            || !node.sample_ids.iter().all(|id| members.contains(id))
        {
            return Err("Assign every tube in this specimen exactly once".into());
        }
        for s in &self.samples {
            if members.contains(&s.id)
                && (s.compensation_control
                    || s.compensation_source_id.is_some()
                    || s.ordinary_source.is_some()
                    || s.ordinary_control.is_some()
                    || s.auto_compensation.is_some()
                    || s.spectral_control.is_some()
                    || s.is_only_unmixed()
                    || !crate::plots::gate_removal::references(self, s).is_empty())
            {
                return Err("Use independent controls without existing links".into());
            }
        }
        if link
            && h.nodes.iter().any(|n| {
                n.scope_enabled
                    && h.scopes_overlap(n.parent_id.as_deref(), node.parent_id.as_deref())
            })
        {
            return Err("Published compensation scopes must not overlap".into());
        }
        let mut digest = Sha256::new();
        digest.update(b"ordinary-control-plan-v1\0");
        digest.update(self.ordinary_base(&node_id)?.as_bytes());
        serde_json::to_writer(&mut digest, &(&input, link)).map_err(|e| e.to_string())?;
        let mut stage = self.clone();
        let gates = stage.stage_auto_gates(input)?;
        let filled = &gates["input"];
        let setup = json!({"node_id":node_id,"base":stage.ordinary_base(&node_id)?,"config":{
          "node_id":node_id,"controls":filled["controls"],"universal_negative":filled["universal_negative"],
          "empty_population_policy":"require_events"}});
        // Compute the linked result separately, then commit the donor matrices
        // and all recipient links to one compensation history entry.
        let mut candidate = stage.clone();
        candidate.dispatch_ordinary_specimen("configure_ordinary_specimen", setup)?;
        let id = candidate
            .ordinary_specimens
            .iter()
            .find(|g| g.config.node_id == node_id)
            .ok_or("Missing ordinary specimen")?
            .id
            .clone();
        if link {
            candidate.dispatch_ordinary_specimen(
                "publish_ordinary_specimen",
                json!({"specimen_id":id,"enabled":true}),
            )?;
        }
        let states = candidate.ordinary_candidates(&[]);
        let registry = &candidate.ordinary_specimens;
        let group = registry
            .iter()
            .find(|g| g.id == id)
            .ok_or("Missing control specimen")?;
        let state = candidate.ordinary_specimen_view(group, &states)?;
        if state["donors"].as_array().is_none_or(|d| {
            d.len() != filled["controls"].as_array().map_or(0, Vec::len)
                || d.iter().any(|r| r["status"] != "valid")
        }) {
            return Err("Review control populations before applying".into());
        }
        let recipients: Vec<_> = candidate
            .samples
            .iter()
            .filter(|s| {
                s.ordinary_source
                    .as_ref()
                    .is_some_and(|src| src.specimen_id == id)
            })
            .map(|s| &s.id)
            .collect();
        serde_json::to_writer(&mut digest, &(&gates, &state, &recipients))
            .map_err(|e| e.to_string())?;
        let signature = format!("{:x}", digest.finalize());
        if !apply {
            return Ok(
                json!({"gates":gates,"state":state,"recipients":recipients,"base":signature}),
            );
        }
        if base.as_deref() != Some(&signature) {
            return Err("Control setup changed. Preview again.".into());
        }
        stage.apply_compensation_transaction(
            &states,
            true,
            &candidate.spectral_specimens,
            &candidate.spectral_library,
            candidate.experiment_hierarchy.as_ref(),
            registry,
            None,
        )?;
        stage.next_id = candidate.next_id;
        if stage.ordinary_candidates(&[]) != states
            || &stage.ordinary_specimens != registry
            || stage.experiment_hierarchy != candidate.experiment_hierarchy
        {
            return Err("Control setup changed. Preview again.".into());
        }
        let view = stage.view()?;
        *self = stage;
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fcs;
    const ONE: &[u8] = include_bytes!("../../../fixtures/mock-auto-gate-fl1.fcs");
    const TWO: &[u8] = include_bytes!("../../../fixtures/mock-auto-gate-fl2.fcs");
    const TARGET: &[u8] = include_bytes!("../../../fixtures/mock-auto-comp-target.fcs");
    fn plan(negative: bool) -> (Session, Value, Value) {
        let mut s = Session::default();
        s.add_dataset(fcs::parse_fcs(TARGET, "Recipient").unwrap())
            .unwrap();
        let recipient = s.active_id.clone().unwrap();
        let v = s
            .dispatch(
                "create_experiment_node",
                json!({"kind":"specimen","parent_id":null,"name":"Controls"}),
            )
            .unwrap();
        let node = &v["experiment_hierarchy"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == "Controls")
            .unwrap()["id"];
        let names = if negative {
            vec!["FL1", "FL2", "Unstained"]
        } else {
            vec!["FL1", "FL2"]
        };
        let slots=names.iter().map(|n|json!({"id":format!("slot-{n}"),"name":n,"unplaced":true,"specimen_id":node,"control_parameters":["FL1-A","FL2-A"]})).collect::<Vec<_>>();
        let placement = json!({"planned":slots,"paths":vec![Vec::<String>::new();names.len()],"skip_inheritance":true});
        let mut data = vec![
            fcs::parse_fcs(ONE, "FL1").unwrap(),
            fcs::parse_fcs(TWO, "FL2").unwrap(),
        ];
        if negative {
            let mut blank = fcs::parse_fcs(ONE, "Blank").unwrap();
            for (ch, col) in blank.channels.iter().zip(&mut blank.columns) {
                if ch.name.starts_with("FL") {
                    col.fill(20.);
                }
            }
            data.push(blank);
        }
        let v = s
            .import_with_placement(data, Some(serde_json::from_value(placement).unwrap()))
            .unwrap();
        let ids: Vec<_> = v["samples"]
            .as_array()
            .unwrap()
            .iter()
            .skip(1)
            .map(|s| s["id"].clone())
            .collect();
        let rows:Vec<_>=ids.iter().take(2).enumerate().map(|(i,id)|json!({"parameter":format!("FL{}-A",i+1),"sample_id":id,"statistic":"median","positive_gate_id":"","negative_gate_id":null})).collect();
        let shared = negative.then(|| json!({"sample_id":ids[2],"gate_id":""}));
        let req = json!({"node_id":node,"link":true,"input":{"target_sample_id":ids[0],"controls":rows,"universal_negative":shared}});
        (s, req, json!(recipient))
    }

    #[test]
    fn planned_controls_generate_real_donors_and_links_with_one_compensation_history_entry() {
        for negative in [false, true] {
            let (mut s, mut req, recipient) = plan(negative);
            let before = s.export_project().unwrap();
            let originals = s
                .samples
                .iter()
                .map(|x| x.original.columns.clone())
                .collect::<Vec<_>>();
            let p = s.dispatch("preview_control_plan", req.clone()).unwrap();
            assert_eq!(s.export_project().unwrap(), before);
            assert_eq!(p["recipients"], json!([recipient]));
            assert_eq!(
                p["gates"]["rows"].as_array().unwrap().len(),
                2 + negative as usize
            );
            assert_eq!(p["state"]["donors"].as_array().unwrap().len(), 2);
            let n = s.compensation_history.len();
            req["base"] = p["base"].clone();
            let v = s.dispatch("apply_control_plan", req.clone()).unwrap();
            assert_eq!(v["ordinary_specimens"][0], p["state"]);
            assert_eq!(s.compensation_history.len(), n + 1);
            assert!(s.samples[0].ordinary_source.is_some());
            assert!(
                s.samples[1].ordinary_control.is_some() && s.samples[2].ordinary_control.is_some()
            );
            assert!(s.samples[1..].iter().all(|x| !x.gates.is_empty()));
            let after = s.export_project().unwrap();
            assert!(s.dispatch("apply_control_plan", req).is_err());
            assert_eq!(s.export_project().unwrap(), after);
            let mut reopened = Session::default();
            reopened.import_project(&after).unwrap();
            assert_eq!(reopened.export_project().unwrap(), after);
            s.dispatch("undo_compensation", json!({})).unwrap();
            assert!(s.ordinary_specimens.is_empty() && s.samples[0].ordinary_source.is_none());
            s.dispatch("redo_compensation", json!({})).unwrap();
            assert_eq!(s.export_project().unwrap(), after);
            assert_eq!(
                originals,
                s.samples
                    .iter()
                    .map(|x| x.original.columns.clone())
                    .collect::<Vec<_>>()
            );
        }
    }
    #[test]
    fn changed_control_plan_scope_rejects_previous_preview_without_applying_gates() {
        let (mut s, mut req, _) = plan(false);
        let p = s.dispatch("preview_control_plan", req.clone()).unwrap();
        let original = s.export_project().unwrap();
        req["base"] = p["base"].clone();
        req["link"] = json!(false);
        assert!(s.dispatch("apply_control_plan", req.clone()).is_err());
        assert_eq!(s.export_project().unwrap(), original);
        req.as_object_mut().unwrap().remove("base");
        let q = s.dispatch("preview_control_plan", req.clone()).unwrap();
        assert_eq!(q["recipients"], json!([]));
        req["base"] = q["base"].clone();
        s.dispatch("apply_control_plan", req).unwrap();
        assert!(s.samples[0].ordinary_source.is_none());
        assert!(!s
            .experiment_hierarchy
            .as_ref()
            .unwrap()
            .nodes
            .iter()
            .any(|n| n.scope_enabled));
    }
    #[test]
    fn unexpected_control_members_are_never_moved_or_detached() {
        let (mut s, mut req, id) = plan(false);
        let original = s.export_project().unwrap();
        req["input"]["controls"][1]["sample_id"] = id;
        assert!(s.dispatch("preview_control_plan", req).is_err());
        assert_eq!(s.export_project().unwrap(), original);
    }
    #[test]
    fn missing_channels_reject_the_entire_control_file_batch() {
        let (mut s, req, _) = plan(false);
        let original = s.export_project().unwrap();
        let data = vec![
            fcs::parse_fcs(ONE, "a").unwrap(),
            fcs::parse_fcs(TWO, "b").unwrap(),
        ];
        let mut p = json!({"paths":[[],[]],"skip_inheritance":true,"planned":[]});
        for key in ["a", "b"] {
            p["planned"].as_array_mut().unwrap().push(json!({"id":format!("new-{key}"),"name":key,"unplaced":true,"specimen_id":req["node_id"],"control_parameters":["FL1-A","FL2-A"]}));
        }
        p["planned"][1]["control_parameters"][1] = json!("not present");
        let e = s
            .import_with_placement(data, Some(serde_json::from_value(p).unwrap()))
            .unwrap_err();
        assert!(e.contains("Check control file"), "{e}");
        assert_eq!(s.export_project().unwrap(), original);
    }
}
