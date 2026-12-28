// A signature covers one immutable browser project, including its presentation.
// The label is supplied by the operator. Neither the label nor a bundled key
// establishes an account identity. No credentials or private keys are exported.
export const roles = ["author", "review", "approve"] as const;
export type Role = (typeof roles)[number];
export type Purpose = { role: Role; signer: string; comment: string };
type Statement = Purpose & {
  time: string;
  digest: string;
  parent: string;
  origin: string;
  key: string;
  nonce: string;
};
export type ProjectProof = Statement & { client: string; auth: string; signature: string };
export type CheckedProof = {
  record: ProjectProof;
  fingerprint: string;
  valid: boolean;
  sourceMatches?: boolean;
};
export type SigningKey = { id: string; key: string };

const fields = [
  "role",
  "signer",
  "comment",
  "time",
  "digest",
  "parent",
  "origin",
  "key",
  "nonce",
  "client",
  "auth",
  "signature",
];
const maxHeader = 256 * 1024;
export const maxEntries = 64;
const prefix = '{"flowforge_signatures":';
const encode = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid CytoGlint signature record");
}
const b64 = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
function bytes(text: string, max = 4096) {
  check(text.length > 0 && text.length <= max && /^[\w-]+$/.test(text));
  const raw = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  check(b64(raw) === text);
  return raw;
}
const hash = async (input: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", input));
export async function projectDigest(text: string) {
  return Array.from(await hash(encode(text)), (x) => x.toString(16).padStart(2, "0")).join("");
}
const hex = (s: string) => /^[a-f0-9]{64}$/.test(s);
export function validPurpose(item: Purpose) {
  const clean = (s: string, n: number) =>
    typeof s === "string" &&
    s === s.trim() &&
    s.length <= n &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(s);
  return (
    roles.includes(item.role) && clean(item.signer, 48) && item.signer.length > 0 && clean(item.comment, 256)
  );
}
function validate(r: ProjectProof) {
  check(
    r &&
      Object.keys(r).length === fields.length &&
      fields.every((k) => Object.hasOwn(r, k) && typeof r[k as keyof ProjectProof] === "string"),
  );
  check(
    validPurpose(r) &&
      hex(r.digest) &&
      (r.parent === "" || hex(r.parent)) &&
      r.origin.length <= 256 &&
      new Date(r.time).toISOString() === r.time &&
      r.key.length <= 180 &&
      r.auth.length <= 1024 &&
      r.client.length <= 4096 &&
      r.signature.length <= 128 &&
      r.nonce.length === 43,
  );
}
export function attachProofs(file: string, records: readonly ProjectProof[]) {
  if (!records.length) return file;
  check(file.startsWith("{") && !file.startsWith(prefix) && records.length <= maxEntries);
  records.forEach(validate);
  const header = prefix + JSON.stringify({ version: 1, records }) + ",";
  check(encode(header).length <= maxHeader);
  return header + file.slice(1);
}
// Only decode the bounded leading object. Never materialize millions of
// event values to inspect a signature log.
export function detachProofs(file: string): { project: string; records: ProjectProof[] } {
  if (!file.startsWith(prefix)) return { project: file, records: [] };
  let depth = 0,
    quote = false,
    escape = false;
  for (let i = prefix.length; i < Math.min(maxHeader, file.length); i++) {
    const c = file[i];
    if (quote) {
      if (escape) escape = false;
      else if (c === "\\") escape = true;
      else if (c === '"') quote = false;
    } else if (c === '"') quote = true;
    else if (c === "{" || c === "[") check(++depth <= 8);
    else if ((c === "}" || c === "]") && --depth === 0) {
      check(file[i + 1] === "," && encode(file.slice(0, i + 2)).length <= maxHeader);
      const header = JSON.parse(file.slice(prefix.length, i + 1));
      check(
        header?.version === 1 &&
          Object.keys(header).length === 2 &&
          Array.isArray(header.records) &&
          header.records.length > 0 &&
          header.records.length <= maxEntries,
      );
      const records: ProjectProof[] = header.records;
      records.forEach(validate);
      check(JSON.stringify({ version: 1, records }) === file.slice(prefix.length, i + 1));
      const project = "{" + file.slice(i + 2);
      check(!project.startsWith(prefix));
      return { project, records };
    }
  }
  throw Error("Invalid CytoGlint signature header");
}

function statement(r: Statement) {
  return [
    "FlowForge.project.v1",
    r.digest,
    r.parent,
    r.role,
    r.signer,
    r.comment,
    r.time,
    r.origin,
    r.key,
    r.nonce,
  ];
}
export const proofChallenge = (r: Statement) => hash(encode(JSON.stringify(statement(r))));
export function proofId(r: ProjectProof) {
  return projectDigest(JSON.stringify([...statement(r), r.client, r.auth, r.signature]));
}
// WebAuthn ES256 supplies a DER SEQUENCE. Web Crypto accepts two fixed-width
// unsigned integers. Signature verification itself is handled by the browser.
function rawSignature(der: Uint8Array) {
  check(der[0] === 0x30 && der[1] === der.length - 2 && der.length <= 72);
  const out = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    check(der[at++] === 2);
    const len = der[at++];
    check(len >= 1 && len <= 33 && at + len <= der.length && der[at] < 128);
    const start = at + (der[at] === 0 ? 1 : 0);
    if (start !== at) check(len > 1 && der[start] >= 128);
    at += len;
    check(at - start <= 32);
    out.set(der.subarray(start, at), end - (at - start));
  }
  check(at === der.length);
  return out;
}
async function checkProof(r: ProjectProof) {
  validate(r);
  const url = new URL(r.origin);
  check(
    url.origin === r.origin &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))),
  );
  const client = bytes(r.client),
    info = JSON.parse(decode(client));
  check(
    info.type === "webauthn.get" &&
      info.origin === r.origin &&
      (info.crossOrigin === false || info.crossOrigin === undefined) &&
      info.topOrigin === undefined &&
      bytes(r.nonce).length === 32 &&
      info.challenge === b64(await proofChallenge(r)),
  );
  const auth = bytes(r.auth);
  check(
    auth.length >= 37 && (auth[32] & 5) === 5 && !(auth[32] & 64) && (!(auth[32] & 16) || !!(auth[32] & 8)),
  );
  check((await hash(encode(url.hostname))).every((v, i) => auth[i] === v));
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth);
  signed.set(await hash(client), auth.length);
  const key = await crypto.subtle.importKey(
    "spki",
    bytes(r.key),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    rawSignature(bytes(r.signature)),
    signed,
  );
}
export async function verifyProofs(
  records: readonly ProjectProof[],
  source?: string,
): Promise<CheckedProof[]> {
  const sourceHash = source === undefined ? undefined : await projectDigest(source);
  check(records.length <= maxEntries);
  let previous = "",
    intact = true;
  const rows: CheckedProof[] = [];
  for (const record of records) {
    let valid = false;
    try {
      valid = intact && record.parent === previous && (await checkProof(record));
    } catch {
      /* show as invalid */
    }
    intact = valid;
    const fingerprint = valid
      ? Array.from(await hash(bytes(record.key)), (n) => n.toString(16).padStart(2, "0")).join("")
      : "";
    rows.push({
      record,
      valid,
      fingerprint,
      sourceMatches: sourceHash === undefined ? undefined : sourceHash === record.digest,
    });
    previous = await proofId(record);
  }
  return rows;
}
const random = () => crypto.getRandomValues(new Uint8Array(32));
export async function registerKey(signal: AbortSignal): Promise<SigningKey> {
  const created = (await navigator.credentials.create({
    signal,
    publicKey: {
      rp: { name: "CytoGlint", id: location.hostname },
      user: {
        id: random(),
        name: "CytoGlint · " + crypto.randomUUID().slice(0, 8),
        displayName: "CytoGlint",
      },
      challenge: random(),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      attestation: "none",
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      timeout: 90000,
    },
  })) as PublicKeyCredential | null;
  check(created);
  const reply = created.response as AuthenticatorAttestationResponse;
  const key = reply.getPublicKey();
  check(reply.getPublicKeyAlgorithm() === -7 && key);
  return { id: created.id, key: b64(new Uint8Array(key)) };
}

export async function signProject(
  purpose: Purpose,
  device: SigningKey,
  digest: string,
  prior: CheckedProof[],
  signal: AbortSignal,
): Promise<CheckedProof[]> {
  check(validPurpose(purpose) && hex(digest) && prior.length < maxEntries && prior.every((p) => p.valid));
  const info: Statement = {
    ...purpose,
    time: new Date().toISOString(),
    digest,
    origin: location.origin,
    key: device.key,
    nonce: b64(random()),
    parent: prior.length ? await proofId(prior.at(-1)!.record) : "",
  };
  const assertion = (await navigator.credentials.get({
    signal,
    publicKey: {
      rpId: location.hostname,
      challenge: await proofChallenge(info),
      userVerification: "required",
      timeout: 90000,
      allowCredentials: [{ type: "public-key", id: bytes(device.id) }],
    },
  })) as PublicKeyCredential | null;
  check(assertion && assertion.id === device.id);
  const reply = assertion.response as AuthenticatorAssertionResponse;
  const record = {
    ...info,
    client: b64(new Uint8Array(reply.clientDataJSON)),
    auth: b64(new Uint8Array(reply.authenticatorData)),
    signature: b64(new Uint8Array(reply.signature)),
  };
  const result = await verifyProofs([...prior.map((row) => row.record), record]);
  check(result.at(-1)?.valid);
  return [...prior, result.at(-1)!];
}
