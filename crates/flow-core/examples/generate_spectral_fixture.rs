//! Independently generated spectral and signed residual fixture. No solver used to generate events.
use flow_core::{
    fcs,
    model::{Channel, Dataset},
};
use serde_json::json;
use std::{collections::BTreeMap, fs, path::PathBuf};

struct Noise(u64);
impl Noise {
    fn uniform(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    fn normal(&mut self) -> f64 {
        (-2.0 * self.uniform().ln()).sqrt() * (std::f64::consts::TAU * self.uniform()).cos()
    }
}
fn channel(name: &str, label: &str) -> Channel {
    Channel {
        name: name.into(),
        label: label.into(),
        range: 65536.0,
    }
}
fn summary(values: &[f32]) -> serde_json::Value {
    let mean = values.iter().map(|x| *x as f64).sum::<f64>() / values.len() as f64;
    let sd = (values
        .iter()
        .map(|x| (*x as f64 - mean).powi(2))
        .sum::<f64>()
        / (values.len() - 1) as f64)
        .sqrt();
    json!({"mean":mean,"sample_sd":sd})
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let destination = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "fixtures".into()));
    fs::create_dir_all(&destination)?;
    // Separate PRNG streams avoid tying source or detector noise to group/event indexing.
    let mut a = Noise(0x6414_e63a_b71d_519b);
    let mut b = Noise(0x521a_236b_818d_442d);
    let mut d0 = Noise(0xa985_751d_52d3_9541);
    let mut d1 = Noise(0x85d5_81b6_4154_c21d);
    let mut d2 = Noise(0x5791_5e34_b37a_d129);
    let mut detector = vec![Vec::with_capacity(40000); 3];
    let mut truth = vec![Vec::with_capacity(40000); 2];
    let mut latent = vec![Vec::with_capacity(40000); 2];
    let groups = [
        ("negative", 100.0, 100.0, 60.0, 60.0),
        ("A_positive", 10000.0, 100.0, 700.0, 60.0),
        ("B_positive", 100.0, 9000.0, 60.0, 600.0),
        ("double_positive", 8000.0, 6000.0, 700.0, 600.0),
    ];
    let mut group_summaries = vec![];
    for (g, (name, mean_a, mean_b, sd_a, sd_b)) in groups.iter().enumerate() {
        for _ in 0..10000 {
            let x = mean_a + sd_a * a.normal();
            let y = mean_b + sd_b * b.normal();
            // Residual matrix R = [[1,-0.10],[0.20,1]]; signed amplitudes retained.
            let u = x - 0.10 * y;
            let v = 0.20 * x + y;
            truth[0].push(x as f32);
            truth[1].push(y as f32);
            latent[0].push(u as f32);
            latent[1].push(v as f32);
            // Three independent detector noise terms, standard deviation 8 signal units.
            detector[0].push((u + 0.20 * v + 8.0 * d0.normal()) as f32);
            detector[1].push((0.10 * u + v + 8.0 * d1.normal()) as f32);
            detector[2].push((0.50 * u + 0.40 * v + 8.0 * d2.normal()) as f32);
        }
        let range = g * 10000..(g + 1) * 10000;
        group_summaries.push(json!({"name":name,"start_event":range.start,"end_event_exclusive":range.end,"expected_true_mean":[mean_a,mean_b],"expected_true_sd":[sd_a,sd_b],"truth":[summary(&truth[0][range.clone()]),summary(&truth[1][range.clone()])],"pre_residual_noiseless":[summary(&latent[0][range.clone()]),summary(&latent[1][range])]}));
    }
    let metadata = BTreeMap::from([("FLOWFORGE_SYNTHETIC".into(),"true".into()),("FLOWFORGE_TRUTH".into(),"y=A*R*truth+independent Gaussian detector noise(sd8); four contiguous 10000-event groups; no vendor runtime data".into())]);
    let measured = Dataset {
        unavailable_channels: Default::default(),
        name: "Mock spectral detectors with signed residual".into(),
        channels: vec![
            channel("V1-A", "Detector 1"),
            channel("V2-A", "Detector 2"),
            channel("V3-A", "Detector 3"),
        ],
        columns: detector,
        metadata: metadata.clone(),
    };
    let truth_channels = vec![
        channel("Dye-A", "Synthetic source A"),
        channel("Dye-B", "Synthetic source B"),
    ];
    let truth_data = Dataset {
        unavailable_channels: Default::default(),
        name: "Known spectral latent truth before residual mixing".into(),
        channels: truth_channels.clone(),
        columns: truth,
        metadata,
    };
    let mut reordered = measured.clone();
    reordered.name = "Same detector events reordered V3,V1,V2".into();
    reordered.channels = [2, 0, 1]
        .iter()
        .map(|i| measured.channels[*i].clone())
        .collect();
    reordered.columns = [2, 0, 1]
        .iter()
        .map(|i| measured.columns[*i].clone())
        .collect();
    for (name, data) in [
        ("mock-spectral.fcs", &measured),
        ("mock-spectral-reordered.fcs", &reordered),
        ("mock-spectral-truth.fcs", &truth_data),
    ] {
        fs::write(destination.join(name), fcs::write_fcs(data, None)?)?;
    }
    let reference = json!({"channels":[0,1,2],"matrix":[[1.0,0.2],[0.1,1.0],[0.5,0.4]],"method":"ls","weights":null,"source_channels":truth_channels,"residual_matrix":null});
    let mut reorder_reference = reference.clone();
    reorder_reference["channels"] = json!([1, 2, 0]);
    let spec = json!({"synthetic":true,"events":40000,"detector_names":["V1-A","V2-A","V3-A"],"output_names":["Dye-A","Dye-B"],"source_output_indices":[3,4],"reference_model":reference,"reordered_reference_model":reorder_reference,"residual_matrix":[[1.0,-0.1],[0.2,1.0]],"quick_requests":[{"source":3,"target":4,"percent":20.0},{"source":4,"target":3,"percent":-10.0}],"detector_noise_sd":8.0,"groups":group_summaries,"scope":"Independent synthetic mixing demonstration; fixed-weight LS, no vendor/runtime/instrument equivalence; truth FCS excludes added detector noise"});
    fs::write(
        destination.join("spectral-truth.json"),
        serde_json::to_vec_pretty(&spec)?,
    )?;
    println!("Wrote 3 spectral FCS fixtures and spectral-truth.json (40000 events each)");
    Ok(())
}
