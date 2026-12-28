use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const MAX_CHANNELS: usize = 1024;
pub const MAX_VALUES: usize = 100_000_000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Channel {
    pub name: String,
    pub label: String,
    pub range: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Dataset {
    pub name: String,
    pub channels: Vec<Channel>,
    #[serde(rename = "column_bits", with = "column_bits")]
    pub columns: Vec<Vec<f32>>,
    /// Explicitly unavailable analysis values. Such columns contain no event array.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub unavailable_channels: BTreeMap<usize, String>,
    pub metadata: BTreeMap<String, String>,
}

// Project files preserve every IEEE-754 bit, including NaN/Inf. Plain JSON
// floating-point arrays cannot represent these values without corrupting them.
mod column_bits {
    use serde::{ser::SerializeSeq, Deserialize, Deserializer, Serialize, Serializer};
    struct Bits<'a>(&'a [f32]);
    impl Serialize for Bits<'_> {
        fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            let mut seq = serializer.serialize_seq(Some(self.0.len()))?;
            for value in self.0 {
                seq.serialize_element(&value.to_bits())?;
            }
            seq.end()
        }
    }
    pub fn serialize<S: Serializer>(
        columns: &[Vec<f32>],
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        #[cfg(any(all(feature = "wasm", not(feature = "server-channels")), test))]
        if let Some(block) = crate::draft::write(columns) {
            return block.serialize(serializer);
        }
        let mut seq = serializer.serialize_seq(Some(columns.len()))?;
        for column in columns {
            seq.serialize_element(&Bits(column))?;
        }
        seq.end()
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<Vec<f32>>, D::Error> {
        #[cfg(any(all(feature = "wasm", not(feature = "server-channels")), test))]
        if crate::draft::reading() {
            let block = crate::draft::Block::deserialize(deserializer)?;
            return crate::draft::read(block)
                .ok_or_else(|| serde::de::Error::custom("Invalid event data in draft"));
        }
        let bits = Vec::<Vec<u32>>::deserialize(deserializer)?;
        Ok(bits
            .into_iter()
            .map(|c| c.into_iter().map(f32::from_bits).collect())
            .collect())
    }
}

impl Dataset {
    pub fn require_channels(&self, channels: &[usize]) -> Result<(), String> {
        for index in channels {
            if *index >= self.channels.len() {
                return Err("Channel is out of range".into());
            }
            if let Some(reason) = self.unavailable_channels.get(index) {
                return Err(reason.clone());
            }
        }
        Ok(())
    }

    pub(crate) fn declare_outputs(&mut self, channels: &[Channel]) -> Result<(), String> {
        for channel in channels {
            if !self.channels.iter().any(|c| c.name == channel.name) {
                self.unavailable_channels.insert(
                    self.channels.len(),
                    format!("Derived channel is unavailable: {}", channel.name),
                );
                self.channels.push(channel.clone());
                self.columns.push(vec![]);
            }
        }
        self.validate()
    }
    pub fn events(&self) -> usize {
        self.columns
            .iter()
            .enumerate()
            .find(|(i, _)| !self.unavailable_channels.contains_key(i))
            .map_or(0, |(_, column)| column.len())
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.channels.is_empty() || self.channels.len() > MAX_CHANNELS {
            return Err(format!("Expected 1..={MAX_CHANNELS} channels"));
        }
        if self.channels.len() != self.columns.len() {
            return Err("Channel count differs from column count".into());
        }
        if self
            .unavailable_channels
            .iter()
            .any(|(i, reason)| *i >= self.channels.len() || reason.trim().is_empty())
        {
            return Err("Invalid unavailable channel declaration".into());
        }
        if self.unavailable_channels.len() == self.channels.len() {
            return Err("Dataset must retain at least one available event column".into());
        }
        let events = self.events();
        if self.columns.iter().enumerate().any(|(i, c)| {
            if self.unavailable_channels.contains_key(&i) {
                !c.is_empty()
            } else {
                c.len() != events
            }
        }) {
            return Err("Event columns have different lengths".into());
        }
        if self
            .events()
            .checked_mul(self.channels.len() - self.unavailable_channels.len())
            .is_none_or(|n| n > MAX_VALUES)
        {
            return Err(format!("Dataset exceeds {MAX_VALUES} values"));
        }
        for channel in &self.channels {
            if channel.name.trim().is_empty()
                || channel.name.len() > 4096
                || channel.label.len() > 4096
            {
                return Err(
                    "Channel name must be nonempty; name and label must be at most 4096 bytes"
                        .into(),
                );
            }
            if !channel.range.is_finite() || channel.range <= 0.0 {
                return Err("Channel range must be finite and positive".into());
            }
        }
        Ok(())
    }
}

/// Deterministic synthetic populations for demonstration, not biological validation.
pub fn synthetic_demo(events: usize) -> Dataset {
    let events = events.min(MAX_VALUES / 6);
    let names = [
        ("FSC-A", "Size"),
        ("SSC-A", "Granularity"),
        ("FL1-A", "Mock CD3"),
        ("FL2-A", "Mock CD19"),
        ("FL3-A", "Mock CD45"),
        ("Time", "Seconds"),
    ];
    let channels = names
        .into_iter()
        .map(|(name, label)| Channel {
            name: name.into(),
            label: label.into(),
            range: if name == "Time" {
                (events as f64 / 1000.0).max(1.0)
            } else {
                262144.0
            },
        })
        .collect();
    let mut columns: Vec<Vec<f32>> = (0..6).map(|_| Vec::with_capacity(events)).collect();
    let mut state = 0x1234_5678_9abc_def0_u64;
    let mut noise = || {
        // Sum of uniforms gives bounded, reproducible approximately normal noise.
        let mut sum = 0.0_f64;
        for _ in 0..12 {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            sum += (state >> 11) as f64 / ((1_u64 << 53) as f64);
        }
        (sum - 6.0) as f32
    };
    for i in 0..events {
        let group = i % 4;
        let centers = [
            [50000., 18000., 25000., 100., 45000.],
            [65000., 28000., 100., 30000., 45000.],
            [110000., 85000., 100., 100., 38000.],
            [15000., 5000., 0., 0., 500.],
        ];
        for (j, column) in columns.iter_mut().take(5).enumerate() {
            let sigma = if j < 2 {
                5000.
            } else if centers[group][j] > 1000. {
                4000.
            } else {
                300.
            };
            column.push(centers[group][j] + noise() * sigma);
        }
        columns[5].push(i as f32 / 1000.);
    }
    let metadata = BTreeMap::from([
        ("FLOWFORGE_SYNTHETIC".into(), "true".into()),
        ("FLOWFORGE_TRUTH".into(), "event_index % 4: 0=mock T,1=mock B,2=mock myeloid,3=mock debris; no biological inference".into()),
        ("$TIMESTEP".into(), "1".into()),
    ]);
    Dataset {
        name: "Synthetic 4-population demo".into(),
        unavailable_channels: Default::default(),
        channels,
        columns,
        metadata,
    }
}
