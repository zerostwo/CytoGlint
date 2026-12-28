import { aliasValues, canAlias, MAX_ALIAS_LENGTH, type ChannelAliases } from "./channel-aliases.ts";
import type { Sample } from "./types";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();
const limit = 16 * 1024 * 1024;
const ambiguous = "Parameter aliases are blank or ambiguous";
function invalid(): never {
  throw Error("Cannot verify FCS channel identities and data offsets");
}

// Accept only the single-dataset float output of flow-core write_configured.
// In particular a source FCS, concatenated dataset or unrecognized layout
// must not pass through the rewriting path.
function readText(text: string) {
  const delimiter = text[0];
  if (!/^[!-~]$/.test(delimiter) || /\d/.test(delimiter)) invalid();
  const tags = new Map<string, string>();
  const keys = new Set<string>();
  let start = 1;
  function field() {
    let end = start;
    do {
      end = text.indexOf(delimiter, end);
      if (end < 0) invalid();
      if (text[end + 1] !== delimiter) break;
      end += 2;
    } while (true);
    if (end === start) invalid();
    const value = text.slice(start, end).replaceAll(delimiter + delimiter, delimiter);
    start = end + 1;
    return value;
  }
  while (start < text.length) {
    const name = field();
    const k = name.trim().toUpperCase();
    if (keys.has(k) || !k) invalid();
    keys.add(k);
    // Match event_export.rs, including the case where no acquired stain
    // differed from its detector, so the engine had no aliases to check.
    const raw = k.replace(/^[$#]+/, "");
    if (
      /^(SPILL|SPILLOVER|COMP|SPECTRALMATRIX|UNMIXINGMATRIX)$|^(DFC|NCSPILL|NCFLUORO|NCREFERENCE|NCCHANNEL)/.test(
        raw,
      )
    )
      throw Error("Keep detector names for files with channel-linked metadata");
    tags.set(name, field());
  }
  return tags;
}

function prefix(tags: Map<string, string>, version: string, length: number) {
  const fields = [...tags.keys(), ...tags.values()];
  if (version === "FCS3.0" && fields.some((s) => /[^\x00-\x7f]/.test(s)))
    throw Error("Use FCS 3.1 for non-ASCII labels or keywords");
  // Numeric offsets have a fixed width. Never choose a digit, or a delimiter
  // at the start of a field where escaping would be ambiguous.
  const first = new Set(fields.map((s) => s[0]));
  let sep = "|";
  for (let c = 33; first.has(sep); c++) {
    if (c > 126) throw Error("No unambiguous FCS delimiter");
    if (c < 48 || c > 57) sep = String.fromCharCode(c);
  }
  const escape = (s: string) => s.replaceAll(sep, () => sep + sep);
  const encode = () =>
    encoder.encode(sep + [...tags].map(([k, v]) => escape(k) + sep + escape(v)).join(sep) + sep);
  const size = encode().length;
  if (size > limit) throw Error("TEXT exceeds 16 MiB");
  const begin = 58 + size;
  const end = begin + length - 1;
  tags.set("$BEGINDATA", String(begin).padStart(20, "0"));
  tags.set("$ENDDATA", String(end).padStart(20, "0"));
  const offsets = [58, begin - 1, end > 99_999_999 ? 0 : begin, end > 99_999_999 ? 0 : end, 0, 0];
  const header = encoder.encode(version + "    " + offsets.map((n) => String(n).padStart(8)).join(""));
  const body = encode();
  if (header.length !== 58 || body.length !== size) invalid();
  const result = new Uint8Array(begin);
  result.set(header);
  result.set(body, 58);
  return result;
}

// The engine must have already exported with aliases:true. Keep its metadata,
// population, post-gain and legacy checks. Return DATA as an unmodified view
// rather than allocating another full event buffer for a batch ZIP.
export function fcsAliasParts(
  bytes: Uint8Array,
  s: Sample,
  state: ChannelAliases,
  raw: boolean,
  count: number,
  format: "fcs30" | "fcs31",
): Uint8Array[] {
  if (!state.has(s.id)) return [bytes];
  const values = aliasValues(state, s);
  if (!values.size) invalid();
  const channels = raw ? (s.source_original_channels ?? s.original_channels) : s.channels;
  const version = format === "fcs30" ? "FCS3.0" : "FCS3.1";
  const header = decoder.decode(bytes.subarray(0, 58));
  if (header.length !== 58 || !header.startsWith(version + "    ")) invalid();
  function offset(i: number) {
    const part = header.slice(i, i + 8);
    if (!/^ *[0-9]+$/.test(part)) invalid();
    return Number(part);
  }
  const begin = offset(18) + 1;
  const end = bytes.length - 1;
  if (
    offset(10) !== 58 ||
    begin <= 58 ||
    begin > 58 + limit ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !channels.length ||
    bytes.length - begin !== count * channels.length * 4 ||
    offset(26) !== (end > 99_999_999 ? 0 : begin) ||
    offset(34) !== (end > 99_999_999 ? 0 : end) ||
    offset(42) ||
    offset(50)
  )
    invalid();
  const tags = readText(decoder.decode(bytes.subarray(58, begin)));
  const required = {
    $MODE: "L",
    $DATATYPE: "F",
    $BYTEORD: "1,2,3,4",
    $NEXTDATA: "0",
    $BEGINSTEXT: "0",
    $ENDSTEXT: "0",
    $BEGINANALYSIS: "0",
    $ENDANALYSIS: "0",
    $TOT: String(count),
    $PAR: String(channels.length),
    $BEGINDATA: String(begin).padStart(20, "0"),
    $ENDDATA: String(end).padStart(20, "0"),
  };
  for (const [k, v] of Object.entries(required)) if (tags.get(k) !== v) invalid();

  const working = new Map<string, string>();
  for (const [i, value] of values) {
    if (
      !canAlias(s, i) ||
      !value ||
      value !== value.trim() ||
      value.length > MAX_ALIAS_LENGTH ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
    )
      invalid();
    working.set(s.channels[i].name, value);
  }
  const originalNames = new Set<string>();
  const finalNames = new Set<string>();
  const canonical = (name: string) => name.normalize("NFKC").trim().toUpperCase();
  for (const { name } of channels) {
    const key = canonical(name);
    if (!key || originalNames.has(key)) throw Error(ambiguous);
    originalNames.add(key);
  }
  for (const [i, c] of channels.entries()) {
    const p = "$P" + (i + 1);
    const label = c.label?.trim() || c.name;
    const stain = label === c.name ? c.label || undefined : c.name;
    if (
      tags.get(p + "N") !== label ||
      tags.get(p + "S") !== stain ||
      tags.get(p + "B") !== "32" ||
      tags.get(p + "E") !== "0,0" ||
      !tags.has(p + "R")
    )
      invalid();
    const value = working.get(c.name);
    const key = canonical(value ?? label);
    if (!key || finalNames.has(key) || (value && originalNames.has(key) && key !== canonical(c.name)))
      throw Error(ambiguous);
    finalNames.add(key);
    if (value) {
      tags.set(p + "N", value);
      tags.set(p + "S", c.name);
      working.delete(c.name);
    }
  }
  if (working.size) invalid();
  return [prefix(tags, version, bytes.length - begin), bytes.subarray(begin)];
}
