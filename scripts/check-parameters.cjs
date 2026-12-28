// Use an existing Node/Playwright installation. All browser requests are intercepted.
const {chromium} = require("playwright");
const fs = require("node:fs"), assert = require("node:assert/strict");
const {resolve} = require("node:path");
const dist = resolve(process.argv[2] || "dist"), out = resolve(process.argv[3] || "output/playwright/parameters");
const baseline = process.argv.includes("--baseline"), zh = process.argv.includes("--zh");
const locale = zh ? "zh-CN" : "en-US";
const origin = "http://127.0.0.1:42291";
const errors = [];
fs.mkdirSync(out, {recursive:true});
(async () => {
  const {syntheticFcs, readExchange, precisionFcs} = await import("./synthetic-exchange.mjs");
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage({locale,viewport:{width:zh?1280:1440,height:900},serviceWorkers:"block"});
    p.setDefaultTimeout(6500);
    await p.addInitScript(locale => {
      localStorage.setItem("ff:synthetic:flowforge.locale",locale);
      localStorage.setItem("ff:synthetic:flowforge.web.studio.theme.v1",locale==="zh-CN" ? "Light" : "Dark");
    }, locale);
    p.on("pageerror", e => errors.push(e.message));
    await p.context().route("**/*", route => {
      const u = new URL(route.request().url());
      if (u.origin !== origin || route.request().method() !== "GET") return route.abort();
      if (u.pathname === "/") return route.fulfill({contentType:"text/html", body:
        fs.readFileSync(dist + "/index.html","utf8").replace("<head>",'<head><meta name="flow-service" content="1"><meta name="flow-space" content="synthetic">')});
      if (u.pathname.startsWith("/api/")) return route.fulfill({json:{files:[],saved:[],space:{used:0,quota:1e8,folders:[],providers:{}}}});
      return route.fulfill({path:dist + u.pathname});
    });
    const l = s => p.locator(s);
    const select = s => p.getByText(s,{exact:true});
    const table = l(".studio-table");
    const cells = () => l(".studio-parameter").evaluateAll(els => els.map(el =>
      [...el.children].map(c => c.innerText || c.querySelector("svg")?.getAttribute("aria-label") || "")));
    const about = () => l(".studio-parameter:not(.studio-columns) > span:nth-child(3)")
      .evaluateAll(els => els.map(el => el.title));
    const screenshot = name => table.screenshot({path:out+"/"+name+".png"});
    const src = syntheticFcs({$P3G:2.25, $P3V:321, $P4V:120});
    const tandem = "PerCP-eFluor 710";
    const w = syntheticFcs(baseline ? {} : {
      $P3N:"BL7-A", $P3S:tandem, $P4N:"BL1-A", $P4S:"FITC cd4",
    }, true);
    try {
      await p.goto(origin+"/?blank=1");
      await l(".studio-parameters").waitFor();
      await p.waitForTimeout(450);
      const verifyImportHint=async () => {
        if (baseline) return;
        const hint=l("dialog.fcs-import #fi-precision");
        await hint.waitFor({state:"visible"});
        const msg=await hint.innerText();
        assert.match(msg,zh?/32 位浮点数.*大整数.*双精度.*下溢.*Raw.*无法恢复.*保留原文件/:/32-bit floats.*integers.*doubles.*underflow.*Raw cannot recover.*Keep the original/);
        assert.ok(await hint.evaluate(el=>el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<=window.innerHeight));
        assert.equal(await l('dialog.fcs-import button[aria-keyshortcuts*="Control+Enter"]').getAttribute("aria-describedby"),"fi-precision");
      };
      await p.keyboard.press("Control+o");
      await verifyImportHint();
      if (!baseline) {
        const previous = p.viewportSize();
        await p.setViewportSize({width:480,height:720});
        await verifyImportHint();
        await p.setViewportSize(previous);
      }
      await l('dialog input[type=file][accept*=".fcs"]').setInputFiles([
        {name:"A-gain.fcs",mimeType:"application/octet-stream",buffer:src.bytes},
        {name:"B-width.fcs",mimeType:"application/octet-stream",buffer:w.bytes},
      ]);
      await l("dialog button[aria-keyshortcuts]").filter({hasText:zh ? "导入" : "Import"}).click();
      await table.waitFor();
      if (!baseline) await l(zh ? '.studio-parameter span[title*="$P3G 不可用"]' : '.studio-parameter span[title*="$P3G unavailable"]').waitFor();
      const visible = zh ? ["参数","别名","增益","A","H","W"] : ["Parameter","Alias","Gain","A","H","W"];
      assert.deepEqual((await cells())[0], visible);
      assert.equal((await cells())[1][5], "FSC-W");
      assert.equal((await cells())[3][2], "—");
      if (!baseline) {
        const rows = await cells();
        assert.deepEqual(rows[3].slice(0,2),[tandem,"—"]);
        assert.deepEqual(rows[4].slice(0,2),["FITC","cd4"]);
        const name = table.locator(".studio-parameter").nth(3).locator("span").first();
        assert.ok(await name.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1));
        // Enter without an edit must not turn a parsed marker into a saved override.
        await table.locator('button[aria-label$="BL1-A"]').click();
        await table.locator("input").press("Enter");
        await l(".studio-parameters header button").last().click();
        const aliases = l("dialog.channel-aliases");
        for (const [i,source,hint] of [[2,tandem,""],[3,"FITC cd4","cd4"]]) {
          const field = aliases.locator('input[data-alias-index="'+i+'"]');
          assert.equal(await aliases.locator("tbody tr").nth(i).locator("td").nth(1).innerText(),source);
          assert.equal(await field.inputValue(),"");
          assert.equal(await field.getAttribute("placeholder"),hint);
        }
        assert.ok(await aliases.locator("[data-alias-submit]").isDisabled());
        await p.keyboard.press("Escape");
        await aliases.waitFor({state:"hidden"});
      }
      await screenshot("with-W");
      await l(zh ? '.studio-path button[title="上一样本"]' : '.studio-path button[title="Previous sample"]').click();
      await l('.studio-path strong:has-text("A-gain")').waitFor();
      if (!baseline) await table.getByText("G 2.25",{exact:true}).waitFor();
      const data = await cells(), info = await about();
      console.log(JSON.stringify({baseline, data, info},null,2));
      assert.deepEqual(data[0],baseline ? visible : visible.slice(0,-1));
      assert.equal(data[3][2],baseline ? "—" : "G 2.25");
      assert.equal(data[4][2],"—");
      if (!baseline) {
        assert.match(info[2],/(Amplifier gain|放大器增益) 2\.25/);
        assert.match(info[3],/(Detector voltage|检测器电压) 120/);
        assert.match(info[3],/No verified detector gain|无可核实的检测器增益/);
        assert.ok(await l(".studio-parameter").evaluateAll(rows => rows.every(row =>
          [...row.children].length===5 && row.children[2].scrollWidth<=row.children[2].clientWidth)));
      }
      await screenshot("without-W");
      await l(zh ? '.studio-path button[title="下一样本"]' : '.studio-path button[title="Next sample"]').click();
      await l('.studio-path strong:has-text("B-width")').waitFor();
      await table.getByText("W",{exact:true}).waitFor();
      if (!baseline) await l(zh ? '.studio-parameter span[title*="$P3G 不可用"]' : '.studio-parameter span[title*="$P3G unavailable"]').waitFor();
      assert.equal((await cells())[3][2],"—");
      console.log("Sample navigation B → A → B checked");
      if (baseline) { assert.deepEqual(errors, []); return; }
      await l(zh ? '.studio-path button[title="上一样本"]' : '.studio-path button[title="Previous sample"]').click();
      await table.getByText("G 2.25",{exact:true}).waitFor();
      await p.getByRole("button",{name:zh?"样本":"Sample",exact:true}).click();
      await select(zh?"样本操作与导出":"Sample actions and export").click();
      for (const [format,version] of [["fcs30","FCS3.0"], ["fcs31","FCS3.1"]]) {
        await l('button[data-command="fcs"]').click();
        const dialog = l('dialog.event-files'), menus = dialog.locator(".ef-grid select");
        await menus.nth(0).selectOption(format);
        await menus.nth(2).selectOption("raw");
        const warning = await dialog.locator(".ef-exchange").innerText();
        assert.match(warning,zh?/原始通道.*引擎.*精度.*保留原件/:/Raw means engine.*precision.*Keep the original/);
        assert.match(warning,zh?/审计链[\s\S]*合规支持模式/:/audit trail[\s\S]*Compliance Supporting Mode/);
        await dialog.screenshot({path:out+"/"+format+".png"});
        const [download] = await Promise.all([p.waitForEvent("download"),dialog.getByRole("button",{name:zh?"导出":"Export",exact:true}).click()]);
        const read = readExchange(fs.readFileSync(await download.path()),version);
        assert.deepEqual(read.names, src.names);
        assert.deepEqual(read.events, src.events);
        assert.equal(read.tags.$P3G,"2.25");
        assert.equal(read.tags.$P3V,"321");
        assert.equal(read.tags.$P4V,"120");
        assert.equal(read.tags.$P4G,undefined);
        console.log(version,"download verified",download.suggestedFilename());
        await download.saveAs(out+"/synthetic-"+format+".fcs");
        fs.writeFileSync(out+"/synthetic-"+format+".expected.json",JSON.stringify(read,null,2));
        await dialog.waitFor({state:"hidden"});
      }
      const quick = l(".export-trigger"), settings = l(".export-options");
      const openQuick = async () => {
        if (!await quick.isVisible()) await l(".gate-manager .dock-heading > button").first().click();
        if (!await settings.isVisible()) await quick.click();
        await settings.waitFor();
      };
      const messages = [];
      const precisionDir = out + "/precision-files";
      fs.mkdirSync(precisionDir, {recursive:true});
      let downloads = 0;
      p.on("download",()=>downloads++);
      p.on("dialog",async d=>{errors.push("Unexpected native "+d.type());await d.dismiss()});
      async function respond(trigger,accept) {
        await trigger.click();
        const question = l("dialog.ff-confirmation[open]");
        messages.push(await question.locator("#ff-confirm-text").innerText());
        assert.ok(await question.locator("[data-ff-cancel]").evaluate(el=>el===document.activeElement));
        await question.locator(accept?"[data-ff-accept]":"[data-ff-cancel]").click();
        await question.waitFor({state:"hidden"});
      }
      const validate = (file,version,source,raw) => {
        const {tags,events,names} = readExchange(file,version);
        assert.deepEqual(names,source.names);
        assert.deepEqual(events,source.events.map(([x,y,z,t])=>[x,y,Math.fround(z),raw?t:t-y/4]));
        assert.equal(tags.$SPILLOVER,raw ? source.tags.$SPILLOVER : undefined);
        assert.equal(tags.$P3G,"2.25");
        assert.equal(tags.$P3V,"321");
        assert.equal(tags.$P4V,"120");
        assert.equal(tags.$P4G,undefined);
        assert.equal(+tags.$P3R,+source.tags.$P3R);
      };
      for (const type of ["D","I","F"]) {
        const source=precisionFcs(type,"FCS3.1",undefined,undefined,true);
        const name="Boundary"+type+".fcs";
        fs.writeFileSync(precisionDir + "/" + name, source.bytes);
        await p.keyboard.press("Control+o");
        await l('dialog input[type=file][accept*=".fcs"]').setInputFiles(
          {name,mimeType:"application/octet-stream",buffer:source.bytes});
        await l("dialog [data-file-index]").first().waitFor();
        await verifyImportHint();
        if (type==="D") await l("dialog.fcs-import").screenshot({path:out+"/before-import.png"});
        console.log(type,"precision warning verified before import");
        const inherited=l("dialog [data-import-inherit]");
        if(await inherited.isVisible()) await inherited.uncheck();
        await l("dialog button[aria-keyshortcuts]").filter({hasText:zh ? "导入" : "Import"}).click();
        await l(".studio-path strong").filter({hasText:name}).waitFor();
        for (const raw of [true,false]) {
          for (const [format,version] of [["fcs30","FCS3.0"], ["fcs31","FCS3.1"]]) {
            await openQuick();
            await settings.locator(".event-settings").click();
            const dialog=l("dialog.event-files"), menus=dialog.locator(".ef-grid select");
            await menus.nth(0).selectOption(format);
            await menus.nth(2).selectOption(raw?"raw":"current");
            const warning=await dialog.locator(".ef-exchange").innerText();
            assert.match(warning,zh?/原始通道.*引擎.*精度.*保留原件/:/Raw means engine.*precision.*Keep the original/);
            await dialog.locator(".ef-exchange").waitFor({state:"visible"});
            const [download]=await Promise.all([p.waitForEvent("download"),dialog.getByRole("button",{name:zh?"导出":"Export",exact:true}).click()]);
            const bytes=fs.readFileSync(await download.path());
            validate(bytes,version,source,raw);
            await download.saveAs(precisionDir + "/" + type + "-" + format + (raw ? "-raw" : "-current") + ".fcs");
            console.log(type,version,raw?"Raw":"Current",source.events.length,"boundary events and metadata verified");
            await dialog.waitFor({state:"hidden"});
          }
          await openQuick();
          await settings.locator("select").nth(1).selectOption(raw?"raw":"current");
          const fcs=settings.locator("button").filter({hasText:/FCS/});
          const before=downloads;
          await respond(fcs,false);
          assert.match(messages.at(-1),zh?/原始通道.*引擎.*精度.*保留原件/:/Raw means engine.*precision.*Keep the original/);
          assert.equal(downloads,before);
          assert.equal(await settings.isVisible(),true);
          const [d]=await Promise.all([p.waitForEvent("download"),respond(fcs,true)]);
          validate(fs.readFileSync(await d.path()),"FCS3.1",source,raw);
          await d.saveAs(precisionDir + "/" + type + "-quick" + (raw ? "-raw" : "-current") + ".fcs");
          assert.equal(downloads,before+1);
          assert.equal(messages.at(-2),messages.at(-1));
          console.log(type,raw?"Raw":"Current","quick warning, cancel and download verified");
        }
      }
      assert.equal(messages.length,12);
      assert.equal(downloads,18);
      console.log("Quick warning",messages[0]);
      if(!await l('button[data-command="gain"]').isVisible()){
        await p.getByRole("button",{name:zh?"样本":"Sample",exact:true}).click();
        await select(zh?"样本操作与导出":"Sample actions and export").click();
      }
      await l('button[data-command="gain"]').click();
      const gainExport=l("dialog.pg-window footer button").filter({hasText:"FCS"});
      await respond(gainExport,false);
      assert.equal(messages.length,13);
      assert.equal(messages.at(-1),messages[0]);
      assert.equal(downloads,18);
      await p.keyboard.press("Escape");
      console.log("Post-gain precision warning and cancellation verified");
    } catch(e) {
      console.log(errors,(await l("body").innerText()).slice(0,1800));
      throw e;
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
