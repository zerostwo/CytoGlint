//! Synthetic live/frozen workflow input for the real browser validation host.
use flow_core::{
    model::{Channel, Dataset},
    session::Session,
};
use serde_json::json;

fn main() {
    let mut s = Session::default();
    let mut ids = vec![];
    for (i, name) in [
        "Height control",
        "Area control",
        "Automatic recipient",
        "Manual recipient",
        "Independent copy",
    ]
    .iter()
    .enumerate()
    {
        s.add_dataset(Dataset {
            name: (*name).into(),
            channels: ["D1-H", "D2-H", "D1-A", "D2-A"]
                .map(|n| Channel {
                    name: n.into(),
                    label: n.into(),
                    range: 1000.,
                })
                .to_vec(),
            columns: vec![
                vec![20., -8.],
                vec![10., -4.],
                vec![15., 3.],
                vec![60., 12.],
            ],
            metadata: Default::default(),
            unavailable_channels: Default::default(),
        })
        .unwrap();
        ids.push(s.active_id.clone().unwrap());
        if i < 2 {
            s.dispatch("compensate", json!({"channels":[0,1,2,3],"matrix":[[1.,0.],[0.5,0.],[0.,0.25],[0.,1.]],"method":"ls","source_channels":[{"name":"X-H","label":"X-H","range":1000.},{"name":"Y-A","label":"Y-A","range":1000.}],"spectral_bases":[{"basis":"height","detector_indices":[0,1],"source_indices":[0]},{"basis":"area","detector_indices":[2,3],"source_indices":[1]}],"residual_full_matrix":i==0,"residual_matrix":if i==0 {json!([[2.,0.4],[0.3,1.5]])} else {json!([[1.,0.],[0.,1.]])}})).unwrap();
        }
    }
    s.dispatch("configure_spectral_specimen", json!({"paired":true,"name":"Full residual controls","detectors":["D1-H","D2-H","D1-A","D2-A"],"sources":[{"source_name":"X-H","donor_id":ids[0],"role":"dye"},{"source_name":"Y-A","donor_id":ids[1],"role":"dye"}],"members":[{"sample_id":ids[0],"own_sources":["X-H"]},{"sample_id":ids[1],"own_sources":["Y-A"]},{"sample_id":ids[2]},{"sample_id":ids[3],"auto_update":false}],"solver":{"method":"ls"}})).unwrap();
    let group = s.spectral_specimens[0].id.clone();
    s.dispatch("refresh_spectral_specimen", json!({"id":group}))
        .unwrap();
    s.dispatch("select_sample", json!({"id":ids[0]})).unwrap();
    println!("{}", s.export_project().unwrap());
}
