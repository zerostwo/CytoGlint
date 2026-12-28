//! Opt-in FlowForge OTHER segment for ordinary FCS 3.1 (ISAC §§3.1, 3.5–3.6).
//! DATA is the portable, final-valued table. OTHER contains the caller's
//! manifest, source Float32 rows in DATA order, then a fixed-size trailer:
//! magic, LE u32 manifest length / rows / columns and SHA-256 of all preceding
//! bytes. The digest detects corruption, not authorship. The caller must still
//! validate the manifest and verify the resulting transformation against DATA.

use crate::{
    fcs,
    model::{Dataset, MAX_CHANNELS, MAX_VALUES},
};
use sha2::{Digest, Sha256};

const HEADER: usize = 74; // includes a pair of 8-character OTHER offsets
const MAX_OFFSET: usize = 99_999_999;
const MAX_TEXT: usize = 16 * 1024 * 1024;
const MAX_FILE: usize = 1 << 30;
const MAGIC: &[u8] = b"FFEDIT01";
const CRC: &[u8] = b"00000000";
const TRAILER: usize = 8 + 3 * 4 + 32;
const BAD: &str = "Invalid or damaged editable FCS";
const VERSION: &[u8] = b"FLOWFORGE_EDITABLE";
const BEGIN: &[u8] = b"FLOWFORGE_EDITABLE_BEGIN";
const END: &[u8] = b"FLOWFORGE_EDITABLE_END";

pub(crate) fn reserved(key: &str) -> bool {
    [VERSION, BEGIN, END]
        .iter()
        .any(|k| key.as_bytes().eq_ignore_ascii_case(k))
}

fn decimal(bytes: &[u8]) -> Result<usize, String> {
    if bytes.is_empty() || bytes.len() > 20 || !bytes.iter().all(u8::is_ascii_digit) {
        return Err(BAD.into());
    }
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| BAD.into())
}

fn offset_pair([start, end]: [usize; 2]) -> [usize; 2] {
    if end <= MAX_OFFSET {
        [start, end]
    } else {
        [0, 0]
    }
}

// Only inspect the structural fields emitted by our own writer. Leave
// arbitrary descriptive values (including doubled delimiters) untouched.
// Ordinary FCS files do not enter this parser.
fn field<'a>(rest: &mut &'a [u8], delimiter: u8) -> Result<&'a [u8], String> {
    let mut i = 0;
    while i < rest.len() {
        if rest[i] != delimiter {
            i += 1;
        } else if rest.get(i + 1) == Some(&delimiter) {
            i += 2;
        } else {
            if i == 0 {
                return Err(BAD.into());
            }
            let value = &rest[..i];
            *rest = &rest[i + 1..];
            return Ok(value);
        }
    }
    Err(BAD.into())
}

struct Layout {
    channels: usize,
    events: usize,
    data: [usize; 2],
    positions: [usize; 2],
}

fn inspect(bytes: &[u8], editable: bool) -> Result<Layout, String> {
    let start = if editable { HEADER } else { 58 };
    if bytes.len() <= start || bytes.len() > MAX_FILE || &bytes[..10] != b"FCS3.1    " {
        return Err(BAD.into());
    }
    let offset = |i| fcs::header_offset(bytes, i);
    let last = offset(18)?;
    if offset(10)? != start
        || last <= start
        || last >= bytes.len()
        || last - start >= MAX_TEXT
        || offset(42)? != 0
        || offset(50)? != 0
    {
        return Err(BAD.into());
    }
    let sep = bytes[start];
    // Fixed-width offsets in the original TEXT can be patched in place.
    const KEYS: [&[u8]; 16] = [
        b"$BEGINDATA",
        b"$ENDDATA",
        b"$PAR",
        b"$TOT",
        b"$DATATYPE",
        b"$BYTEORD",
        b"$MODE",
        b"$NEXTDATA",
        b"$BEGINANALYSIS",
        b"$ENDANALYSIS",
        b"$BEGINSTEXT",
        b"$ENDSTEXT",
        VERSION,
        BEGIN,
        END,
        b"$UNICODE",
    ];
    // Our writer uses a non-numeric delimiter. Structural field names
    // must stay literal, so a separator embedded inside a name is invalid.
    if !(1..=126).contains(&sep)
        || sep.is_ascii_digit()
        || KEYS.iter().any(|key| key.contains(&sep))
    {
        return Err(BAD.into());
    }
    let mut values: [&[u8]; KEYS.len()] = [&[]; KEYS.len()];
    let mut positions = [0; 2];
    let mut rest = &bytes[start + 1..=last];
    while !rest.is_empty() {
        let key = field(&mut rest, sep)?;
        let position = last + 1 - rest.len();
        let value = field(&mut rest, sep)?;
        if let Some(k) = KEYS.iter().position(|v| key.eq_ignore_ascii_case(v)) {
            if !values[k].is_empty()
                || key.eq_ignore_ascii_case(b"$UNICODE")
                || (!editable && k >= 12)
            {
                return Err(BAD.into());
            }
            values[k] = value;
            if k < 2 {
                if value.len() != 20 {
                    return Err(BAD.into());
                }
                positions[k] = position;
            }
        }
    }
    let byte_order: &[u8] = if sep == b',' {
        b"1,,2,,3,,4"
    } else {
        b"1,2,3,4"
    };
    let data = [decimal(values[0])?, decimal(values[1])?];
    let channels = decimal(values[2])?;
    let events = decimal(values[3])?;
    let cells = channels.checked_mul(events).ok_or(BAD)?;
    if !(1..=MAX_CHANNELS).contains(&channels)
        || !(1..=MAX_VALUES).contains(&cells)
        || values[4] != b"F"
        || values[5] != byte_order
        || values[6] != b"L"
        || values[7..12].iter().any(|&v| v != b"0")
        || data != [last + 1, last + cells * 4]
        || [offset(26)?, offset(34)?] != offset_pair(data)
    {
        return Err(BAD.into());
    }
    if editable {
        let other = [decimal(values[13])?, decimal(values[14])?];
        if values[12] != b"1"
            || !bytes[start + 1..].starts_with(VERSION)
            || other != [data[1] + 1, bytes.len() - CRC.len() - 1]
            || [offset(58)?, offset(66)?] != offset_pair(other)
        {
            return Err(BAD.into());
        }
    } else if data[1] + 1 != bytes.len() {
        return Err(BAD.into());
    }
    Ok(Layout {
        channels,
        events,
        data,
        positions,
    })
}

pub(crate) fn pack(
    mut final_fcs: Vec<u8>,
    manifest: &[u8],
    original: &Dataset,
    mask: Option<&[bool]>,
) -> Result<Vec<u8>, String> {
    let layout = inspect(&final_fcs, false)?;
    if manifest.is_empty()
        || manifest.len() > MAX_TEXT
        || layout.channels != original.channels.len()
        || layout.events != fcs::selection_count(original, mask)?
    {
        return Err(BAD.into());
    }

    // The original TEXT leading delimiter also terminates the new final field.
    let sep = char::from(final_fcs[58]);
    let prefix = |begin: usize, end: usize| {
        format!("{sep}FLOWFORGE_EDITABLE{sep}1{sep}FLOWFORGE_EDITABLE_BEGIN{sep}{begin:020}{sep}FLOWFORGE_EDITABLE_END{sep}{end:020}")
    };
    let shift = HEADER - 58 + prefix(0, 0).len();
    let data = layout.data.map(|p| p + shift);
    let raw_size = layout.channels * layout.events * 4;
    let other_start = data[1] + 1;
    let other_end = data[1] + manifest.len() + raw_size + TRAILER;
    let length = other_end + 1 + CRC.len();
    if data[0] - HEADER > MAX_TEXT || length > MAX_FILE {
        return Err("Editable FCS exceeds size limit".into());
    }
    final_fcs
        .try_reserve_exact(length - final_fcs.len())
        .map_err(|_| "Not enough memory for editable FCS")?;
    for (at, value) in layout.positions.into_iter().zip(data) {
        final_fcs[at..at + 20].copy_from_slice(format!("{value:020}").as_bytes());
    }
    let previous = final_fcs.len();
    final_fcs.resize(other_start, 0);
    final_fcs.copy_within(58..previous, 58 + shift);
    final_fcs[HEADER..58 + shift].copy_from_slice(prefix(other_start, other_end).as_bytes());
    let mut put =
        |at, n: usize| final_fcs[at..at + 8].copy_from_slice(format!("{n:>8}").as_bytes());
    put(10, HEADER);
    put(18, data[0] - 1);
    let [a, b] = offset_pair(data);
    put(26, a);
    put(34, b);
    let [a, b] = offset_pair([other_start, other_end]);
    put(58, a);
    put(66, b);

    final_fcs.extend_from_slice(manifest);
    for row in 0..original.events() {
        if mask.is_none_or(|m| m[row]) {
            for column in &original.columns {
                final_fcs.extend_from_slice(&column[row].to_le_bytes());
            }
        }
    }
    final_fcs.extend_from_slice(MAGIC);
    for n in [manifest.len(), layout.events, layout.channels] {
        final_fcs.extend_from_slice(&(n as u32).to_le_bytes());
    }
    let hash = Sha256::digest(&final_fcs);
    final_fcs.extend_from_slice(&hash);
    final_fcs.extend_from_slice(CRC);
    debug_assert_eq!(length, final_fcs.len());
    Ok(final_fcs)
}

pub(crate) fn unpack(bytes: &[u8]) -> Result<Option<(&[u8], &[u8])>, String> {
    // Independent signatures catch a damaged header, missing tail or changed
    // marker. Don't scan ordinary event arrays looking for text.
    let trailer = bytes.len().saturating_sub(TRAILER + CRC.len());
    let has_magic = bytes.get(trailer..trailer + MAGIC.len()) == Some(MAGIC);
    let has_marker = bytes
        .get(HEADER + 1..)
        .is_some_and(|s| s.starts_with(VERSION));
    // A normal file may mention this reserved word in a free-text
    // value. Require our TEXT position or the independent footer.
    let canonical_header = bytes.get(10..18) == Some(b"      74");
    if !has_magic && !(canonical_header && has_marker) {
        return Ok(None);
    }
    if !has_magic || !has_marker || trailer < HEADER || !bytes.ends_with(CRC) {
        return Err(BAD.into());
    }
    let layout = inspect(bytes, true)?;
    let read = |i: usize| {
        let at = trailer + MAGIC.len() + i * 4;
        u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
    };
    let size = read(0);
    let start = layout.data[1] + 1;
    if !(1..=MAX_TEXT).contains(&size)
        || [read(1), read(2)] != [layout.events, layout.channels]
        || start + size + layout.events * layout.channels * 4 != trailer
    {
        return Err(BAD.into());
    }
    let digest = trailer + MAGIC.len() + 12;
    if Sha256::digest(&bytes[..digest])[..] != bytes[digest..digest + 32] {
        return Err(BAD.into());
    }
    Ok(Some((
        &bytes[start..start + size],
        &bytes[start + size..trailer],
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Vec<u8> {
        let original = fcs::synthetic_demo(6);
        let standard = fcs::write_fcs(&original, None).unwrap();
        pack(standard, br#"{"model":"synthetic"}"#, &original, None).unwrap()
    }

    #[test]
    fn gated_original_rows_only_and_portable_data_is_unchanged() {
        let mut original = fcs::synthetic_demo(5);
        original
            .metadata
            .insert("PRIVATE".into(), "not for export".into());
        original.columns[1][0] = f32::from_bits(0x7fc0_1289);
        original.columns[1][2] = -0.0;
        original.columns[1][4] = f32::NEG_INFINITY;
        let mask = [true, false, true, false, true];
        let mut final_data = fcs::synthetic_demo(5);
        final_data.channels[0].label = "|Use another delimiter".into();
        final_data
            .metadata
            .insert("Custom".into(), "One!Two".into());
        for v in &mut final_data.columns[2] {
            *v *= 3.25;
        }
        let fcs = fcs::write_fcs(&final_data, Some(&mask)).unwrap();
        let data = inspect(&fcs, false).unwrap().data;
        let portable = fcs[data[0]..=data[1]].to_vec();
        let bytes = pack(fcs, b"test", &original, Some(&mask)).unwrap();
        let d = inspect(&bytes, true).unwrap().data;
        assert_eq!(&bytes[d[0]..=d[1]], portable);
        let (manifest, raw) = unpack(&bytes).unwrap().unwrap();
        assert_eq!(manifest, b"test");
        let expected: Vec<u8> = [0, 2, 4]
            .into_iter()
            .flat_map(|i| {
                original
                    .columns
                    .iter()
                    .flat_map(move |c| c[i].to_le_bytes())
            })
            .collect();
        assert_eq!(raw, expected);
        let normal = fcs::parse_fcs(&bytes, "final").unwrap();
        assert_eq!(normal.events(), 3);
        assert_eq!(normal.metadata["Custom"], "One!Two");
        assert!(!normal.metadata.contains_key("PRIVATE"));
        assert_eq!(normal.metadata["FLOWFORGE_EDITABLE"], "1");
        for (key, at) in [
            ("FLOWFORGE_EDITABLE_BEGIN", 58),
            ("FLOWFORGE_EDITABLE_END", 66),
        ] {
            assert_eq!(
                normal.metadata[key].parse::<usize>().unwrap(),
                fcs::header_offset(&bytes, at).unwrap()
            );
        }
        assert_eq!(d[1] + 1, fcs::header_offset(&bytes, 58).unwrap());
        assert_eq!(bytes.len() - 9, fcs::header_offset(&bytes, 66).unwrap());
        let flat = fcs::write_fcs(&normal, None).unwrap();
        assert_eq!(unpack(&flat).unwrap(), None);
        let flat_data = fcs::parse_fcs(&flat, "flat").unwrap();
        assert!(!flat_data.metadata.keys().any(|k| reserved(k)));
        assert_eq!(flat_data.columns, normal.columns);
    }

    #[test]
    fn plain_and_unrelated_segments_are_not_interpreted() {
        let ordinary = fcs::write_fcs(&fcs::synthetic_demo(2), None).unwrap();
        assert_eq!(unpack(&ordinary).unwrap(), None);
        let mut incidental = ordinary.clone();
        incidental[HEADER + 1..HEADER + 1 + VERSION.len()].copy_from_slice(VERSION);
        assert_eq!(unpack(&incidental).unwrap(), None);
        let mut unrelated = ordinary;
        unrelated.extend_from_slice(b"FLOWFORGE_EDITABLE inside unrelated storage");
        assert_eq!(unpack(&unrelated).unwrap(), None);
        for n in 0..74 {
            assert_eq!(unpack(&unrelated[..n]).unwrap(), None);
        }
    }

    #[test]
    fn rejects_damaged_headers_markers_counts_data_manifest_raw_and_trailing_garbage() {
        let mut file = fixture();
        for i in 0..file.len() {
            file[i] ^= 1;
            assert!(unpack(&file).is_err(), "flipped byte {i}");
            file[i] ^= 1;
        }
        for i in HEADER + 1 + VERSION.len()..file.len() {
            assert!(unpack(&file[..i]).is_err(), "truncated at {i}");
        }
        file.push(0);
        assert!(unpack(&file).is_err());
    }

    #[test]
    fn checksum_alone_cannot_authorize_new_offsets_or_dimensions() {
        let file = fixture();
        let trailer = file.len() - TRAILER - CRC.len();
        let digest = file.len() - 32 - CRC.len();
        let position = |field: &[u8]| {
            file.windows(field.len()).position(|w| w == field).unwrap() + field.len() + 1
        };
        for pos in [
            17,
            25,
            33,
            41,
            65,
            73,
            position(VERSION),
            position(BEGIN),
            position(END),
            position(b"$PAR"),
            position(b"$TOT"),
            position(b"$BEGINDATA"),
            position(b"$ENDDATA"),
            trailer + 8,
            trailer + 12,
            trailer + 16,
        ] {
            let mut altered = file.clone();
            altered[pos] ^= 1;
            let hash = Sha256::digest(&altered[..digest]);
            altered[digest..digest + 32].copy_from_slice(&hash);
            assert!(unpack(&altered).is_err(), "re-hashed byte {pos}");
        }
    }

    #[test]
    fn packing_checks_original_scope_format_and_boundaries() {
        let original = fcs::synthetic_demo(2);
        let fcs = fcs::write_fcs(&original, None).unwrap();
        let check = |bytes: &[u8], source: &Dataset, mask: Option<&[bool]>| {
            assert!(pack(bytes.to_vec(), b"v1", source, mask).is_err());
        };
        check(&fcs, &original, Some(&[true]));
        check(&fcs, &original, Some(&[false, true]));
        check(&fcs, &fcs::synthetic_demo(3), None);
        check(&fixture(), &original, None);
        check(&fcs[..fcs.len() - 1], &original, None);
        let mut legacy = fcs.clone();
        legacy[5] = b'0';
        check(&legacy, &original, None);
        assert!(pack(fcs, b"", &original, None).is_err());
        assert_eq!(offset_pair([2048, MAX_OFFSET]), [2048, MAX_OFFSET]);
        assert_eq!(offset_pair([2048, MAX_OFFSET + 1]), [0, 0]);
    }
}
