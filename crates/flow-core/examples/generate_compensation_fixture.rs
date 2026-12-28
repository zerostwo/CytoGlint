//! Single-stain mock with known 20% X->Y spillover, independent event generator.
use flow_core::{
    fcs,
    model::{Channel, Dataset},
};
use std::{collections::BTreeMap, fs, path::PathBuf};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let destination = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "fixtures".into()));
    fs::create_dir_all(&destination)?;
    let mut state = 0x5143_464c_4f57_464fu64;
    let mut noise = || {
        let mut sum = 0.;
        for _ in 0..12 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            sum += (state >> 11) as f64 / ((1u64 << 53) as f64);
        }
        sum - 6.
    };
    let mut columns = vec![Vec::new(), Vec::new(), Vec::new()];
    for i in 0..40000 {
        let positive = i % 2 == 1;
        let x = if positive {
            10000. + 1000. * noise()
        } else {
            100. + 15. * noise()
        };
        let background = 100. + 25. * noise();
        let y = background + 0.2 * x;
        columns[0].push(x as f32);
        columns[1].push(y as f32);
        columns[2].push(if positive { 1. } else { 0. });
    }
    let channels = [
        ("FL1-A", "Mock single-stain source"),
        ("FL2-A", "Mock spillover target"),
        ("Truth", "0=negative;1=positive"),
    ]
    .into_iter()
    .map(|(name, label)| Channel {
        name: name.into(),
        label: label.into(),
        range: 262144.,
    })
    .collect();
    let data=Dataset{unavailable_channels:Default::default(),name:"Mock single stain: 20% FL1 to FL2".into(),channels,columns,metadata:BTreeMap::from([("FLOWFORGE_SYNTHETIC".into(),"true".into()),("FLOWFORGE_TRUTH".into(),"y=100+noise+0.20*x; alternating negative/positive; no NovoExpress reference output".into())])};
    fs::write(
        destination.join("mock-compensation.fcs"),
        fcs::write_fcs(&data, None)?,
    )?;
    fs::write(
        destination.join("compensation-truth.json"),
        serde_json::to_vec_pretty(
            &serde_json::json!({"synthetic":true,"events":40000,"source":0,"target":1,"percent":20.0,"reverse_percent":0.0,"source_negative_mean":100.,"source_positive_mean":10000.,"target_background_mean":100.,"target_background_sd":25.,"quick_request":{"source":0,"target":1,"percent":20.0},"scope":"Known spillover simulation only; not NovoExpress runtime or instrument validation"}),
        )?,
    )?;
    println!("Wrote mock-compensation.fcs and compensation-truth.json");
    Ok(())
}
