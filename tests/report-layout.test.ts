import test from "node:test";
import assert from "node:assert/strict";
import {
  alignItems,
  bandPicture,
  bandRows,
  constrainBand,
  setBandRows,
  automaticLayout,
  constrain,
  parseReportTemplate,
  reportItem,
  rotateLayout,
  sheetSize,
} from "../src/report-layout.ts";
import { fileReport } from "../src/report-transfer.ts";

test("repeated header frames rotate within margins and retain live fields across scope and sample imports",()=>{
  const layout=automaticLayout([],0,1);
  const extra=reportItem("text",{text:"{page}/{pages}",x:520,y:2,w:170,h:25,bandAlign:"right"});
  const original=setBandRows(layout,"header",[...bandRows(layout,"header"),extra]);
  const rotated=rotateLayout(original);
  assert.equal(rotated.pages.length,layout.pages.length);
  for (const doc of [original,rotated,rotateLayout(rotated)]) {
    for (const mode of ["sample","scope"] as const) {
      const read=parseReportTemplate(JSON.stringify(doc),mode);
      const rows=bandRows(read,"header");
      assert.equal(rows[0].text,layout.header);
      assert.equal(rows[1].text,"{page}/{pages}");
      assert.equal(rows[1].bandAlign,"right");
      assert.deepEqual(rows.map(r=>constrainBand(r,read.landscape)),rows);
      assert.notEqual(rows[1].id,extra.id);
      assert.deepEqual(read.pages,[[]]);
    }
  }
  assert.equal(fileReport(JSON.stringify(original),false).staticContent,false);
  extra.text="Private study";
  assert.equal(fileReport(JSON.stringify(original),false).staticContent,true);
});

test("headers cannot carry remote pictures, oversized dimensions, invalid styles or body data",()=>{
  const doc=automaticLayout([],0,1);
  const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.ok(bandPicture(png));
  const bad=Buffer.from(png.split(",")[1],"base64");
  bad.writeUInt32BE(9000,16);
  const huge="data:image/png;base64,"+bad.toString("base64");
  assert.equal(bandPicture(huge),false);
  const picture=reportItem("picture",{x:0,y:0,w:26,h:28,text:png});
  const template=setBandRows(doc,"footer",[...bandRows(doc,"footer"),picture]);
  const read=(value:unknown)=>parseReportTemplate(JSON.stringify(value));
  assert.equal(read(template).bands?.footer?.[1].text,png);
  assert.equal(fileReport(JSON.stringify(template),false).staticContent,true);
  for (const change of [{kind:"plot"},{text:"https://invalid/asset.png"},{text:huge},{ownerId:"foreign"},
    {text:"data:image/svg+xml;base64,QQ=="},{text:"data:image/jpeg;base64,QQ=="},{x:-1},{h:29},{bandAlign:"bad"}]) {
    assert.throws(()=>read(setBandRows(doc,"header",[...bandRows(doc,"header"),{...picture,...change} as typeof picture])));
  }
  for (const bands of [null,[],{extra:[]},{footer:[picture]},{header:[]},{header:null}]) {
    assert.throws(()=>read({...doc,bands}));
  }
});

test("automatic sheets retain each plot reference and every gate row across orientations", () => {
  const refs = Array.from({ length: 17 }, (_, i) => "plot " + i);
  for (const columns of [1, 2, 3, 4])
    for (const horizontal of [true, false]) {
      const doc = automaticLayout(refs, 130, columns, horizontal);
      const rows = doc.pages.flat();
      assert.deepEqual(
        rows.filter((r) => r.kind === "plot").map((r) => r.text),
        refs,
      );
      assert.deepEqual(
        rows
          .filter((r) => r.kind === "gates")
          .flatMap((r) => Array.from({ length: r.limit }, (_, i) => r.start + i)),
        Array.from({ length: 130 }, (_, i) => i),
      );
      for (const page of doc.pages)
        for (const [i, item] of page.entries()) {
          assert.deepEqual(constrain(item, horizontal), item);
          for (const other of page.slice(i + 1))
            assert.ok(item.x + item.w <= other.x || item.y + item.h <= other.y);
        }
    }
});

test("orientation changes, alignment and out-of-bounds moves remain inside the page", () => {
  const doc = automaticLayout(["A", "B"], 4, 2);
  const rotated = rotateLayout(doc);
  assert.ok(rotated.landscape);
  assert.ok(!doc.landscape);
  const [a, b] = rotated.pages[0];
  const aligned = alignItems(rotated.pages[0], [b.id, a.id], "left", true);
  assert.equal(aligned[0].x, b.x);
  assert.notEqual(a.x, b.x);
  const full = constrain({ ...a, y: -1, x: 1e4, w: 1e6, h: 1e4 }, true);
  assert.equal(full.x, 12);
  assert.equal(full.y, 46);
  assert.equal(full.w, sheetSize(true).w - 24);
  assert.equal(full.h, sheetSize(true).h - 92);
});

test("template import regenerates IDs and excludes unrecognized inline data", () => {
  const doc = automaticLayout(["scatter-A"], 3, 2);
  const original = doc.pages[0][0];
  const raw = JSON.stringify({
    ...doc,
    samples: [{ name: "private" }],
    pages: [[{ ...original, events: [1, 2, 3] }]],
  });
  const parsed = parseReportTemplate(raw);
  const restored = parsed.pages[0][0];
  assert.notEqual(restored.id, original.id);
  assert.deepEqual({ ...restored, id: original.id }, original);
  assert.ok(!("samples" in parsed) && !("events" in restored));
});

test("template import rejects external images, coordinates outside the sheet and malformed objects", () => {
  const doc = automaticLayout([], 0, 2);
  for (const item of [
    null,
    reportItem("text", { x: -50 }),
    reportItem("text", { size: 1 }),
    reportItem("picture", { text: "https://example.com/image.png" }),
    reportItem("picture", { text: "data:image/svg+xml;base64,AAAA" }),
  ]) {
    assert.throws(() => parseReportTemplate(JSON.stringify({ ...doc, pages: [[item]] })));
  }
  assert.throws(() => parseReportTemplate(JSON.stringify({ ...doc, pages: [] })));
  assert.throws(() => parseReportTemplate(JSON.stringify({ ...doc, format: "other" })));
});

test("Text style survives export, rotation and band editing without allowing arbitrary CSS", () => {
  const doc = automaticLayout([],0,1);
  const style = { font:"Georgia", italic:true, underline:true, strike:true } as const;
  const text = reportItem("text",{...style, text:"{sample}", textAlign:"center"});
  doc.pages[0].push(text);
  const head = {...bandRows(doc, "header")[0], ...style, bandAlign:"right" as const};
  const withHeader = setBandRows(doc,"header",[head]);
  for (const page of [withHeader, rotateLayout(withHeader)]) {
    const result = parseReportTemplate(JSON.stringify(page));
    assert.equal(result.pages[0][0].textAlign, "center");
    assert.equal(result.bands?.header?.[0].bandAlign, "right");
    for (const item of [result.pages[0][0],result.bands!.header![0]]) {
      assert.equal(item.font,"Georgia");
      assert.ok(item.italic && item.underline && item.strike);
    }
  }
  for (const patch of [{font:"url(https://example.invalid)"}, {underline:1}, {italic:"yes"}, {strike:"yes"}, {textAlign:"inherit"}, {kind:"box"}]) {
    assert.throws(()=>parseReportTemplate(JSON.stringify({...doc,pages:[[{...text,...patch}]]})));
  }
  assert.throws(()=>parseReportTemplate(JSON.stringify({...doc,bands:{header:[{...head,text:"",textAlign:"left"}]}})));
});
