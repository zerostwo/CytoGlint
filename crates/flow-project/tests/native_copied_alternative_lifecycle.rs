//! Independent positive-QC discriminator for accepted models versus copied setups.
#[path = "support/spectral_schema.rs"]
mod spectral_schema;
use flow_core::{
    fcs,
    model::Dataset,
    session::{Sample, Session},
};
use flow_project::{ncf_workspace, workspace_file::WorkspaceFiles, Project};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}
fn sample<'a>(s: &'a Session, id: &str) -> &'a Sample {
    s.samples.iter().find(|x| x.id == id).unwrap()
}
fn sc(s: &Session, number: u64) -> String {
    s.samples
        .iter()
        .find(|x| {
            serde_json::from_str::<Value>(&x.original.metadata[ncf_workspace::METADATA_KEY])
                .unwrap()["sc_id"]
                == number
        })
        .unwrap()
        .id
        .clone()
}
fn onward_fcs(data: &Dataset) -> Vec<u8> {
    let template: BTreeMap<String, String> = serde_json::from_str(include_str!(
        "../../../fixtures/instrument/instrument-a10-metadata.json"
    ))
    .unwrap();
    let mut data = data.clone();
    data.name = "Onward recipient with null QC".into();
    data.metadata = ["$CYT", "#NCCytometerInfo", "#NCFLConfig"]
        .into_iter()
        .map(|k| (k.into(), template[k].clone()))
        .collect();
    data.metadata.insert("$DATATYPE".into(), "F".into());
    data.metadata.insert(
        "#NCLaserPowerSettings".into(),
        "ID,MaxPower,PowerPercentage\n488nm,143,0.75".into(),
    );
    for i in 0..6 {
        data.metadata
            .insert(format!("$P{}R", i + 1), "262144".into());
        data.metadata.insert(format!("$P{}V", i + 1), "100".into());
        data.metadata
            .insert(format!("#NCP{i}C"), (i % 3 + 1).to_string());
    }
    fcs::write_fcs(&data, None).unwrap()
}
fn copy(s: &mut Session, from: &str, to: &str) {
    s.dispatch(
        "share_compensation",
        json!({"source_id":from,"target_ids":[to],"mode":"copy","scope":"all"}),
    )
    .unwrap();
}
fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() <= 3e-5 + 3e-6 * expected.abs(),
        "{actual} != {expected}"
    );
}
// Explicit analytic inverse of [[1,0,a],[0,1,b],[x,y,1]]. This does not call
// production calibration, SVD, reference projection, or residual code.
fn oracle(raw: &Dataset, accepted: bool) -> Value {
    // Source gains are all100; source QC H=[2,3,4], A=[4,3,2]. B has
    // gains[200,50,150] and QC H=[1,2,5], A=[2,5,3]. Returning gains to100
    // at C cancels gain ratios, but its null QC inherits B's QC on accepted
    // references. Thus net per-detector factors are H=[1/2,2/3,5/4],
    // A=[1/2,5/3,3/2]. The retained alternative setup still starts at source
    // QC, giving unit factors on editor Apply. Each column is renormalized.
    let parameters = if accepted {
        [[0.5, 0.5625, 0.04, 8. / 75.], [0.75, 0.315, 0.05, 2. / 9.]]
    } else {
        [[0.2, 0.3, 0.1, 0.2], [0.25, 0.35, 0.15, 0.2]]
    };
    let mut columns = serde_json::Map::new();
    for (pulse, suffix) in ["-H", "-A"].into_iter().enumerate() {
        let [x, y, a, b] = parameters[pulse];
        let raw_indices: Vec<_> = (1..=3)
            .map(|i| {
                raw.channels
                    .iter()
                    .position(|c| c.name == format!("BL{i}{suffix}"))
                    .unwrap()
            })
            .collect();
        let mut output = [vec![], vec![], vec![]];
        for event in 0..raw.columns[0].len() {
            let d: Vec<_> = raw_indices
                .iter()
                .map(|i| f64::from(raw.columns[*i][event]))
                .collect();
            let af = (d[2] - x * d[0] - y * d[1]) / (1. - x * a - y * b);
            let first = [d[0] - a * af, d[1] - b * af, af].map(|v| f64::from(v as f32));
            let final_values = [first[0] - [0.2, 0.25][pulse] * first[2], first[1], first[2]];
            for i in 0..3 {
                output[i].push(final_values[i]);
            }
        }
        for (name, values) in ["X", "Y", "AF"].into_iter().zip(output) {
            columns.insert(format!("{name}{suffix}"), json!(values));
        }
    }
    Value::Object(columns)
}
fn check(s: &Session, id: &str, expected: &Value) {
    let data = sample(s, id).data();
    for (name, values) in expected.as_object().unwrap() {
        let i = data.channels.iter().position(|c| &c.name == name).unwrap();
        assert!(!data.unavailable_channels.contains_key(&i), "{name}");
        for (actual, expected) in data.columns[i].iter().zip(values.as_array().unwrap()) {
            close(f64::from(*actual), expected.as_f64().unwrap());
        }
    }
}
fn reopen(s: &Session, path: &Path) -> Session {
    WorkspaceFiles::default().save(s, path).unwrap();
    Project::open(path, false).unwrap().validate_full().unwrap();
    let mut result = Session::default();
    WorkspaceFiles::default().open(&mut result, path).unwrap();
    assert_eq!(
        result.export_project().unwrap(),
        s.export_project().unwrap()
    );
    result
}
fn schema_contract(s: &Session, id: &str, accepted: &Value) {
    let project: Value = serde_json::from_str(&s.export_project().unwrap()).unwrap();
    assert_eq!(project["version"], 62);
    let index = project["session"]["samples"]
        .as_array()
        .unwrap()
        .iter()
        .position(|row| row["id"] == id)
        .unwrap();
    let reject = |value: Value| {
        let mut target = Session::default();
        let before = target.export_project().unwrap();
        let error = target.import_project(&value.to_string()).unwrap_err();
        assert_eq!(target.export_project().unwrap(), before);
        error
    };
    let mut mislabeled = project.clone();
    mislabeled["version"] = json!(61);
    let error = reject(mislabeled);
    assert!(error.contains("version 62"), "{error}");
    let mut missing = project.clone();
    missing["session"]["samples"][index]["compensation_palette"]["frozen"]["native_calibration"]
        .as_object_mut()
        .unwrap()
        .remove("alternative_setup");
    reject(missing);
    let mut inconsistent = project.clone();
    inconsistent["session"]["samples"][index]["compensation_palette"]["frozen"]
        ["native_calibration"]["alternative_setup"]["detectors"][0] = json!("Foreign detector");
    reject(inconsistent);
    // Strip the version-2 alternative-setup extension to model an old v1 file.
    // Reopening it must not claim to recover absent alternatives.
    let mut historical = project;
    historical["version"] = json!(61);
    for sample in historical["session"]["samples"].as_array_mut().unwrap() {
        if let Some(native) = sample
            .pointer_mut("/compensation_palette/frozen/native_calibration")
            .and_then(Value::as_object_mut)
        {
            native.remove("alternative_setup");
            native.remove("assembly_qc");
            native.insert("version".into(), json!(1));
        }
    }
    let mut restored = Session::default();
    restored.import_project(&historical.to_string()).unwrap();
    check(&restored, id, accepted);
    let roundtrip: Value = serde_json::from_str(&restored.export_project().unwrap()).unwrap();
    assert_eq!(roundtrip, historical);
}
fn residual_only_preserves_alternative_basis(s: &Session, id: &str) {
    let mut cloned = Session::default();
    cloned.import_project(&s.export_project().unwrap()).unwrap();
    let state = serde_json::to_value(sample(&cloned, id)).unwrap();
    let model = &state["compensation_state"];
    let palette = &state["compensation_palette"];
    let names: Vec<_> = model["source_channels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].clone())
        .collect();
    let mut matrix = model["residual_matrix"].clone();
    let receiver = names.iter().position(|name| name == "X-H").unwrap();
    let source = names.iter().position(|name| name == "AF-H").unwrap();
    matrix[receiver][source] = json!(0.125);
    cloned.dispatch("apply_spectral_draft",json!({"sample_id":id,"base":{"model":model,"palette":palette,"acquisition_calibration":state["acquisition_calibration"]},"operations":[{"kind":"residual","source_names":names,"matrix":matrix}]})).unwrap();
    let after = serde_json::to_value(sample(&cloned, id)).unwrap();
    assert_eq!(after["compensation_state"]["matrix"], model["matrix"]);
    assert_eq!(
        after["compensation_state"]["residual_matrix"][receiver][source],
        json!(0.125)
    );
    assert_eq!(
        after["compensation_palette"]["frozen"]["native_calibration"],
        palette["frozen"]["native_calibration"]
    );
    assert_eq!(after["original"], state["original"]);
    // This edit must survive validation/reopen without committing an editor
    // gain transition or rewriting the accepted reference spectra.
    let mut restored = Session::default();
    restored
        .import_project(&cloned.export_project().unwrap())
        .unwrap();
    assert_eq!(
        restored.export_project().unwrap(),
        cloned.export_project().unwrap()
    );
}
#[test]
fn historical_v2_onward_copy_keeps_accepted_qc_but_editor_uses_original_alternatives() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("project.flowforge");
    let source_path = root().join("fixtures/ncf-native-acquisition/different-gain-complete-qc.ncf");
    let source_bytes = std::fs::read(&source_path).unwrap();
    ncf_workspace::import_live_spectral(&source_path, &path).unwrap();
    let mut s = Session::default();
    WorkspaceFiles::default().open(&mut s, &path).unwrap();
    as_historical_v2(&mut s);
    let a = sc(&s, 9);
    let b = sc(&s, 21);
    let fcs = onward_fcs(&sample(&s, &b).original);
    s.import_fcs("Onward recipient with null QC", &fcs).unwrap();
    let c = s.active_id.clone().unwrap();
    let raw = sample(&s, &c).original.clone();
    let accepted = oracle(&raw, true);
    let edited = oracle(&raw, false);
    assert_ne!(accepted, edited);
    if let Some(folder) = std::env::var_os("FLOWFORGE_ALTERNATIVE_PREP") {
        let folder = PathBuf::from(folder);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("onward-null-qc.fcs"), &fcs).unwrap();
        WorkspaceFiles::default()
            .save(&s, &folder.join("before-copies.flowforge"))
            .unwrap();
        std::fs::write(folder.join("oracle.json"),serde_json::to_vec_pretty(&json!({"source_id":a,"first_recipient_id":b,"onward_recipient_id":c,"accepted":accepted,"edited":edited,"formula":"AF=(d3-x*d1-y*d2)/(1-x*a-y*b); X=d1-a*AF; Y=d2-b*AF; round f32; residual X-=0.2*AF(H),0.25*AF(A)"})).unwrap()).unwrap();
    }
    let source = serde_json::to_value(sample(&s, &a)).unwrap();
    copy(&mut s, &a, &b);
    let first = serde_json::to_value(sample(&s, &b)).unwrap();
    copy(&mut s, &b, &c);
    check(&s, &c, &accepted);
    schema_contract(&s, &c, &accepted);
    s = reopen(&s, &path);
    residual_only_preserves_alternative_basis(&s, &c);
    // Preview is the real editor staging API; discarding it must be pure.
    let before = s.export_project().unwrap();
    let state = serde_json::to_value(sample(&s, &c)).unwrap();
    let base = json!({"model":state["compensation_state"],"palette":state["compensation_palette"],"acquisition_calibration":state["acquisition_calibration"]});
    s.dispatch(
        "preview_spectral_draft",
        json!({"sample_id":c,"base":base,"operations":[]}),
    )
    .unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    let palette = &serde_json::to_value(sample(&s, &c)).unwrap()["compensation_palette"];
    let selections: Vec<_> = palette["frozen"]["sources"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["name"].as_str().unwrap().ends_with("-H"))
        .map(|row| {
            let option = row["options"]
                .as_array()
                .unwrap()
                .iter()
                .find(|o| o["origin"]["kind"] == "control")
                .unwrap_or_else(|| panic!("No control choice: {row}"));
            json!({"source_name":row["name"],"option_id":option["id"]})
        })
        .collect();
    let preview=s.dispatch("preview_spectral_draft",json!({"sample_id":c,"base":base,"operations":[{"kind":"references","active_owner":palette["active_owner"],"disabled_sources":[],"selections":selections}]})).unwrap();
    assert_ne!(
        preview["model"]["matrix"],
        state["compensation_state"]["matrix"]
    );
    assert_eq!(s.export_project().unwrap(), before);
    check(&s, &c, &accepted);
    s.dispatch("apply_copied_references",json!({"sample_id":c,"active_owner":palette["active_owner"],"disabled_sources":[],"selections":selections})).unwrap();
    check(&s, &c, &edited);
    let after = s.export_project().unwrap();
    assert_ne!(before, after);
    s.dispatch("undo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), before);
    check(&s, &c, &accepted);
    s.dispatch("redo_compensation", json!({})).unwrap();
    assert_eq!(s.export_project().unwrap(), after);
    check(&s, &c, &edited);
    s = reopen(&s, &path);
    check(&s, &c, &edited);
    assert_eq!(serde_json::to_value(sample(&s, &a)).unwrap(), source);
    assert_eq!(serde_json::to_value(sample(&s, &b)).unwrap(), first);
    assert_eq!(
        serde_json::to_value(&sample(&s, &c).original).unwrap(),
        serde_json::to_value(&raw).unwrap()
    );
    let committed = serde_json::to_value(sample(&s, &c)).unwrap();
    s.import_fcs("After source-editor Apply recipient", &fcs)
        .unwrap();
    let d = s.active_id.clone().unwrap();
    copy(&mut s, &c, &d);
    check(&s, &d, &edited);
    assert_eq!(serde_json::to_value(sample(&s, &c)).unwrap(), committed);
    s = reopen(&s, &path);
    check(&s, &d, &edited);
    assert_eq!(std::fs::read(source_path).unwrap(), source_bytes);
}

// Prior to the first copy these fixtures have acquisition evidence but
// no frozen calibration. The copy itself exercises the v2 setup lifecycle.
fn as_historical_v2(session: &mut Session) {
    let current: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    let historical = spectral_schema::historical(&current, 61);
    session.import_project(&historical.to_string()).unwrap();
    let saved: Value = serde_json::from_str(&session.export_project().unwrap()).unwrap();
    assert_eq!(saved["version"], 61);
}
