//! Reproducible mock FCS data from event-level generative distributions.
//! Run: cargo run -p flow-core --example generate_analysis_fixtures -- fixtures
use flow_core::{
    fcs::write_fcs,
    model::{Channel, Dataset},
};
use serde_json::json;
use std::{collections::BTreeMap, fs, path::PathBuf};

struct Rng(u64);
impl Rng {
    fn uniform(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) as f64 + 0.5) / ((1_u64 << 53) as f64)
    }
    fn normal(&mut self) -> f64 {
        (-2.0 * self.uniform().ln()).sqrt() * (2.0 * std::f64::consts::PI * self.uniform()).cos()
    }
}
fn dataset(name: &str, channel: &str, values: Vec<f32>, truth: Vec<f32>) -> Dataset {
    let n = values.len();
    Dataset {
        unavailable_channels: Default::default(),
        name: name.into(),
        channels: vec![
            Channel {
                name: channel.into(),
                label: format!("Synthetic {channel}"),
                range: 262144.0,
            },
            Channel {
                name: "Truth".into(),
                label: "Simulation-only component label".into(),
                range: 16.0,
            },
            Channel {
                name: "Time".into(),
                label: "Seconds".into(),
                range: 100.0,
            },
        ],
        columns: vec![values, truth, (0..n).map(|i| i as f32 / 1000.0).collect()],
        metadata: BTreeMap::from([
            ("FLOWFORGE_SYNTHETIC".into(), "true".into()),
            (
                "FLOWFORGE_VALIDATION_SCOPE".into(),
                "Event-level mock; not experimental data or NovoExpress reference output".into(),
            ),
            ("$TIMESTEP".into(), "1".into()),
        ]),
    }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let destination = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "fixtures".into()));
    fs::create_dir_all(&destination)?;
    let seed = 0x464c_4f57_464f_5247;
    let mut rng = Rng(seed);
    let mut dna = Vec::with_capacity(40000);
    let mut phases = Vec::with_capacity(40000);
    for (phase, n) in [(0, 22000), (1, 10000), (2, 8000)] {
        for _ in 0..n {
            let value = match phase {
                0 => 50000.0 + 3500.0 * rng.normal(),
                2 => 100000.0 + 5500.0 * rng.normal(),
                _ => {
                    let latent = 50000.0 + 50000.0 * rng.uniform();
                    latent + 0.07 * latent * rng.normal()
                }
            };
            dna.push(value as f32);
            phases.push(phase as f32);
        }
    }
    let dna = dataset(
        "Mock DNA: G1/S/G2 from event distributions",
        "DNA-A",
        dna,
        phases,
    );
    dna.validate()?;
    fs::write(destination.join("mock-dna.fcs"), write_fcs(&dna, None)?)?;
    let mut cfse = Vec::with_capacity(40000);
    let mut generations = Vec::with_capacity(40000);
    for (generation, n) in [8000, 16000, 12000, 4000].iter().enumerate() {
        for _ in 0..*n {
            let log_intensity = 4.0 - generation as f64 * 2_f64.log10() + 0.06 * rng.normal();
            cfse.push(10_f64.powf(log_intensity) as f32);
            generations.push(generation as f32);
        }
    }
    let cfse = dataset(
        "Mock CFSE: four simulated generations",
        "CFSE-A",
        cfse,
        generations,
    );
    cfse.validate()?;
    fs::write(destination.join("mock-cfse.fcs"), write_fcs(&cfse, None)?)?;
    let dna_request = json!({"kind":"djf","channel":0,"bins":128,"min":0.0,"max":150000.0,"g1_mean":49000.0,"g2_mean":101000.0,"g1_sd":4000.0,"g2_sd":6000.0});
    let mut watson_request = dna_request.clone();
    watson_request["kind"] = json!("watson");
    let cfse_request = json!({"kind":"proliferation","channel":0,"bins":160,"min":2.5,"max":4.5,"parent_mean":3.98,"sigma":0.075,"generations":4,"ratio":0.5});
    let truth = json!({"schema":"flowforge_mock_truth_v1","synthetic":true,"seed_hex":format!("{seed:016x}"),"generator":"xorshift64 plus Box-Muller Gaussian; independent event draws; float32 intensity FCS3.1","scope":"Tests mathematical recovery from sampling distributions only. No instrument, biology or NovoExpress equivalence validation.","dna":{"file":"mock-dna.fcs","events":40000,"phase_labels":{"0":"G1","1":"S","2":"G2"},"component_counts":[22000,10000,8000],"g1_mean":50000.0,"g2_mean":100000.0,"g1_sd":3500.0,"g2_sd":5500.0,"s_latent":"Uniform(50000,100000), Gaussian measurement noise SD=0.07*latent","djf_request":dna_request,"watson_request":watson_request},"cfse":{"file":"mock-cfse.fcs","events":40000,"generation_counts":[8000,16000,12000,4000],"parent_log10_mean":4.0,"ratio":0.5,"shared_log10_sigma":0.06,"request":cfse_request}});
    fs::write(
        destination.join("analysis-truth.json"),
        serde_json::to_vec_pretty(&truth)?,
    )?;
    println!(
        "Wrote 40,000-event DNA and CFSE FCS fixtures plus analysis-truth.json to {}",
        destination.display()
    );
    Ok(())
}
