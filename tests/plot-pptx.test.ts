import test from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { plotPptx, PPTX_MAX_BYTES, PPTX_MAX_SLIDES } from "../src/plot-pptx.ts";

const fixtures = [
  [
    8,
    8,
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYPjPgA0wYRUdtBIAy0MBD1YkjLoAAAAASUVORK5CYII=",
  ],
  [
    40,
    10,
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAKCAIAAABJ+IsHAAAAHElEQVR4nGNkYPjPMBCAaUBsHbV41OJRi4eFxQDmgwETcQ1gfwAAAABJRU5ErkJggg==",
  ],
  [
    10,
    16,
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAQCAIAAACgHXkXAAAAFklEQVR4nGNkYPjPgBsw4ZEblR6C0gAMIQEfPeBlvwAAAABJRU5ErkJggg==",
  ],
] as const;
const wrap = (inner: string) =>
  new Blob([`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`], { type: "image/svg+xml" });
const slides = fixtures.map(([width, height, base64], i) => ({
  name: i ? "Duplicate" : '   细胞 🧪 + α&β <10³> "A" \u0001\ud800',
  width,
  height,
  png: new Blob([Buffer.from(base64, "base64")], { type: "image/png" }),
  svg: new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="blue"/></svg>`,
    ],
    { type: "image/svg+xml" },
  ),
}));

test("PPTX preserves both media streams on one shape per slide and exact slide order", async () => {
  const file = await plotPptx(slides);
  assert.equal(
    file.type,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const text = (path: string) => strFromU8(entries[path]);
  const manifest = text("ppt/presentation.xml");
  assert.match(manifest, /cx="12192000" cy="6858000" type="screen16x9"/);
  assert.equal(manifest.match(/<p:sldId /g)?.length, slides.length);
  assert.match(text("ppt/slides/slide1.xml"), /细胞 🧪 \+ α&amp;β &lt;10³&gt; &quot;A&quot;/);
  for (const [i, slide] of slides.entries()) {
    const n = i + 1;
    const xml = text(`ppt/slides/slide${n}.xml`);
    assert.equal(xml.match(/<p:pic>/g)?.length, 1);
    assert.doesNotMatch(xml, /<p:sp>|<p:txBody>|�/);
    assert.match(xml, /<a:blip r:embed="rId2">/);
    assert.match(xml, /<asvg:svgBlip [^>]*r:embed="rId3"/);
    const rels = text(`ppt/slides/_rels/slide${n}.xml.rels`);
    assert.ok(
      rels.includes(
        `Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/plot${n}.png"`,
      ),
    );
    assert.ok(
      rels.includes(
        `Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/plot${n}.svg"`,
      ),
    );
    for (const ext of ["png", "svg"] as const)
      assert.deepEqual(
        entries[`ppt/media/plot${n}.${ext}`],
        new Uint8Array(await slide[ext].arrayBuffer()),
      );
    const [, x, y, w, h] = /<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/
      .exec(xml)!
      .map(Number);
    assert.ok(Math.abs(2 * x + w - 12192000) <= 1 && Math.abs(2 * y + h - 6858000) <= 1);
    assert.ok(Math.min(x, y) === 228600);
    assert.ok(Math.abs(w / h - slide.width / slide.height) < 1e-6);
  }
  for (const key of Object.keys(entries).filter((k) => k.endsWith(".rels")))
    assert.doesNotMatch(text(key), /TargetMode="External"|Target="(?:https?:|file:|\/\/)/i);
});

test("spectrum color paths, labels and local clipping survive in single-slide SVG", async () => {
  const svg = wrap(
    `<defs><clipPath id="clip1"><path d="M0 0h8v8h-8Z"/></clipPath></defs><g clip-path="url(#clip1)"><path d="M2 2h4v3h-4Z" fill="#1452aa"/><text>10⁴</text></g>`,
  );
  const data = await plotPptx([{ ...slides[0], svg, name: "" }]);
  const entries = unzipSync(new Uint8Array(await data.arrayBuffer()));
  assert.equal(strFromU8(entries["ppt/media/plot1.svg"]), await svg.text());
  assert.match(strFromU8(entries["ppt/slides/slide1.xml"]), /name="Plot 1"/);
  assert.ok(!entries["ppt/slides/slide2.xml"]);
});

test("reject empty, oversized, mismatched or unsafe presentations before download", async () => {
  const one = slides[0];
  await assert.rejects(plotPptx([]), RangeError);
  await assert.rejects(plotPptx(Array(PPTX_MAX_SLIDES + 1).fill(one)), RangeError);
  const oversized = {
    size: PPTX_MAX_BYTES,
    arrayBuffer: () => assert.fail("must not read oversized blob"),
  } as unknown as Blob;
  await assert.rejects(plotPptx([{ ...one, svg: oversized }]), RangeError);
  for (const width of [0, -1, Infinity, NaN, 1000])
    await assert.rejects(plotPptx([{ ...one, width }]));
  await assert.rejects(plotPptx([{ ...one, png: one.svg }]), /PNG/);
  for (const svg of [
    one.png,
    wrap('<image href="https://example.invalid"/>'),
    wrap(`<image href="data:image/png;base64,${fixtures[0][2]}"/>`),
    wrap(`<use xlink:href="data:image/png;base64,${fixtures[0][2]}"/>`),
    wrap("<script/>"),
    wrap('<g fill="url(http://example.invalid)"/>'),
  ])
    await assert.rejects(plotPptx([one, { ...one, svg }]));
});

test("PPTX pictures keep the full escaped axis description of their own vector only", async () => {
  const rows = slides.map((s, i) => ({
    ...s, svg: Object.assign(s.svg.slice(0, s.svg.size, s.svg.type), {
      axisDescription: i === 2 ? "" : 'X "FL' + i + '-A" & <标记> 🧪 ' + '长'.repeat(310) + ' (10⁴) · Y SSC-A',
    }),
  }));
  const file = await plotPptx(rows);
  const parts = unzipSync(new Uint8Array(await file.arrayBuffer()));
  for (let i = 0; i < 3; i++) {
    const xml = strFromU8(parts["ppt/slides/slide" + (i + 1) + ".xml"]);
    if (i === 2) assert.doesNotMatch(xml,/descr=/);
    else assert.ok(xml.includes('descr="X &quot;FL' + i + '-A&quot; &amp; &lt;标记&gt; 🧪 ' +
      "长".repeat(310) + ' (10⁴) · Y SSC-A"'));
  }
});
