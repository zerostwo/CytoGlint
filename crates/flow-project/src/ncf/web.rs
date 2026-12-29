//! Read a closed, private file snapshot one acquisition at a time.
//! Never accumulate events from two samples in the same process.
use super::{blocks, readonly, real_table, Result, MAX_ACQUISITIONS, MAX_GRAPH};
use flow_core::{
    fcs::write_fcs,
    model::{Channel, Dataset, MAX_CHANNELS, MAX_VALUES},
    ncf_acquisition_calibration::{self, NcfAcquisitionCalibration},
    ncf_layout::{self, NcfLayout, NcfParameter},
    ncf_saved_state::SavedField::Decoded,
    typed_fcs::{BatchLimits, FcsReader},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{fs::File, io::Write, path::Path};

fn open(path: &Path) -> Result<Connection> {
    let db = readonly(path)?;
    for table in ["SampleConfig", "SampleData", "SampleDataData"] {
        if !real_table(&db, table)? {
            return Err(format!("Missing NCF table {table}").into());
        }
    }
    Ok(db)
}

// Display only. The archived graph and the FCS event carrier stay unchanged.
// Only modern, explicitly gain-valued settings have a direct representation.
// Older instruments can store voltages or sentinels that require defaults.
fn detector_gains(
    layout: &NcfLayout,
    saved: NcfAcquisitionCalibration,
) -> Option<Vec<Option<f32>>> {
    if layout.only_unmixed_data
        || layout.instrument.for_cyte2 != Some(true)
        || !matches!(saved.pmt_gain_is_gain, Decoded { value: true })
        || !matches!(saved.pmt_gain_in_volts, Decoded { value: false })
    {
        return None;
    }
    let Decoded { value: config } = saved.channels else {
        return None;
    };
    let Decoded { value: rows } = config.rows else {
        return None;
    };
    let mut gains = std::collections::BTreeMap::new();
    for row in rows {
        let Decoded { value: id } = row.id else {
            continue;
        };
        let gain = match row.pmt_gain {
            Decoded { value } if value.is_finite() && value > 0. => Some(value),
            _ => None,
        };
        // Never break ties using list order, alias, dye or the default config.
        gains.entry(id).and_modify(|v| *v = None).or_insert(gain);
    }
    let values: Vec<_> = layout
        .stored_channels
        .iter()
        .map(|p| {
            let id = p.fl_channel_id?;
            if id == 0
                || p.is_time
                || p.name == "Width"
                || p.skip == Some(true)
                || p.available == Some(false)
                || p.source_type.unwrap_or(0) != 0
                || p.uncomp_type.unwrap_or(0) != 0
            {
                return None;
            }
            gains.get(&id).copied().flatten()
        })
        .collect();
    values.iter().any(Option::is_some).then_some(values)
}

fn layout(
    db: &Connection,
    sc: i64,
    metadata: bool,
) -> Result<(NcfLayout, Option<Vec<Option<f32>>>)> {
    let (graph, names): (Option<Vec<u8>>, Option<String>) = db.query_row(
        "SELECT Graph,ParameterNames FROM SampleConfig WHERE SC_ID=?1
         AND coalesce(length(Graph),0)<=?2 AND coalesce(length(ParameterNames),0)<=1048576",
        (sc, MAX_GRAPH),
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut gains = None;
    let layout = match graph {
        Some(g) => {
            let mut l = ncf_layout::project(&g)?;
            if metadata && l.instrument.for_cyte2 == Some(true) {
                gains = ncf_acquisition_calibration::inspect_graph(&g)
                    .ok()
                    .and_then(|saved| detector_gains(&l, saved));
            }
            let labels = ncf_layout::display_labels(&g, &l);
            for (c, label) in l.stored_channels.iter_mut().zip(labels) {
                c.display_name = label;
            }
            l
        }
        None => ncf_layout::graph_free(names.as_deref().ok_or("Missing NCF parameter names")?)?,
    };
    if layout.stored_channels.is_empty() || layout.stored_channels.len() > MAX_CHANNELS {
        return Err("Invalid channel count".into());
    }
    Ok((layout, gains))
}

fn inventory(db: &Connection, selected: Option<i64>) -> Result<Vec<Value>> {
    let time = if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('SampleData') WHERE name='AcquisitionTime')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        "substr(CAST(d.AcquisitionTime AS TEXT),1,128)"
    } else {
        "NULL"
    };
    let mut q = db.prepare(&format!(
        "SELECT d.SD_ID,d.SC_ID,d.Events,substr(c.SampleName,1,512),{time}
        FROM SampleData d JOIN SampleConfig c ON c.SC_ID=d.SC_ID
        WHERE ?1 IS NULL OR d.SD_ID=?1 ORDER BY d.SD_ID LIMIT 10001"
    ))?;
    let mut rows = q.query([selected])?;
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    while let Some(r) = rows.next()? {
        let sd: i64 = r.get(0)?;
        let sc: i64 = r.get(1)?;
        let n: usize = r.get(2)?;
        if !seen.insert(sd) || out.len() >= MAX_ACQUISITIONS {
            return Err("Duplicate SD_ID or too many acquisitions".into());
        }
        let name = r
            .get::<_, Option<String>>(3)?
            .unwrap_or_else(|| format!("Sample {sd}"));
        let mut item = json!({"id":sd.to_string(),"sc":sc.to_string(),"name":name,"events":n,"time":r.get::<_,Option<String>>(4)?});
        match layout(db, sc, selected.is_none()) {
            Ok((l, gains)) => {
                item["channels"] = json!(l.stored_names);
                if let Some(gains) = gains {
                    item["detectorGains"] = json!(gains);
                }
                item["labels"] = json!(l
                    .stored_channels
                    .iter()
                    .map(|c| &c.display_name)
                    .collect::<Vec<_>>());
                item["dtype"] = json!(if l.float_sample_data { "f32" } else { "i32" });
                item["filtered"] = json!(l.filtered_events);
                if l.only_unmixed_data {
                    item["error"] = json!("Only unmixed data available");
                } else if n == 0 || n > MAX_VALUES / l.stored_names.len() {
                    item["error"] = json!("Empty or too large for browser analysis");
                }
            }
            Err(e) => item["error"] = json!(e.to_string()),
        }
        out.push(item);
    }
    if out.is_empty() {
        return Err("No NCF acquisition found".into());
    }
    Ok(out)
}

pub fn list(path: &Path, fcs: bool) -> Result<Value> {
    if fcs {
        let reader = FcsReader::open(File::open(path)?, BatchLimits::default())?;
        let d = reader.descriptor();
        return Ok(
            json!([{"id":"fcs","name":d.metadata.get("$FIL"),"events":d.events,
            "channels":d.channels.iter().map(|c| &c.name).collect::<Vec<_>>(),
            "labels":d.channels.iter().map(|c| &c.label).collect::<Vec<_>>(),
            "time":d.metadata.get("$DATE"),"instrument":d.metadata.get("$CYT"),"dtype":d.metadata.get("$DATATYPE")}]),
        );
    }
    let db = open(path)?;
    Ok(Value::Array(inventory(&db, None)?))
}

pub fn sample(path: &Path, sd: i64, output: impl Write) -> Result<()> {
    write_sample(path, sd, output, false)
}

/// Internal, one-well compute input only. The standard FCS download never
/// includes the source flags or mask and its event words remain unchanged.
pub fn review_sample(path: &Path, sd: i64, output: impl Write) -> Result<()> {
    write_sample(path, sd, output, true)
}

fn declared_range(channel: &NcfParameter) -> Option<f64> {
    channel.range.filter(|r| r.is_finite() && *r > 0.)
}

fn write_sample(path: &Path, sd: i64, mut output: impl Write, review: bool) -> Result<()> {
    let db = open(path)?;
    let rows = inventory(&db, Some(sd))?;
    let entry = &rows[0];
    if let Some(e) = entry["error"].as_str() {
        return Err(e.to_owned().into());
    }
    let sc = entry["sc"].as_str().ok_or("SC_ID")?.parse::<i64>()?;
    let n = entry["events"].as_u64().ok_or("Events")? as usize;
    let (l, _) = layout(&db, sc, false)?;
    let chunks = blocks(&db, "SampleDataData", sd, l.stored_names.len())?;
    if chunks.iter().map(|c| c.events).sum::<u64>() != n as u64
        || chunks.windows(2).any(|w| w[0].order >= w[1].order)
    {
        return Err("NCF block order or event count mismatch".into());
    }
    let mut columns: Vec<Vec<f32>> = l
        .stored_names
        .iter()
        .map(|_| Vec::with_capacity(n))
        .collect();
    let mut markers = Vec::with_capacity(l.stored_channels.len());
    for channel in &l.stored_channels {
        let eligible = review && crate::ncf_derived::a10_height(&l, channel)?;
        markers.push(eligible.then(|| vec![0u8; n.div_ceil(8)]));
    }
    let mut buffer = vec![0u8; 262144];
    for chunk in chunks {
        let blob = db.blob_open("main", "SampleDataData", "Data", chunk.source_rowid, true)?;
        for (i, col) in columns.iter_mut().enumerate() {
            let count = chunk.events as usize;
            let mut offset = 0;
            while offset < count * 4 {
                let len = buffer.len().min(count * 4 - offset);
                blob.read_at_exact(&mut buffer[..len], i * count * 4 + offset)?;
                let (values, mask) = crate::ncf_derived::decode_words(&l, i, &buffer[..len])?;
                if let Some(bits) = &mut markers[i] {
                    // The next block can start mid-byte. The already decoded
                    // length includes both prior blocks and buffer slices.
                    for (offset, marked) in mask.into_iter().enumerate() {
                        if marked {
                            let event = col.len() + offset;
                            bits[event / 8] |= 1 << (event % 8);
                        }
                    }
                }
                col.extend(values);
                offset += len;
            }
        }
    }
    let channels = l
        .stored_channels
        .iter()
        .zip(&columns)
        .map(|(c, values)| Channel {
            name: c.name.clone(),
            label: c.display_name.clone().unwrap_or_else(|| c.name.clone()),
            range: declared_range(c).unwrap_or_else(|| {
                1. + values
                    .iter()
                    .filter(|x| x.is_finite())
                    .fold(1_f64, |a, x| a.max(f64::from(x.abs())))
            }),
        })
        .collect();
    let dataset=Dataset{name:entry["name"].as_str().unwrap_or_default().into(),channels,columns,unavailable_channels:Default::default(),
        metadata:[("FLOWFORGE_NCF_SD".into(),sd.to_string()),("FLOWFORGE_NCF_SC".into(),sc.to_string()),
        ("FLOWFORGE_INPUT".into(),"NCF decoded F32 normal events; saved compensation, gates and filtered stream not adopted".into())].into()};
    dataset.validate()?;
    let bytes = write_fcs(&dataset, None)?;
    if !review {
        return Ok(output.write_all(&bytes)?);
    }

    // FFNCF68! | length | FCS | events | channels | per-column records.
    // Lengths are u32 LE. Bit 0 identifies a source range (not our fallback).
    // Bit 1 precedes an LSB-first saturation bitmap over normal events.
    let length = u32::try_from(bytes.len())?;
    let events = u32::try_from(n)?;
    let channels = u32::try_from(markers.len())?;
    output.write_all(b"FFNCF68!")?;
    output.write_all(&length.to_le_bytes())?;
    output.write_all(&bytes)?;
    output.write_all(&events.to_le_bytes())?;
    output.write_all(&channels.to_le_bytes())?;
    for (channel, bits) in l.stored_channels.iter().zip(markers) {
        let flags = u8::from(declared_range(channel).is_some()) | (u8::from(bits.is_some()) << 1);
        output.write_all(&[flags])?;
        if let Some(bits) = bits {
            output.write_all(&bits)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures")
            .join(name)
    }

    // Decode the wire independently, checking the entire FCS against the
    // ordinary download path (including TEXT, NaNs and both signed zeros).
    fn review(path: &Path, sd: i64) -> (Dataset, Vec<u8>) {
        let mut fcs = Vec::new();
        let mut wire = Vec::new();
        sample(path, sd, &mut fcs).unwrap();
        review_sample(path, sd, &mut wire).unwrap();
        assert_eq!(&wire[..8], b"FFNCF68!");
        let word = |i| u32::from_le_bytes(wire[i..i + 4].try_into().unwrap()) as usize;
        assert_eq!(word(8), fcs.len());
        let end = 12 + fcs.len();
        assert_eq!(&wire[12..end], fcs.as_slice());
        let data = flow_core::fcs::parse_fcs(&fcs, "unit").unwrap();
        assert_eq!(word(end), data.events());
        assert_eq!(word(end + 4), data.channels.len());
        (data, wire.split_off(end + 8))
    }

    #[test]
    fn review_uses_exact_height_masks_and_keeps_fcs_bytes() {
        let (data, tail) = review(&fixture("ncf-models/ordinary-a10-saturation.ncf"), 91);
        assert_eq!(data.columns[0], [2., 20_000_000., 10.]);
        assert_eq!(data.columns[1], [4., 2., -3.]);
        assert_eq!(data.columns[2], [1., 2., 3.]);
        assert_eq!(tail, [3, 1, 3, 1, 1]);

        // BL1-H crosses a block boundary. The source decoder treats +inf as
        // greater than the sentinel too. Area, Time and MFI-H have no mask.
        let (data, tail) = review(&fixture("ncf/graph-f32-a10.ncf"), 7);
        assert_eq!(tail, [3, 0b0001_0010, 1, 1, 1]);
        assert_eq!(data.columns[0][0], 20_000_000.);
        assert_eq!(data.columns[0][1], 2.);
        assert_eq!(data.columns[1][0], 20_000_002.);
        assert_eq!(data.columns[3][0], 20_000_002.);
    }

    #[test]
    fn review_does_not_promote_a_fallback_range_or_a_non_a10_channel() {
        let (_, legacy) = review(&fixture("ncf/legacy-i32.ncf"), 91);
        assert_eq!(legacy, [0, 0, 0]);
        let (_, other) = review(&fixture("ncf-models/ordinary-nonsymmetric.ncf"), 91);
        assert_eq!(other, [1, 1, 1]);
    }

    #[test]
    fn review_indexes_partial_bytes_and_multiple_read_buffers() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("synthetic.ncf");
        std::fs::copy(fixture("ncf-models/ordinary-a10-saturation.ncf"), &path).unwrap();
        let n = 65_549;
        let marked = [0, 2, 3, 7, 8, 65_538, 65_539, n - 1];
        {
            let db = Connection::open(&path).unwrap();
            db.execute("UPDATE SampleData SET Events=?1", [n]).unwrap();
            db.execute("DELETE FROM SampleDataData", []).unwrap();
            // Reverse physical row order, split after three events, and cross
            // the 256 KiB input buffer in the second column-major block.
            for (order, rows) in [(20, 3..n), (10, 0..3)] {
                let mut chunk = Vec::new();
                for i in rows.clone() {
                    let raw = if marked.contains(&i) {
                        20_000_002f32
                    } else {
                        0.
                    };
                    chunk.extend_from_slice(&raw.to_le_bytes());
                }
                chunk.resize(chunk.len() * 3, 0);
                db.execute(
                    "INSERT INTO SampleDataData VALUES (91, ?1, ?2)",
                    rusqlite::params![order, chunk],
                )
                .unwrap();
            }
        }
        let (data, tail) = review(&path, 91);
        let bytes = data.events().div_ceil(8);
        let mut expected = vec![0u8; bytes * 2 + 3];
        expected[0] = 3;
        for i in marked {
            expected[1 + i / 8] |= 1 << (i % 8);
        }
        expected[bytes + 1] = 3; // an eligible column with no hits
        expected[2 * bytes + 2] = 1;
        assert_eq!(tail, expected);
    }

    #[test]
    fn review_rejects_uncertain_layout_and_broken_stream_without_output() {
        for (name, sd) in [
            ("graph-unknown-instrument", 7),
            ("only-unmixed-f32", 800),
            ("bad-duplicate-order", 91),
            ("bad-event-count", 91),
        ] {
            let mut out = Vec::new();
            let path = fixture(&format!("ncf/{name}.ncf"));
            assert!(review_sample(&path, sd, &mut out).is_err(), "{name}");
            assert!(out.is_empty(), "{name}");
        }
    }
}
