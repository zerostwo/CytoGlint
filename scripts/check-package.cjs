// Run with a preinstalled Playwright. The sole origin is intercepted here.
const {chromium} = require("playwright");
const fs = require("node:fs"), assert = require("node:assert/strict");
const path = require("node:path"), crypto = require("node:crypto");
const dist = path.resolve(process.argv[2] || "dist"), out = path.resolve(process.argv[3] || "output/playwright/package");
const origin = "http://127.0.0.1:42571", faults=[], writes=[];
const digest = data=>crypto.createHash("sha256").update(data).digest("hex");
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const {syntheticFcs, precisionFcs} = await import("./synthetic-exchange.mjs");
  const {inspectPack, restorePack, buildPack} = await import("../src/project-pack.ts");
  const browser = await chromium.launch();
  const p = await browser.newPage({locale:"zh-CN",viewport:{width:1260,height:840},serviceWorkers:"block"});
  p.setDefaultTimeout(8000);
  p.on("pageerror",e=>faults.push(e.message));
  p.on("dialog",async d=>{faults.push("Unexpected native "+d.type());await d.dismiss()});
  await p.addInitScript(theme=>{
    localStorage.setItem("ff:synthetic:flowforge.locale","zh-CN");
    localStorage.setItem("ff:synthetic:flowforge.web.studio.theme.v1",theme);
  },process.env.THEME||"Dark");
  await p.context().route("**/*", route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin || route.request().method()!=="GET"){
      writes.push([route.request().method(),u.pathname]);return route.abort();
    }
    if(u.pathname==="/")return route.fulfill({contentType:"text/html",body:
      fs.readFileSync(dist+"/index.html","utf8").replace("<head>",'<head><meta name="flow-service" content="1"><meta name="flow-space" content="synthetic">')});
    if(u.pathname.startsWith("/api/"))return route.fulfill({json:{files:[],saved:[],space:{used:0,quota:1e8,folders:[],providers:{}}}});
    return route.fulfill({path:dist+u.pathname});
  });
  const ui=p.locator(".ff-package");
  const button=(txt)=>ui.getByRole("button",{name:txt,exact:true});
  const menu=async txt=>{
    await p.locator(".ff-file-menu").click();
    await p.getByRole("menuitem",{name:txt,exact:true}).click();
  };
  async function receive(action) {
    const [d]=await Promise.all([p.waitForEvent("download"),action()]);
    return fs.readFileSync(await d.path());
  }
  const json=()=>receive(()=>menu("下载 JSON"));
  async function save(history=false,embed=false) {
    await menu("保存项目包…");
    if(history)await ui.locator("[data-pack-history]").check();
    if(embed)await ui.locator("[data-pack-sources]").check();
    await ui.screenshot({path:path.join(out,history?"v2.png":"v1.png")});
    const b=await receive(()=>button("校验并下载").click());
    await ui.waitFor({state:"hidden"});
    return b;
  }
  const local=(name,buffer)=>({name,buffer,mimeType:"application/octet-stream"});
  const open=async files=>{
    await p.keyboard.press("Control+o");
    await p.locator('dialog input[type=file][accept*=".ffpack"]').setInputFiles(files);
  };
  async function add(name,b) {
    await open([local(name,b)]);
    await p.locator("dialog button[aria-keyshortcuts]").filter({hasText:"导入"}).click();
    await p.locator("dialog[open]").waitFor({state:"hidden"});
  }
  async function verify(b) {
    const picker=ui.locator("input[type=file]");
    await picker.focus();
    const choose=async (key, file)=>{
      const [chooser]=await Promise.all([p.waitForEvent("filechooser"),picker.press(key)]);
      assert.equal(chooser.isMultiple(),false);
      await chooser.setFiles(file);
    };
    await choose("Enter",local("other.fcs",Buffer.from("different")));
    await ui.getByText("SHA-256 不匹配",{exact:true}).waitFor();
    await choose("Space",local("renamed.fcs",b));
    const match=ui.locator("output").filter({hasText:"SHA-256 匹配"});
    await match.waitFor();
    const indexes=await ui.locator("li").evaluateAll((list,sha)=>list.filter(li=>li.querySelector("code").textContent===sha).map(li=>"#"+li.dataset.reference),digest(b));
    assert.ok(indexes.length>0);
    assert.equal(await match.textContent(),"SHA-256 匹配 · "+indexes.join(", "));
  }
  let checkCancel = true;
  async function confirmReplace() {
    const trigger=button("校验并打开");
    await trigger.click();
    const prompt=p.locator("dialog.ff-confirmation[open]");
    await prompt.getByText("替换工作区？",{exact:true}).waitFor();
    if(checkCancel){
      await p.keyboard.press("Escape");
      await prompt.waitFor({state:"hidden"});
      assert.ok(await ui.isVisible());
      assert.ok(await trigger.evaluate(el=>el===document.activeElement));
      await trigger.click();
      checkCancel=false;
    }
    await prompt.locator("[data-ff-accept]").click();
  }
  async function load() {
    await confirmReplace();
    await ui.waitFor({state:"hidden"});
    await p.locator(".studio-table").waitFor();
  }
  try {
    await p.goto(origin+"/?blank=1");await p.locator(".studio-parameters").waitFor();
    await p.waitForTimeout(500);
    const a=syntheticFcs({$P3G:2.25}).bytes,b=syntheticFcs({$P4V:222},true).bytes;
    await add("SyntheticA.fcs",a);
    const j1=await json(),v1=await save();
    await add("SyntheticB.fcs",b);
    const j2=await json(),v2=await save(true);
    assert.deepEqual(v2.subarray(0,v1.length),v1);
    const blob=new Blob([v2]),latest=await inspectPack(blob),previous=await inspectPack(blob,v1.length);
    assert.equal(await restorePack(blob,latest),j2.toString());
    assert.equal(await restorePack(blob,previous),j1.toString());
    assert.deepEqual(latest.index.originals.map(r=>r.sha256),[digest(a),digest(b)]);
    await open(local("history.ffpack",v2));await verify(a);
    await button("上一版").click();await ui.locator("b").filter({hasText:"v1"}).waitFor();
    await ui.screenshot({path:path.join(out,"previous.png")});
    await load();
    assert.deepEqual(JSON.parse(await json()),JSON.parse(j1));
    console.log("Retained prefix and two exports match the package exactly. Previous version restored, fingerprints checked.");
    const damaged=Buffer.from(v2);
    damaged[latest.index.blocks.find(x=>x.offset>=v1.length).offset+1]^=64;
    // Exercise both the checksum and the inflater paths. Use a real file
    // picker for each generated package, then read the file back on disk.
    const invalid=Buffer.from(v2), footer=invalid.length-44;
    const start=footer-invalid.readUInt32LE(footer);
    const index=JSON.parse(invalid.subarray(start,footer));
    const block=index.blocks.find(b=>b.codec==="deflate"&&b.offset>=v1.length);
    invalid[block.offset]=7;
    block.stored=digest(invalid.subarray(block.offset,block.offset+block.size));
    const raw=Buffer.from(JSON.stringify(index));assert.equal(raw.length,footer-start);
    raw.copy(invalid,start);Buffer.from(digest(raw),"hex").copy(invalid,footer+4);
    const badView=JSON.parse(j2);badView.flowforge_presentation.samples[0][0]="wrong-owner";
    const pkg=async text=>Buffer.from(await (await buildPack(text,latest.index.originals)).file.arrayBuffer());
    const cases=[
      ["bad-block",damaged,/block checksum/],
      ["invalid-deflate",invalid,/decompression failed.*invalid/i],
      ["unknown-schema",await pkg('{"format":"flowforge-project","version":999,"session":{}}'),/不支持/],
      ["bad-identity",await pkg(JSON.stringify(badView)),/Incompatible/]
    ];
    for(const [kind,input,expected] of cases){
      const location=path.join(out,kind+".ffpack");
      fs.writeFileSync(location,input);
      await open(location);await confirmReplace();
      const failure=ui.getByRole("alert");await failure.waitFor();
      const detail=await failure.innerText();
      assert.match(detail,/当前工作区和原文件均未被替换/);
      assert.match(detail,/保留原文件/);
      if(kind==="bad-block"||kind==="invalid-deflate")assert.match(detail,/校验失败.*上一版.*备份/);
      await ui.screenshot({path:path.join(out,kind+".png")});
      await ui.getByText("诊断详情",{exact:true}).click();
      const diagnostic=await ui.locator(".ff-package-diagnostic code").innerText();
      assert.match(diagnostic,expected);
      console.log(kind,detail,diagnostic);
      await ui.screenshot({path:path.join(out,kind+"-diagnostic.png")});
      await button("取消").click();
      assert.deepEqual(fs.readFileSync(location),input);
      assert.deepEqual(JSON.parse(await json()),JSON.parse(j1));
    }
    await open(local("corrupt-latest.ffpack",damaged));await confirmReplace();
    await ui.getByRole("alert").waitFor();
    await button("上一版").click();await ui.locator("b").filter({hasText:"v1"}).waitFor();
    assert.equal(await ui.getByRole("alert").count(),0);
    await load();assert.deepEqual(JSON.parse(await json()),JSON.parse(j1));
    await open(local("partial.ffpack",v2.subarray(0,v2.length-5)));
    await button("查找之前的完整索引").click();await ui.locator("b").filter({hasText:"v1"}).waitFor();
    await load();assert.deepEqual(JSON.parse(await json()),JSON.parse(j1));
    await open(local("both.ffpack",v2));await load();assert.deepEqual(JSON.parse(await json()),JSON.parse(j2));
    // Deleting a synthetic sample must not drop the remaining receipt,
    // silently reinclude removed data, or lose the explicit history option.
    await p.locator("[data-tree-sample]").last().press("Delete");
    await p.locator("[data-confirm-removal]").click();
    await p.locator("[data-confirm-removal]").waitFor({state:"hidden"});
    await menu("保存项目包…");
    assert.equal(await ui.locator("[data-pack-history]").isChecked(),false);
    await button("取消").click();
    const onlyA=new Blob([await save(false)]);
    const onlyAIndex=await inspectPack(onlyA);
    assert.equal(onlyAIndex.index.sequence,1);
    assert.deepEqual(onlyAIndex.index.originals.map(r=>r.sha256),[digest(a)]);
    assert.equal(JSON.parse(await restorePack(onlyA,onlyAIndex)).session.samples.length,1);
    await p.locator('button[title*="删除样本"][title*="撤销"]').first().click();
    await p.locator("[data-tree-sample]").nth(1).waitFor();
    const flat=await save(false);
    const reopened=await inspectPack(new Blob([flat]));
    assert.equal(reopened.index.sequence,1);
    assert.deepEqual(reopened.index.originals.map(r=>r.sha256),[digest(a),digest(b)]);
    console.log("History opt-in, removal and undo preserve exactly the current source references.");
    await open(local("legacy.json",j1));
    await p.locator("dialog.ff-confirmation[open] [data-ff-accept]").click();
    await p.locator(".studio-table").getByText("G 2.25").waitFor();
    const migrated=new Blob([await save()]);
    const m=await inspectPack(migrated);
    assert.ok(m.index.originals.some(r=>r.kind==="FCS"&&r.sha256===digest(a)));
    assert.ok(m.index.originals.some(r=>r.kind==="JSON"&&r.sha256===digest(j1)));
    assert.deepEqual(JSON.parse(await restorePack(migrated,m)),JSON.parse(j1));
    console.log("Failed loads preserved active workspace. Truncated tail recovered. Latest, history-free save and JSON migration OK.");
    const d=precisionFcs("D","FCS3.1",[2**24+1,1e-300]).bytes;
    await add("SyntheticD64.fcs",d);
    const d64=new Blob([await save(false,true)]);
    const refs=await inspectPack(d64);
    const record=JSON.parse(await restorePack(d64,refs)).session.samples.at(-1);
    const values=new Float32Array(Uint32Array.from(record.original.column_bits[2]).buffer);
    assert.deepEqual([...values],[2**24,0]);
    assert.ok(refs.index.originals.some(r=>r.sha256===digest(d)&&r.sample===record.id));
    await open(local("D64.ffpack",Buffer.from(await d64.arrayBuffer())));
    await verify(d);
    const ratios=await ui.locator(".button:not(:disabled)").evaluateAll(nodes=>{
      function luminance(color) {
        const rgb=color.match(/[0-9.]+/g).map(Number);
        if (rgb.length===4 && rgb[3]!==1) throw Error("Unexpected transparent button");
        const [r,g,b]=rgb.map(v=>v/255).map(v=>v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      return nodes.map(node=>{
        const css=getComputedStyle(node), bg=luminance(css.backgroundColor), fg=luminance(css.color);
        return [node.textContent,(Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)];
      });
    });
    console.log("Enabled button contrast",ratios);
    assert.ok(ratios.length>=4 && ratios.every(row=>row[1]>=4.5));
    const archived=await receive(()=>ui.locator('[data-source="'+digest(d)+'"]').click());
    assert.deepEqual(archived,d);
    await ui.screenshot({path:path.join(out,"original.png")});
    await load();
    const retained=await save(true,true);
    const current=await inspectPack(new Blob([retained]));
    assert.deepEqual(current.index.attachments,refs.index.attachments);
    const defect=Buffer.from(retained);
    defect[current.index.attachments[0].offset+80]^=1;
    const old=await json(),badFile=path.join(out,"source-damaged.ffpack");
    fs.writeFileSync(badFile,defect);
    let downloads=0;
    const count=()=>downloads++;
    p.on("download",count);
    await open(badFile);await ui.locator("[data-source]").first().click();
    await ui.getByRole("alert").waitFor();
    await ui.screenshot({path:path.join(out,"blocked-retrieval.png")});
    await confirmReplace();
    await ui.getByRole("alert").waitFor();await ui.getByText("诊断详情",{exact:true}).click();
    assert.match(await ui.locator(".ff-package-diagnostic code").innerText(),/Original FCS checksum mismatch/);
    await button("取消").click();
    p.off("download",count);
    assert.equal(downloads,0);
    assert.deepEqual(fs.readFileSync(badFile),defect);
    assert.deepEqual(JSON.parse(await json()),JSON.parse(old));
    assert.equal(JSON.parse(old).session.samples.at(-1).original.metadata.$DATATYPE,"D");
    console.log("Exact FCS download and reuse checked. Damaged original blocked.");
    console.log("D64 high precision source fingerprint is preserved although engine values have rounded.");
    const i32=precisionFcs("I","FCS3.0",[2**32-1,2**24+1]).bytes;
    const more=[i32,b,d,...[3,4,5,6,7].map(gain=>syntheticFcs({$P3G:gain}).bytes)];
    for (const [i,bytes] of more.entries()) await add("Input"+i+".fcs",bytes);
    const samples=new Map([d,...more].map(bytes=>[digest(bytes),bytes]));
    const many=await save(false,true), rev=await inspectPack(new Blob([many]));
    const refsAll=rev.index.originals;
    assert.equal(refsAll.length,3+more.length);
    assert.equal(rev.index.attachments.length,samples.size);
    await open(local("many.ffpack",many));
    await ui.locator("li code").first().waitFor();
    for(const [width,height] of [[1260,840],[375,560],[320,480]]) {
      await p.setViewportSize({width,height});
      const list=ui.locator("ul");
      await list.focus();
      await list.press("Home");await p.waitForTimeout(300);
      assert.equal(await list.evaluate(n=>n.scrollTop),0);
      await list.press("End");await p.waitForTimeout(350);
      assert.ok(await list.evaluate(n=>n.scrollTop>0 && n.scrollHeight-n.scrollTop<=n.clientHeight+1));
      const metrics=[];
      for (const [i,ref] of refsAll.entries()) {
        const row=ui.locator("li").nth(i), code=row.locator("code");
        await code.focus();
        const bounds=await code.evaluate(node=>{
          node.scrollIntoView({block:"center",behavior:"instant"});
          const r=new Range();r.selectNodeContents(node);
          const clips=["ul","section","dialog"].map(s=>node.closest(s).getBoundingClientRect());
          const rects=[...r.getClientRects()];
          return {chars:node.textContent.length,lines:rects.length,full:rects.every(b=>b.top>=0 && b.left>=0 &&
            b.right<=innerWidth && b.bottom<=innerHeight &&
            clips.every(c=>b.left>=c.left-1&&b.right<=c.right+1&&b.top>=c.top-1&&b.bottom<=c.bottom+1))};
        });
        assert.ok(bounds.full && bounds.chars===64 && bounds.lines>0,JSON.stringify({i,width,bounds}));
        assert.equal(await code.textContent(),ref.sha256);
        const source=row.locator("[data-source]");
        if(samples.has(ref.sha256)){
          assert.match(await row.innerText(),/已封存 · 原件 [0-9]+/);
          assert.equal(await source.getAttribute("data-source"),ref.sha256);
          if(width===375)assert.deepEqual(await receive(()=>source.click()),samples.get(ref.sha256));
        } else {
          assert.match(await row.innerText(),/仅指纹/);assert.equal(await source.count(),0);
        }
        metrics.push({i,sha:ref.sha256,...bounds});
      }
      await verify(d);
      await ui.locator("li code").last().focus();
      await ui.locator("li").last().evaluate(n=>n.scrollIntoView({block:"center"}));
      await p.screenshot({path:path.join(out,"sources-"+width+".png")});
      fs.writeFileSync(path.join(out,"sources-"+width+".json"),JSON.stringify(metrics,null,2));
      console.log(width,height,"full SHA-256",metrics.length,"rows, keyboard chooser Enter/Space OK");
    }
    console.log("All",samples.size,"unique originals, duplicate source references and mixed fingerprint-only rows verified.");
    assert.deepEqual(faults,[]);assert.deepEqual(writes,[]);
  } catch(e) {
    console.error(e, faults,writes,(await p.locator("body").innerText()).slice(-850));
    await p.screenshot({path:path.join(out,"failure.png")});process.exitCode=1;
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
