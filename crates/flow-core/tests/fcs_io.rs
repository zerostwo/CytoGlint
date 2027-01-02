use flow_core::{
    fcs::{export_csv, parse_fcs, write_fcs},
    model::{synthetic_demo, Channel, Dataset},
};
use std::collections::BTreeMap;

// Independent wire fixture: does not call the production writer.
fn fixture(
    version: &str,
    delimiter: char,
    entries: &[(&str, &str)],
    data: &[u8],
    fallback: bool,
) -> Vec<u8> {
    let mut text = delimiter.to_string();
    for (k, v) in entries {
        text.push_str(&k.replace(delimiter, &delimiter.to_string().repeat(2)));
        text.push(delimiter);
        text.push_str(&v.replace(delimiter, &delimiter.to_string().repeat(2)));
        text.push(delimiter);
    }
    if fallback {
        text.push_str(&format!(
            "$BEGINDATA{delimiter}00000000{delimiter}$ENDDATA{delimiter}00000000{delimiter}"
        ));
    }
    let start = 58 + text.len();
    let end = start + data.len() - 1;
    if fallback {
        text = text
            .replacen("00000000", &format!("{start:08}"), 1)
            .replacen("00000000", &format!("{end:08}"), 1);
    }
    let mut b = vec![b' '; 58];
    b[..6].copy_from_slice(version.as_bytes());
    for (at, value) in [
        (10, 58),
        (18, start - 1),
        (26, if fallback { 0 } else { start }),
        (34, if fallback { 0 } else { end }),
        (42, 0),
        (50, 0),
    ] {
        b[at..at + 8].copy_from_slice(format!("{value:>8}").as_bytes());
    }
    b.extend_from_slice(text.as_bytes());
    b.extend_from_slice(data);
    b
}

fn fields<'a>(
    datatype: &'a str,
    bits: &'a str,
    endian: &'a str,
    total: &'a str,
) -> Vec<(&'a str, &'a str)> {
    vec![
        ("$PAR", "1"),
        ("$TOT", total),
        ("$MODE", "L"),
        ("$DATATYPE", datatype),
        ("$BYTEORD", endian),
        ("$P1B", bits),
        ("$P1R", "65536"),
        ("$P1N", "FL1-A"),
        ("$NEXTDATA", "0"),
    ]
}

#[test]
fn independent_float_big_endian_and_escaped_text() {
    let mut entries = fields("F", "32", "4,3,2,1", "2");
    entries.extend([
        ("$P1S", "CD3/CD4"),
        ("COMMENT", "a/b//c"),
        ("$SPILLOVER", "1,FL1-A,1"),
    ]);
    let data: Vec<_> = [1.5_f32, -200.25]
        .into_iter()
        .flat_map(f32::to_be_bytes)
        .collect();
    let b = fixture("FCS3.1", '/', &entries, &data, false);
    let d = parse_fcs(&b, "fixture").unwrap();
    assert_eq!(d.columns[0], [1.5, -200.25]);
    assert_eq!(d.channels[0].label, "CD3/CD4");
    assert_eq!(d.metadata["COMMENT"], "a/b//c");
    assert_eq!(d.metadata["$SPILLOVER"], "1,FL1-A,1");
}

#[test]
fn independent_double_and_text_offset_fallback() {
    for (endian, data) in [
        ("1,2,3,4", 1.125_f64.to_le_bytes()),
        ("8,7,6,5,4,3,2,1", 1.125_f64.to_be_bytes()),
    ] {
        let d = parse_fcs(
            &fixture("FCS3.0", '|', &fields("D", "64", endian, "1"), &data, true),
            "double",
        )
        .unwrap();
        assert_eq!(d.columns[0], [1.125]);
    }
}

#[test]
fn independent_unsigned_integers_all_widths_and_orders() {
    for (bits, range, value) in [
        (8, 256, 240_u32),
        (16, 65536, 60000),
        (24, 16777216, 14000000),
        (32, 4294967296_u64, 2147483648),
    ] {
        for little in [true, false] {
            let bit_string = bits.to_string();
            let range_string = range.to_string();
            let mut entries = fields(
                "I",
                &bit_string,
                if little { "1,2,3,4" } else { "4,3,2,1" },
                "1",
            );
            entries.iter_mut().find(|(k, _)| *k == "$P1R").unwrap().1 = &range_string;
            let all = if little {
                value.to_le_bytes()
            } else {
                value.to_be_bytes()
            };
            let data = if little {
                &all[..bits / 8]
            } else {
                &all[4 - bits / 8..]
            };
            let d = parse_fcs(&fixture("FCS2.0", ';', &entries, data, false), "integer").unwrap();
            assert_eq!(d.columns[0][0], value as f32);
        }
    }
}

#[test]
fn integer_unused_high_bits_masked() {
    let mut entries = fields("I", "16", "1,2", "1");
    entries.iter_mut().find(|(k, _)| *k == "$P1R").unwrap().1 = "1024";
    let d = parse_fcs(
        &fixture("FCS3.1", '|', &entries, &0xfc2a_u16.to_le_bytes(), false),
        "masked",
    )
    .unwrap();
    assert_eq!(d.columns[0], [42.]);
}

#[test]
fn filtering_metadata_and_empty_selection() {
    let mut d = synthetic_demo(20);
    d.metadata
        .insert("$SPILLOVER".into(), "2,FL1-A,FL2-A,1,0.1,0.2,1".into());
    d.metadata
        .insert("COMMENT".into(), "value | unicode 细胞".into());
    let mask: Vec<_> = (0..20).map(|i| i % 3 == 0).collect();
    let selected = parse_fcs(&write_fcs(&d, Some(&mask)).unwrap(), "selected").unwrap();
    assert_eq!(selected.events(), 7);
    for p in 0..d.channels.len() {
        assert_eq!(
            selected.columns[p],
            d.columns[p].iter().step_by(3).copied().collect::<Vec<_>>()
        );
    }
    assert_eq!(selected.metadata["$TOT"], "7");
    assert_eq!(selected.metadata["$SPILLOVER"], d.metadata["$SPILLOVER"]);
    assert_eq!(selected.metadata["COMMENT"], d.metadata["COMMENT"]);
    assert_eq!(selected.channels[2].label, d.channels[2].label);
    let empty_mask = vec![false; 20];
    let empty = parse_fcs(&write_fcs(&d, Some(&empty_mask)).unwrap(), "empty").unwrap();
    assert_eq!(empty.events(), 0);
    assert_eq!(
        export_csv(&d, Some(&empty_mask)).unwrap().lines().count(),
        1
    );
    assert!(write_fcs(&d, Some(&[])).is_err());
}

#[test]
fn truncated_overlapping_mismatched_and_overflow_inputs_fail() {
    let original = fixture(
        "FCS3.1",
        '|',
        &fields("F", "32", "1,2,3,4", "1"),
        &1_f32.to_le_bytes(),
        true,
    );
    assert!(parse_fcs(&original[..original.len() - 1], "bad").is_err());
    let mut b = original.clone();
    b[26..34].copy_from_slice(b"      58");
    assert!(parse_fcs(&b, "bad").is_err());
    let mut b = original.clone();
    b[18..26].copy_from_slice(b"99999999");
    assert!(parse_fcs(&b, "bad").is_err());
    let b = fixture(
        "FCS3.1",
        '|',
        &fields("F", "32", "1,2,3,4", "18446744073709551615"),
        &[],
        false,
    );
    assert!(parse_fcs(&b, "bad").is_err());
}

#[test]
fn multiple_datasets_and_unsupported_modes_rejected() {
    let mut entries = fields("F", "32", "1,2,3,4", "1");
    entries
        .iter_mut()
        .find(|(k, _)| *k == "$NEXTDATA")
        .unwrap()
        .1 = "2048";
    assert!(
        parse_fcs(&fixture("FCS3.1", '|', &entries, &[0; 4], false), "bad")
            .unwrap_err()
            .contains("Multiple")
    );
    let mut entries = fields("I", "12", "1,2", "1");
    assert!(parse_fcs(&fixture("FCS3.1", '|', &entries, &[0; 2], false), "bad").is_err());
    entries
        .iter_mut()
        .find(|(k, _)| *k == "$DATATYPE")
        .unwrap()
        .1 = "A";
    assert!(parse_fcs(&fixture("FCS3.1", '|', &entries, &[0; 2], false), "bad").is_err());
}

#[test]
fn model_invariants_and_nan_preservation() {
    let mut d = Dataset {
        unavailable_channels: Default::default(),
        name: "x".into(),
        channels: vec![Channel {
            name: "x".into(),
            label: "".into(),
            range: 10.,
        }],
        columns: vec![vec![f32::NAN]],
        metadata: BTreeMap::new(),
    };
    assert!(d.validate().is_ok());
    assert!(parse_fcs(&write_fcs(&d, None).unwrap(), "nan")
        .unwrap()
        .columns[0][0]
        .is_nan());
    d.columns.push(vec![]);
    assert!(d.validate().is_err());
}

#[test]
fn log_amplified_wire_fixture_cannot_be_silently_exported_as_linear() {
    use flow_core::session::Session;
    use serde_json::json;
    let mut entries = fields("I", "16", "1,2", "2");
    // Mixed case is legal and must not evade the amplification contract.
    entries.push(("$p1e", "4,1"));
    let raw: Vec<_> = [100_u16, 200]
        .into_iter()
        .flat_map(u16::to_le_bytes)
        .collect();
    let original = fixture("FCS3.1", '|', &entries, &raw, false);
    let data = parse_fcs(&original, "log-amplified").unwrap();
    assert_eq!(data.columns[0], vec![100.0, 200.0]);
    let error = write_fcs(&data, None).unwrap_err();
    assert!(error.contains("not been linearized") && error.contains("CSV"));
    assert!(export_csv(&data, None).unwrap().contains("100\n200\n"));
    let mut session = Session::default();
    session.add_dataset(data).unwrap();
    session
        .dispatch(
            "compensate",
            json!({"channels":[0],"matrix":[[1.0]],"method":"compensation"}),
        )
        .unwrap();
    assert!(session
        .export_events("fcs", false)
        .unwrap_err()
        .contains("not been linearized"));
    assert!(session.export_events("csv", false).is_ok());
}

#[test]
fn fcs_amplification_guard_accepts_only_absent_or_valid_linear_metadata() {
    let mut data = synthetic_demo(10);
    assert!(write_fcs(&data, None).is_ok());
    for value in ["0,0", "0.0, 0", "-0,0e0"] {
        data.metadata.insert("$P1E".into(), value.into());
        assert!(write_fcs(&data, None).is_ok(), "{value}");
    }
    for value in ["4,1", "0,1", "NaN,0", "0,inf", "0", "0,0,0", "x,y"] {
        data.metadata.insert("$P1E".into(), value.into());
        assert!(write_fcs(&data, None).is_err(), "{value}");
    }
}

#[test]
fn streamed_source_matches_buffered_export_across_tiles_and_partial_writes() {
    struct Partial(Vec<u8>);
    impl std::io::Write for Partial {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            let n = bytes.len().min(67);
            self.0.extend_from_slice(&bytes[..n]);
            Ok(n)
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    for events in [0, 1, 2731, 16_385] {
        let mut dataset = synthetic_demo(events);
        for n in 1..=dataset.channels.len() {
            let mut sample = dataset.clone();
            sample.channels.truncate(n);
            sample.columns.truncate(n);
            let expected = write_fcs(&sample, None).unwrap();
            let stream = flow_core::fcs::FcsStream::new(&sample).unwrap();
            assert_eq!(stream.encoded_len(), expected.len());
            let mut output = Partial(Vec::new());
            stream.write_to(&mut output).unwrap();
            assert_eq!(output.0, expected);
        }
        dataset.columns[0].push(1.);
        assert!(flow_core::fcs::FcsStream::new(&dataset).is_err());
    }
}

#[test]
fn float_tiles_preserve_event_order_and_all_bits_in_both_byte_orders() {
    let bits = [
        0_u32, 0x80000000, 1, 0x7f800000, 0xff800000, 0x7fc00007, 0x7f800001,
    ];
    let rows = 9871;
    let count = rows.to_string();
    for endian in ["1,2,3,4", "4,3,2,1"] {
        let mut entries = fields("F", "32", endian, &count);
        entries[0].1 = "3";
        entries.extend([
            ("$P2B", "32"),
            ("$P2R", "65536"),
            ("$P2N", "FL2-A"),
            ("$P3B", "32"),
            ("$P3R", "65536"),
            ("$P3N", "FL3-A"),
        ]);
        let events = (0..rows * 3)
            .flat_map(|i| {
                let word = bits[i % bits.len()];
                if endian.starts_with('1') {
                    word.to_le_bytes()
                } else {
                    word.to_be_bytes()
                }
            })
            .collect::<Vec<_>>();
        let data = fixture("FCS3.1", '|', &entries, &events, false);
        let parsed = parse_fcs(&data, "mixed").unwrap();
        for (j, column) in parsed.columns.iter().enumerate() {
            for (i, value) in column.iter().enumerate() {
                assert_eq!(value.to_bits(), bits[(i * 3 + j) % bits.len()]);
            }
        }
    }
}
