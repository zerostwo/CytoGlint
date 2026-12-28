import {preferences as spacePreferences} from "./space-context.ts";
/** Lot metadata for new samples. No raw lot file or instrument targets are stored. */
export type ReagentLot = {
  type: string;
  id: string;
  expires?: string;
  file?: string;
  sha256?: string;
};
export type LotRow = ReagentLot & { active: boolean };
export const reagentLotStorageKey = "flowforge.reagent-lots.v1";
export const qcParticles = "QC Particles";
export const lotDownloadPage = "https://www.agilent.com/en/support/qc-particles-lot-file";

// Full-file fingerprints of the published SSnnnnnn.lot downloads. Several
// lots have identical files. A digest alone never determines a lot ID.
// Recheck with evidence/inspect-lots71.mjs against the public list above.
const published = new Map<string, string>();
for (const [hash, ids] of [
  ["427a21b774c1d555f9628e5f10d16d34e6a6d850e4c9dd2149a82d16d85d5211",
   "SS000375 SS000392 SS000458 SS000459 SS000460 SS000479 SS000493 SS000507 SS000527 SS000535 SS000552 SS000578 SS000638 SS000673 SS000692 SS000751 SS000808 SS000837 SS000895 SS000933 SS000992 SS001075 SS001076 SS001115 SS001137 SS001156"],
  ["c995d1f2cd3240d3dfa74d419f8d008e4a8b92c504d44d5d47fd5785055fdafd", "SS001176 SS001180 SS001246 SS001247"],
  ["b1bba43a4db16d222f5ec8da9af05450e623ed076df42961117db2233c0fbf97", "SS001293 SS001294"],
  ["7dd1ce1907e8c9cc269099f5551d3c2311eb250c8e3d704cbf46b407d032205e", "SS001357 SS001358"],
  ["f32851002412093a7249acd5800095172856628dd51a36c6226982dc5bd7cf97", "SS001388 SS001406 SS001434 SS001435 SS001463"],
  ["1b23f55d6108741626ef7a0aa0e1b391b7bd47337474ed3ccc510e82a571624f", "SS001490 SS001491 SS001520 SS001521"],
  ["4366762233dcd3249d21190aeac3e01389ff203f204dd9b85ce6d8caf8ff8709", "SS001576"],
  ["0a8afa238a9bc94ab239da5877303e6f2377ec3b1cea825ee68e52aa4edac92c", "SS001604 SS001633"],
  ["0475abc578638792c11564107091c414099a6e44520689f82710c5010e0b61ca", "SS001647 SS001677"],
  ["65804ed12412e08345b9290cf7b99feb872d41a64eb26d9cf4f328d0fd7a398c", "SS001704"],
  ["12da480c6d827ff692ae0407669b3ff3a096a6dd28916d666072d72ff602dc02", "SS001742"],
]) for (const id of ids.split(" ")) published.set(id, hash);

const maxTypes = 32;
export const maxLots = 500;
export type LotIssue = "name" | "unknown" | "mismatch" | "unavailable" | "invalid" |
  "duplicate" | "capacity" | "changed" | "storage";

export class LotError extends Error {
  readonly issue: LotIssue;
  constructor(issue: LotIssue) {
    super(issue);
    this.issue = issue;
  }
}

function publishedId(name: string) {
  return /^(SS[0-9]{6})\.lot$/i.exec(name)?.[1]?.toUpperCase();
}

export async function readLotFile(file: File): Promise<ReagentLot> {
  const id = publishedId(file.name);
  if (!id) throw new LotError("name");
  const expected = published.get(id);
  if (!expected) throw new LotError("unknown");
  if (!file.size || file.size > 1024 * 1024) throw new LotError("mismatch");
  if (!globalThis.crypto?.subtle) throw new LotError("unavailable");
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
  if (sha256 !== expected) throw new LotError("mismatch");
  return { type: qcParticles, id, file: file.name, sha256 };
}

export function validLotDate(value: string) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}

// Expiry is inclusive through the end of the local calendar day.
export function isExpiredLot(lot: ReagentLot, now = new Date()) {
  const today = [now.getFullYear().toString().padStart(4,"0"),
    String(now.getMonth()+1).padStart(2,"0"), String(now.getDate()).padStart(2,"0")].join("-");
  return !!lot.expires && lot.expires < today;
}

export function validLotText(text: unknown): text is string {
  return typeof text === "string" && text.length > 0 && text.length <= 64 &&
    text === text.trim() && !/^[=+@-]|[\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text);
}

export function isReagentLot(value: unknown): value is ReagentLot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const {type,id,expires,file,sha256} = value as ReagentLot;
  if (!validLotText(type) || !validLotText(id) ||
      (expires !== undefined && (typeof expires !== "string" || !validLotDate(expires))) ||
      Object.keys(value).some(k => !["type","id","expires","file","sha256"].includes(k))) return false;
  if (file === undefined && sha256 === undefined) return true;
  return type === qcParticles && typeof file === "string" && publishedId(file) === id &&
    typeof sha256 === "string" && published.get(id) === sha256;
}

const key = (s: string) => s.normalize("NFC").toUpperCase();

export function parseLots(raw: string | null): LotRow[] {
  if (raw === null) return [];
  if (raw.length > 1024 * 1024) throw new LotError("capacity");
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    throw new LotError("invalid");
  }
  if (!Array.isArray(rows)) throw new LotError("invalid");
  if (rows.length > maxLots) throw new LotError("capacity");
  const types = new Map<string, string>();
  const activeTypes = new Set<string>();
  const pairs = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new LotError("invalid");
    const { active, ...lot } = row;
    if (typeof active !== "boolean" || !isReagentLot(lot)) throw new LotError("invalid");
    const type = key(lot.type);
    if ((types.get(type) ?? (type === key(qcParticles) ? qcParticles : lot.type)) !== lot.type) {
      throw new LotError("invalid");
    }
    const pair = type + "\n" + key(lot.id);
    if (pairs.has(pair) || active && activeTypes.has(type)) throw new LotError("duplicate");
    pairs.add(pair);
    if (active) activeTypes.add(type);
    types.set(type,lot.type);
    if (types.size > maxTypes) throw new LotError("capacity");
  }
  return rows;
}

export function selectLot(rows: LotRow[], type: string, id: string): LotRow[] {
  return rows.map(row => row.type !== type ? row : { ...row, active: row.id === id });
}

/** Add or explicitly edit a record. Re-importing a known file keeps its user-entered date. */
export function putLot(rows: LotRow[], lot: ReagentLot, editing?: LotRow): LotRow[] {
  if (!isReagentLot(lot)) throw new LotError("invalid");
  if (editing && !rows.includes(editing)) throw new LotError("changed");
  const type = [qcParticles, ...rows.map(r => r.type)].find(t => key(t) === key(lot.type)) ?? lot.type;
  const old = rows.find(r => r.type === type && key(r.id) === key(lot.id));
  if (old && old !== editing && !lot.file) throw new LotError("duplicate");
  const expires = lot.expires ?? (lot.file && !editing ? old?.expires : undefined);
  const row = { ...lot, type, ...(expires ? { expires } : {}), active: true };
  const result = selectLot(rows.filter(r => r !== old && r !== editing), type, "");
  return parseLots(JSON.stringify([...result, row]));
}

export function readLotStore(): string | null {
  try {
    return spacePreferences.getItem(reagentLotStorageKey);
  } catch {
    throw new LotError("storage");
  }
}

export function selectedLots(rows: LotRow[]): ReagentLot[] {
  return rows.filter(row => row.active).map(({ active, ...lot }) => lot);
}

export function activeReagentLots(): ReagentLot[] {
  try {
    return selectedLots(parseLots(readLotStore()));
  } catch {
    return [];
  }
}

export function saveLots(rows: LotRow[], original: string | null) {
  const data = JSON.stringify(rows);
  parseLots(data);
  if (readLotStore() !== original) throw new LotError("changed");
  try {
    spacePreferences.setItem(reagentLotStorageKey, data);
  } catch {
    throw new LotError("storage");
  }
}
