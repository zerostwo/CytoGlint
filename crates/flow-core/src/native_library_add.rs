//! Pure, ordered native Add-to-Library planning. Matching is against the initial
//! catalog, not prior incoming rows. This does not adapt scientific references.
//! Static evidence: native-add-library-matching-2026-10-15.md in research.
use crate::{
    native_import_compatibility::InstrumentEdition,
    native_library::NativeLibraryRecord,
    ncf_import_instrument::{SavedImportInstrument, SavedImportInstrumentKind},
    ncf_library_metadata::NativeLibrarySourceMetadata,
    ncf_saved_state::SavedField,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Evidence<T> = Result<T, String>;
#[path = "native_library_add_a10.rs"]
mod a10;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeLibraryAddScope {
    Specimen,
    Sample,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeLibraryAddCulture {
    EnUs,
    ZhCn,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryAddProfile {
    pub edition: InstrumentEdition,
    pub culture: NativeLibraryAddCulture,
}
impl Default for NativeLibraryAddProfile {
    fn default() -> Self {
        Self {
            edition: InstrumentEdition::Research,
            culture: NativeLibraryAddCulture::EnUs,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryAddCandidate {
    pub candidate_id: String,
    pub record: NativeLibraryRecord,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryAddDecision {
    pub candidate_id: String,
    pub replace: bool,
    pub apply_to_similar: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NativeLibraryAddRequest {
    pub existing: Vec<NativeLibraryRecord>,
    pub candidates: Vec<NativeLibraryAddCandidate>,
    pub scope: NativeLibraryAddScope,
    pub decisions: Vec<NativeLibraryAddDecision>,
    pub created_at: String,
    #[serde(default)]
    pub profile: NativeLibraryAddProfile,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeLibraryAddKind {
    Ordinary,
    Unstained,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NativeLibraryAddOutcome {
    Add,
    Replace,
    Skip,
    NeedsDecision,
    Unavailable,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeLibraryAddAction {
    pub candidate_id: String,
    pub kind: NativeLibraryAddKind,
    pub outcome: NativeLibraryAddOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeLibraryAddPrompt {
    pub candidate_id: String,
    pub kind: NativeLibraryAddKind,
    pub existing: NativeLibraryRecord,
    pub incoming: NativeLibraryRecord,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NativeLibraryAddPlan {
    pub entries: Vec<NativeLibraryRecord>,
    pub actions: Vec<NativeLibraryAddAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_prompt: Option<NativeLibraryAddPrompt>,
    /// Number of candidates not resolved, including the current prompt.
    pub unresolved: usize,
    pub blocked: usize,
}

fn known<'a, T>(v: &'a SavedField<T>, name: &str) -> Evidence<&'a T> {
    match v {
        SavedField::Decoded { value } => Ok(value),
        _ => Err(format!("Native Add requires source-owned {name}")),
    }
}
fn metadata(r: &NativeLibraryRecord) -> Evidence<&NativeLibrarySourceMetadata> {
    known(
        &r.catalog
            .as_ref()
            .ok_or("Missing native catalog metadata")?
            .source,
        "catalog metadata",
    )
}
fn instrument(r: &NativeLibraryRecord) -> Evidence<&SavedImportInstrument> {
    let context = known(
        r.import_instrument
            .as_ref()
            .ok_or("Missing native source instrument")?,
        "source instrument",
    )?;
    known(context.preferred(), "preferred source instrument")
}
fn nullable(v: &SavedField<String>, name: &str) -> Evidence<Option<String>> {
    match v {
        SavedField::Null => Ok(None),
        SavedField::Decoded { value } => Ok(Some(value.clone())),
        _ => Err(format!("Missing or invalid {name}")),
    }
}
/// Explicitly supported culture domain: ASCII and uncased CJK text. Reject
/// Unicode casing tables we have not checked against the shipped .NET runtime.
fn uppercase(s: &str) -> Evidence<String> {
    if s.chars().any(|c| {
        !c.is_ascii()
            && !matches!(c as u32,
        0x3000..=0x303f | 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff |
        0x20000..=0x2fa1f)
    }) {
        return Err("Native culture casing is unverified for this text; supported domain is ASCII and uncased CJK".into());
    }
    Ok(s.to_ascii_uppercase())
}
fn serial_number(r: &NativeLibraryRecord) -> Evidence<Option<String>> {
    if let Some(serial) = r.catalog.as_ref().and_then(|c| c.serial_number.as_ref()) {
        return nullable(serial, "catalog row serial number");
    }
    nullable(&instrument(r)?.serial_number, "instrument serial number")
}
fn source_name(r: &NativeLibraryRecord) -> Evidence<Option<String>> {
    nullable(&metadata(r)?.source_name, "source name")?
        .map(|s| uppercase(&s).map(|s| s.trim().to_owned()))
        .transpose()
}
fn family(r: &NativeLibraryRecord, profile: &NativeLibraryAddProfile) -> Evidence<i32> {
    let i = instrument(r)?;
    let mut t = *known(&i.novo_cyte_type, "instrument type")?;
    if t == 0 && i.kind == SavedImportInstrumentKind::Full {
        t = if *known(&i.for_cyte2, "historical instrument type")? {
            2
        } else {
            1
        };
    }
    match t {
        1 | 4 | 5 => Ok(t),
        2 => Ok(2),
        6 if profile.edition != InstrumentEdition::ClinicalOther => Ok(2),
        6 => Ok(6),
        3 if profile.edition != InstrumentEdition::ClinicalOther => Ok(3),
        3 => Ok(if *known(&i.advanteon_type, "Advanteon type")? == 2 {
            30
        } else {
            3
        }),
        // Native GetInstrumentName has a literal NovoCyte fallback, including
        // Lite type 0. Full type 0 alone takes the historical repair above.
        _ => Ok(1),
    }
}
// Preserve the observed configuration self-comparison defect: a known left
// config is required, but right config differences never discriminate matches.
fn config_readable(r: &NativeLibraryRecord) -> Evidence<()> {
    let instrument = instrument(r)?;
    // Full.ConfigName converts an explicit null/empty backing field to the
    // resource's Unname string before CreateCytometerLiteInfo. Since the native
    // comparison is left-to-left, the localized resource value is immaterial.
    if instrument.kind == SavedImportInstrumentKind::Full
        && matches!(instrument.config_name, SavedField::Null)
    {
        return Ok(());
    }
    known(&instrument.config_name, "left instrument configuration")?;
    Ok(())
}
fn channel_laser(s: &str) -> Evidence<usize> {
    let s = s.trim_matches(|c: char| c.is_ascii_whitespace());
    if s == "VSSC" {
        return Ok(1);
    }
    if matches!(s, "FSC" | "SSC" | "NonFL") {
        return Ok(2);
    }
    for (prefix, limit, laser) in [
        ("UV", 19, 0),
        ("VL", 18, 1),
        ("BL", 14, 2),
        ("YL", 11, 3),
        ("RL", 8, 4),
    ] {
        if let Some(n) = s.strip_prefix(prefix).and_then(|n| n.parse::<u32>().ok()) {
            if (1..=limit).contains(&n) && s == format!("{prefix}{n}") {
                return Ok(laser);
            }
        }
    }
    // Enum.Parse accepts integer enum values, including unnamed values.
    if let Ok(n) = s.parse::<i32>() {
        return Ok(match n {
            26..=33 | 509..=519 => 0,
            -3 | 8..=13 | 21 | 23 | 309..=318 => 1,
            14..=18 | 25 | 407..=411 => 3,
            6..=7 | 20 | 24 | 205..=208 => 4,
            _ => 2,
        });
    }
    Err(format!("Unsupported native channel enum {s:?}"))
}
/// A bounded exact subset of the native .NET Framework G15 number formatter.
/// Only exact binary values with <=15 significant decimal digits and the fixed
/// notation range are accepted. Rounded/exponent cases remain explicit unknown.
fn percentage_text(value: f64) -> Evidence<String> {
    if !value.is_finite() {
        return Err("Nonfinite checked-laser percentage".into());
    }
    if value == 0.0 {
        return Ok("0".into());
    }
    let abs = value.abs();
    if !(0.0001..1e15).contains(&abs) {
        return Err("Native checked-laser exponent formatting is unverified".into());
    }
    // A binary float with denominator 2^n has an exact terminating decimal.
    let bits = abs.to_bits();
    let significand = (bits & ((1u64 << 52) - 1)) | (1u64 << 52);
    let exponent = ((bits >> 52) & 0x7ff) as i32 - 1023 - 52;
    let (mut digits, scale) = if exponent >= 0 {
        (
            (significand as u128)
                .checked_shl(exponent as u32)
                .ok_or("Percentage exceeds exact formatter")?,
            0u32,
        )
    } else {
        let canceled = significand.trailing_zeros().min((-exponent) as u32);
        let scale = (-exponent) as u32 - canceled;
        if scale > 15 {
            return Err("Native checked-laser G15 rounding is unverified".into());
        }
        (
            ((significand >> canceled) as u128)
                .checked_mul(5u128.pow(scale))
                .ok_or("Percentage exceeds exact formatter")?,
            scale,
        )
    };
    let mut scale = scale;
    while scale > 0 && digits % 10 == 0 {
        digits /= 10;
        scale -= 1;
    }
    let raw = digits.to_string();
    let significant = raw.trim_end_matches('0').len();
    if significant > 15 {
        return Err("Native checked-laser G15 rounding is unverified".into());
    }
    let result = if scale == 0 {
        raw
    } else if scale as usize >= raw.len() {
        format!("0.{}{raw}", "0".repeat(scale as usize - raw.len()))
    } else {
        let split = raw.len() - scale as usize;
        format!("{}.{}", &raw[..split], &raw[split..])
    };
    Ok(if value < 0.0 {
        format!("-{result}")
    } else {
        result
    })
}
fn checked_lasers(r: &NativeLibraryRecord) -> Evidence<String> {
    checked_lasers_using(r, &r.reference.calibration.laser_power_percentages)
}
fn catalog_checked_lasers(r: &NativeLibraryRecord) -> Evidence<String> {
    match a10::powers(r)? {
        Some((_, percentages)) => checked_lasers_using(r, &percentages),
        None => checked_lasers(r),
    }
}
fn checked_lasers_using(
    r: &NativeLibraryRecord,
    percentages_field: &SavedField<BTreeMap<String, f64>>,
) -> Evidence<String> {
    let pulse = r
        .reference
        .height
        .as_ref()
        .filter(|p| !p.channels.is_empty() && !p.channel_parameters.is_empty())
        .or_else(|| {
            r.reference
                .area
                .as_ref()
                .filter(|p| !p.channels.is_empty() && !p.channel_parameters.is_empty())
        });
    let Some(pulse) = pulse else {
        return Ok(String::new());
    };
    let mut lasers = BTreeSet::new();
    for channel in &pulse.channels {
        lasers.insert(channel_laser(channel)?);
    }
    let percentages = match percentages_field {
        SavedField::Null => None,
        SavedField::Decoded { value } => Some(value),
        _ => {
            return Err(
                "Missing source laser-power percentages (not an explicit null default)".into(),
            )
        }
    };
    let names = [
        ("UV", "nm349"),
        ("V", "nm405"),
        ("B", "nm488"),
        ("Y", "nm561"),
        ("R", "nm640"),
    ];
    let mut result = Vec::new();
    for l in lasers {
        let (name, key) = names[l];
        let pct = percentages.and_then(|m| m.get(key)).copied().unwrap_or(1.0);
        result.push(if pct == 1.0 {
            name.to_owned()
        } else {
            format!("{name}-{}%", percentage_text(pct * 100.0)?)
        });
    }
    Ok(result.join(", "))
}
#[derive(Clone, Debug)]
enum Truth {
    Yes,
    No,
    Unknown(String),
}
fn equality<T: PartialEq>(left: Evidence<T>, right: Evidence<T>) -> Truth {
    match (left, right) {
        (Ok(a), Ok(b)) => {
            if a == b {
                Truth::Yes
            } else {
                Truth::No
            }
        }
        (Err(e), _) | (_, Err(e)) => Truth::Unknown(e),
    }
}
fn all(values: impl IntoIterator<Item = Truth>) -> Truth {
    let mut error = None;
    for v in values {
        match v {
            Truth::No => return Truth::No,
            Truth::Unknown(e) => {
                error.get_or_insert(e);
            }
            Truth::Yes => {}
        }
    }
    error.map(Truth::Unknown).unwrap_or(Truth::Yes)
}
fn same_settings(
    a: &NativeLibraryRecord,
    b: &NativeLibraryRecord,
    p: &NativeLibraryAddProfile,
) -> Truth {
    all([
        equality(family(a, p), family(b, p)),
        equality(config_readable(a), Ok(())),
    ])
}
fn duplicate(
    a: &NativeLibraryRecord,
    b: &NativeLibraryRecord,
    p: &NativeLibraryAddProfile,
) -> Truth {
    duplicate_impl(a, b, p, false)
}
fn catalog_duplicate(
    a: &NativeLibraryRecord,
    b: &NativeLibraryRecord,
    p: &NativeLibraryAddProfile,
) -> Truth {
    duplicate_impl(a, b, p, true)
}
fn duplicate_impl(
    a: &NativeLibraryRecord,
    b: &NativeLibraryRecord,
    p: &NativeLibraryAddProfile,
    readback_left: bool,
) -> Truth {
    let time = |r: &NativeLibraryRecord| -> Evidence<String> {
        known(&metadata(r)?.acquisition_time, "acquisition timestamp")?.second_key()
    };
    all([
        equality(Ok(a.is_unstained), Ok(b.is_unstained)),
        equality(uppercase(&a.dye), uppercase(&b.dye)),
        equality(time(a), time(b)),
        equality(
            if readback_left {
                catalog_checked_lasers(a)
            } else {
                checked_lasers(a)
            },
            checked_lasers(b),
        ),
        equality(serial_number(a), serial_number(b)),
        if a.is_unstained {
            Truth::Yes
        } else {
            equality(source_name(a), source_name(b))
        },
        same_settings(a, b, p),
    ])
}
fn standard_family(
    a: &NativeLibraryRecord,
    b: &NativeLibraryRecord,
    p: &NativeLibraryAddProfile,
) -> Truth {
    let marker = |r: &NativeLibraryRecord| -> Evidence<String> {
        uppercase(known(&metadata(r)?.marker, "marker")?)
    };
    let control = |r: &NativeLibraryRecord| -> Evidence<i32> {
        Ok(*known(&metadata(r)?.control_type, "control type")?)
    };
    all([
        equality(Ok(a.is_unstained), Ok(b.is_unstained)),
        equality(uppercase(&a.dye), uppercase(&b.dye)),
        equality(marker(a), marker(b)),
        equality(control(a), control(b)),
        same_settings(a, b, p),
    ])
}
fn standard_after_replace(
    incoming: &NativeLibraryRecord,
    old: &NativeLibraryRecord,
    initial: &[NativeLibraryRecord],
    p: &NativeLibraryAddProfile,
) -> Evidence<bool> {
    if incoming.is_unstained {
        return Ok(false);
    }
    let old_standard = old
        .catalog
        .as_ref()
        .ok_or("Missing existing standard state")?
        .is_standard;
    let new_standard = incoming
        .catalog
        .as_ref()
        .ok_or("Missing incoming standard state")?
        .is_standard;
    if !old_standard {
        return Ok(new_standard);
    }
    let mut unknown = None;
    for r in initial {
        let standard = r
            .catalog
            .as_ref()
            .map(|c| if c.is_standard { Truth::Yes } else { Truth::No })
            .unwrap_or_else(|| Truth::Unknown("Missing catalog standard state".into()));
        let not_duplicate = match catalog_duplicate(r, incoming, p) {
            Truth::Yes => Truth::No,
            Truth::No => Truth::Yes,
            u => u,
        };
        match all([standard, standard_family(r, incoming, p), not_duplicate]) {
            Truth::Yes => return Ok(false),
            Truth::Unknown(e) => {
                unknown.get_or_insert(e);
            }
            Truth::No => {}
        }
    }
    if let Some(e) = unknown {
        Err(e)
    } else {
        Ok(true)
    }
}

/// Native database write/readback projection, separate from immutable donor
/// context. Matching/standard decisions happen before this normalization.
fn normalize_catalog(record: &mut NativeLibraryRecord, replacing: bool) -> Evidence<()> {
    a10::apply_persistence(record, replacing)?;
    let unstained = record.is_unstained;
    let serial = serial_number(record)?.unwrap_or_default();
    let catalog = record
        .catalog
        .as_mut()
        .ok_or("Missing incoming catalog metadata")?;
    let SavedField::Decoded { value: source } = &mut catalog.source else {
        return Err("Missing or invalid catalog source metadata".into());
    };
    known(&source.control_type, "control type for persistence")?;
    let note = known(&source.note, "non-null note for persistence")?.replace('\r', "");
    let (name, display, marker) = if unstained {
        (String::new(), String::new(), String::new())
    } else {
        (
            nullable(&source.source_name, "source name for persistence")?.unwrap_or_default(),
            nullable(&source.display_name, "display name for persistence")?.unwrap_or_default(),
            nullable(&source.marker, "marker for persistence")?.unwrap_or_default(),
        )
    };
    source.source_name = SavedField::Decoded { value: name };
    source.display_name = SavedField::Decoded { value: display };
    source.marker = SavedField::Decoded { value: marker };
    source.note = SavedField::Decoded { value: note };
    catalog.serial_number = Some(SavedField::Decoded { value: serial });
    if unstained {
        catalog.is_standard = false;
    }
    Ok(())
}

/// Preview only. The caller must not commit a plan with blocked/unresolved rows,
/// and must recheck its catalog generation before an atomic store replacement.
pub fn plan(request: NativeLibraryAddRequest) -> Result<NativeLibraryAddPlan, String> {
    if request.existing.len() > 10_000
        || request.candidates.len() > 10_000
        || request.decisions.len() > 10_000
    {
        return Err("Native Add exceeds the 10000-row bound".into());
    }
    crate::native_library::validate_created_at(&request.created_at)?;
    let mut ids = BTreeSet::new();
    for record in &request.existing {
        record.validate()?;
        if !ids.insert(record.id.as_str()) {
            return Err("Duplicate existing native library ID".into());
        }
    }
    let mut candidate_ids = BTreeSet::new();
    for candidate in &request.candidates {
        candidate.record.validate()?;
        if candidate.candidate_id.trim().is_empty()
            || candidate.candidate_id.len() > 4096
            || ids.contains(candidate.candidate_id.as_str())
            || !candidate_ids.insert(candidate.candidate_id.as_str())
        {
            return Err(
                "Candidate IDs must be bounded, unique and disjoint from the initial catalog"
                    .into(),
            );
        }
    }
    let mut decisions = BTreeMap::new();
    for d in &request.decisions {
        if !candidate_ids.contains(d.candidate_id.as_str())
            || decisions.insert(d.candidate_id.as_str(), d).is_some()
        {
            return Err("Unknown or repeated native Add decision".into());
        }
    }
    let mut order: Vec<_> = request.candidates.iter().collect();
    if request.scope == NativeLibraryAddScope::Specimen {
        order.sort_by_key(|c| c.record.is_unstained);
    }
    let mut result = NativeLibraryAddPlan {
        entries: request.existing.clone(),
        actions: Vec::new(),
        next_prompt: None,
        unresolved: 0,
        blocked: 0,
    };
    let mut repeated = [None, None];
    for (position, candidate) in order.iter().enumerate() {
        let incoming = &candidate.record;
        let kind = if incoming.is_unstained {
            NativeLibraryAddKind::Unstained
        } else {
            NativeLibraryAddKind::Ordinary
        };
        let mut action = NativeLibraryAddAction {
            candidate_id: candidate.candidate_id.clone(),
            kind,
            outcome: NativeLibraryAddOutcome::Unavailable,
            matched_id: None,
            reason: None,
        };
        // Incomplete donor evidence cannot become an apparently matchable newly
        // created row merely because the initial catalog happens to be empty.
        if let Truth::Unknown(e) = duplicate(incoming, incoming, &request.profile) {
            action.reason = Some(e);
            result.blocked += 1;
            result.actions.push(action);
            continue;
        }
        let mut matched = None;
        let mut unknown = None;
        for (i, old) in request.existing.iter().enumerate() {
            match catalog_duplicate(old, incoming, &request.profile) {
                Truth::Yes => {
                    matched = Some(i);
                    break;
                }
                Truth::No => {}
                Truth::Unknown(e) => {
                    unknown = Some(e);
                    break;
                }
            }
        }
        if let Some(e) = unknown {
            action.reason = Some(e);
            result.blocked += 1;
            result.actions.push(action);
            continue;
        }
        let mut record = incoming.clone();
        if let Some(index) = matched {
            let old = &request.existing[index];
            action.matched_id = Some(old.id.clone());
            let group = if request.scope == NativeLibraryAddScope::Sample {
                0
            } else {
                usize::from(incoming.is_unstained)
            };
            let replace = if let Some(answer) = repeated[group] {
                Some(answer)
            } else if let Some(d) = decisions.get(candidate.candidate_id.as_str()) {
                if d.apply_to_similar {
                    repeated[group] = Some(d.replace);
                }
                Some(d.replace)
            } else {
                None
            };
            let Some(replace) = replace else {
                action.outcome = NativeLibraryAddOutcome::NeedsDecision;
                result.next_prompt = Some(NativeLibraryAddPrompt {
                    candidate_id: candidate.candidate_id.clone(),
                    kind,
                    existing: old.clone(),
                    incoming: incoming.clone(),
                });
                result.unresolved = order.len() - position;
                result.actions.push(action);
                break;
            };
            if !replace {
                action.outcome = NativeLibraryAddOutcome::Skip;
                result.actions.push(action);
                continue;
            }
            let standard =
                match standard_after_replace(incoming, old, &request.existing, &request.profile) {
                    Ok(s) => s,
                    Err(e) => {
                        action.reason = Some(e);
                        result.blocked += 1;
                        result.actions.push(action);
                        continue;
                    }
                };
            record.id = old.id.clone();
            record.revision = result.entries[index]
                .revision
                .checked_add(1)
                .ok_or("Native library revision overflow")?;
            let cat = record
                .catalog
                .as_mut()
                .ok_or("Missing incoming catalog metadata")?;
            cat.is_standard = standard;
            cat.created_at = Some(request.created_at.clone());
            // Native SQL UPDATE intentionally retains the old acquisition time,
            // including subsecond ticks and original serialization carrier.
            let old_time = metadata(old)?.acquisition_time.clone();
            if let SavedField::Decoded { value } = &mut cat.source {
                value.acquisition_time = old_time;
            }
            if let Err(e) = normalize_catalog(&mut record, true) {
                action.reason = Some(e);
                result.blocked += 1;
                result.actions.push(action);
                continue;
            }
            record.validate()?;
            result.entries[index] = record;
            action.outcome = NativeLibraryAddOutcome::Replace;
        } else {
            record.id = candidate.candidate_id.clone();
            record.revision = 1;
            let cat = record
                .catalog
                .as_mut()
                .ok_or("Missing incoming catalog metadata")?;
            cat.created_at = Some(request.created_at.clone());
            if incoming.is_unstained {
                cat.is_standard = false;
            }
            if let Err(e) = normalize_catalog(&mut record, false) {
                action.reason = Some(e);
                result.blocked += 1;
                result.actions.push(action);
                continue;
            }
            record.validate()?;
            result.entries.push(record);
            action.outcome = NativeLibraryAddOutcome::Add;
        }
        result.actions.push(action);
    }
    if result.entries.len() > 10_000 {
        return Err("Native Add result exceeds the 10000-row catalog bound".into());
    }
    Ok(result)
}

#[cfg(test)]
#[path = "native_library_add_tests.rs"]
mod tests;
