// Synthetic inputs and an independent reader for the linear list-mode float
// subset emitted by the dialog. No app codec or files from a data library.
import assert from "node:assert/strict";

export function syntheticFcs(overrides = {}, width = false, version = "FCS3.1") {
  const names = ["FSC-A", "SSC-A", "FL1-A", "FL2-A", ...(width ? ["FSC-W"] : [])];
  const events = [[3, -1, 24, 9], [4, 0, 16, 1], [5, 32.125, 8, 7], [6, 128, -4, 2]];
  if (width) events.forEach(row => row.push(0));
  const start = 1024;
  const total = start + 4 * events.length * names.length;
  const tags = {
    $BEGINANALYSIS: 0, $ENDANALYSIS: 0, $BEGINSTEXT: 0, $ENDSTEXT: 0,
    $BEGINDATA: start, $ENDDATA: total - 1, $NEXTDATA: 0, $MODE: "L",
    $TOT: events.length, $PAR: names.length, $DATATYPE: "F", $BYTEORD: "1,2,3,4",
    $DATE: "01-JAN-2022", $CYT: "Synthetic", Batch: "Trial|A",
    $P3S: "FITC CD3", $P4S: "PE CD4",
  };
  names.forEach((name, i) => {
    const p = "$P" + (i + 1);
    Object.assign(tags, {[p+"N"]:name, [p+"B"]:32, [p+"E"]:"0,0", [p+"R"]:262144});
  });
  Object.assign(tags, overrides);
  const text = Buffer.from("!" + Object.entries(tags).flat().join("!") + "!");
  assert.ok(text.length + 58 <= start);
  const bytes = Buffer.alloc(total, 32);
  bytes.write(version + "    " +
    [58, 57 + text.length, start, total - 1, 0, 0].map(n => String(n).padStart(8)).join(""));
  text.copy(bytes, 58);
  events.flat().forEach((value, i) => bytes.writeFloatLE(value, start + 4 * i));
  return {bytes, tags, names, events};
}

export function readExchange(payload, version) {
  const bytes = Buffer.from(payload);
  assert.equal(bytes.toString("ascii", 0, 10), version + "    ");
  const [ts, te, ds, de, as, ae] = Array.from({length:6}, (_, i) => {
    const value = bytes.toString("ascii", 10 + i * 8, 18 + i * 8);
    assert.match(value, /^ *\d+$/);
    return Number(value);
  });
  assert.ok(ts >= 58 && te >= ts && te < ds);
  assert.equal(de, bytes.length - 1);
  assert.deepEqual([as, ae], [0, 0]);
  const segment = new TextDecoder("utf8", {fatal:true}).decode(bytes.subarray(ts, te + 1));
  const delim = segment[0];
  assert.equal(segment.at(-1), delim);
  assert.ok(!segment.includes("\0"));
  const pairs = segment.slice(1,-1).replaceAll(delim + delim, "\0").split(delim);
  assert.equal(pairs.length % 2, 0);
  const tags = Object.create(null);
  for (let i = 0; i < pairs.length; i += 2) {
    const key = pairs[i].replaceAll("\0", delim).toUpperCase();
    const value = pairs[i+1].replaceAll("\0", delim);
    assert.ok(key && value && !(key in tags));
    tags[key] = value;
  }
  assert.equal(+tags.$BEGINDATA, ds);
  assert.equal(+tags.$ENDDATA, de);
  for (const key of ["$BEGINSTEXT", "$ENDSTEXT", "$BEGINANALYSIS", "$ENDANALYSIS", "$NEXTDATA"])
    assert.equal(tags[key], "0");
  assert.equal(tags.$DATATYPE, "F");
  assert.equal(tags.$BYTEORD, "1,2,3,4");
  assert.equal(tags.$MODE, "L");
  const np = +tags.$PAR;
  assert.equal(de - ds + 1, 4 * np * +tags.$TOT);
  const names = Array.from({length:np}, (_, i) => {
    const p = "$P" + (i + 1);
    assert.equal(tags[p+"B"], "32");
    assert.equal(tags[p+"E"], "0,0");
    assert.ok(Number.isFinite(+tags[p+"R"]) && +tags[p+"R"] > 0 && tags[p+"N"]);
    return tags[p+"N"];
  });
  const events = Array.from({length:+tags.$TOT}, (_, i) =>
    names.map((_, j) => bytes.readFloatLE(ds + (i*np+j)*4)));
  return {tags, names, events};
}

const maxF32 = (2 - 2 ** -23) * 2 ** 127;
export const precisionValues = {
  D: [0,-0,1,-1,32.125,0.1,-0.1,1.234567890123,65535.5,2**24-1,2**24,2**24+1,2**24+2,2**24+3,
      1000000000.125,2**-126,2**-149,2**-150,-(2**-150),1e-300,-1e-300,1e35,-1e35,maxF32,-maxF32],
  I: [0,1,255,65535,262143,2**24-1,2**24,2**24+1,2**24+2,2**24+3,2**31-1,2**31,2**32-256,2**32-1],
  F: [0,-0,1,-1,32.125,Math.fround(0.1),Math.fround(-0.1),65535.5,2**24-1,2**24,2**24+2,
      2**-126,2**-149,-(2**-149),maxF32,-maxF32],
};

// Encode source events directly in the requested FCS storage type. The test
// reads the bytes back first so "source" always means what was on the wire.
export function precisionFcs(type, version = "FCS3.1", values = precisionValues[type], range, spillover = false) {
  const width = type === "D" ? 8 : 4;
  const base = syntheticFcs({},false,version);
  const tags = {...base.tags, $DATATYPE:type, $TOT:values.length, $P3G:2.25, $P3V:321, $P4V:120};
  if (spillover) {
    tags.$P2N = base.names[1] = "FL3-A";
    tags.$P3N = base.names[2] = "SSC-A";
    tags.$SPILLOVER = "2,FL3-A,FL2-A,1,0.25,0,1";
  }
  tags.$ENDDATA = tags.$BEGINDATA + width*4*values.length - 1;
  for (let i = 1; i <= 4; i++) {
    tags["$P"+i+"B"] = width*8;
    tags["$P"+i+"R"] = i === 3 ? (range ?? (type === "I" ? 2**32 : "4" + "0".repeat(38))) : 262144;
  }
  const text = Buffer.from("!" + Object.entries(tags).flat().join("!") + "!");
  assert.ok(text.length + 58 <= tags.$BEGINDATA);
  const bytes = Buffer.alloc(tags.$ENDDATA + 1, 32);
  bytes.write(version+"    "+[58,57+text.length,tags.$BEGINDATA,tags.$ENDDATA,0,0].map(n => String(n).padStart(8)).join(""));
  text.copy(bytes,58);
  const codec = {D:"DoubleLE",F:"FloatLE",I:"UInt32LE"}[type];
  const events = values.map((v,i) => [i+1, 2*i+1, v, 8].map((value,j) => {
    const offset = tags.$BEGINDATA+(4*i+j)*width;
    bytes["write"+codec](value,offset);
    const stored = bytes["read"+codec](offset);
    assert.equal(stored,value);
    return stored;
  }));
  return {bytes, tags, names:base.names, events};
}
