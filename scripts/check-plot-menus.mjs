// node scripts/check-plot-menus.mjs [dist] [output] [--baseline] [--zh]
// Run a synthetic NCF in the browser worker. No requests leave Playwright.
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {syntheticWell,serveExperiment} from './workbench-fixture.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const dist = path.resolve(process.argv[2] || 'dist');
const out = path.resolve(process.argv[3] || 'output/playwright/plot-menus');
const baseline=process.argv.includes('--baseline'), zh=process.argv.includes('--zh');
fs.mkdirSync(out,{recursive:true});
const well=syntheticWell(1,1);
well.tube.name='Synthetic sample for submenu and wrapping checks';
const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:1360,height:860},serviceWorkers:'block'});
page.setDefaultTimeout(4500);
const {url,failures}=await serveExperiment(page,dist,[well]);
await page.clock.setFixedTime(new Date(2026,11,29,zh?22:12));
await page.addInitScript(zh=>{
  localStorage.setItem('flowforge.locale',zh?'zh-CN':'en-US');
  localStorage.setItem('flowforge.web.studio.theme.v1',zh?'Dark':'Light');
},zh);
const shot=name=>page.screenshot({path:path.join(out,name+'.png')});
const canvas=page.locator('.plot-tile.active .plot-frame > canvas').first();
const panel=key=>page.locator('.plot-menu[data-context="'+key+'"]');
const root=panel('plot');
const trigger=key=>page.locator('button[data-open="'+key+'"]');
const escape=()=>page.keyboard.press('Escape');
try {
  await page.goto(url);
  await canvas.waitFor();
  await page.locator('#gate-manager[aria-busy=false]').waitFor({state:'attached'});
  assert.equal(await page.locator('.workbench.ff-studio').getAttribute('data-theme'),zh?'dark':'light');
  const frame=await canvas.boundingBox();
  await canvas.click({button:'right',position:{x:frame.width*.8,y:frame.height*.6}});
  await root.waitFor();
  const first=await root.boundingBox();
  assert.ok((await trigger('type').innerText()).includes(zh?'图形类型':'Plot type'));
  console.log('Root',first);
  if(baseline){
    for(const key of ['type','parent','draw','display','analysis','options']){
      await trigger(key).hover();
      await page.waitForTimeout(400);
      assert.equal(await page.locator('.plot-menu').count(),1);
      assert.equal(await trigger(key).getAttribute('aria-expanded'),null);
      if(key==='type')await shot('original-hover');
      await trigger(key).click();
      await root.waitFor({state:'hidden'});
      console.log('Click',key,await page.locator('.plot-menu').boundingBox());
      if(key==='parent')await shot('original-parent');
      await escape();
    }
  }
  if(!baseline){
    const focused=locator=>locator.evaluate(el=>el.contains(document.activeElement));
    async function checkFormats(menu){
      // Catch light-on-light format chips in the dark spectrum popup.
      const ratios=await menu.locator('.plot-save-formats button:enabled').evaluateAll(buttons=>{
        const luminance=css=>{
          const [r,g,b]=css.match(/[\d.]+/g).slice(0,3).map(n=>Number(n)/255)
            .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
          return .2126*r+.7152*g+.0722*b;
        };
        return buttons.map(button=>{
          const style=getComputedStyle(button);
          const text=luminance(style.color), paper=luminance(style.backgroundColor);
          return (Math.max(text,paper)+.05)/(Math.min(text,paper)+.05);
        });
      });
      assert.equal(ratios.length,4);
      assert.ok(ratios.every(n=>n>=4.5),'Format contrast '+ratios.join(', '));
    }
    async function checkBounds(){
      const boxes=await page.locator('.plot-menu,.plot-output-menu').evaluateAll(list=>list.map(el=>{
        const {x,y,right,bottom,width}=el.getBoundingClientRect();
        return {x,y,right,bottom,width,overflow:el.scrollWidth-el.clientWidth};
      }));
      const size=page.viewportSize();
      for(const b of boxes){
        assert.ok(b.x>=0 && b.y>=0 && b.right<=size.width && b.bottom<=size.height,JSON.stringify(b));
        assert.ok(b.overflow<=1,JSON.stringify(b));
      }
      return boxes;
    }
    async function open(key){
      await trigger(key).hover();
      await panel(key).waitFor();
      assert.equal(await trigger(key).getAttribute('aria-expanded'),'true');
      assert.equal(await trigger(key).getAttribute('aria-controls'),await panel(key).getAttribute('id'));
      const boxes=await checkBounds();
      assert.equal(boxes[0].width,boxes.at(-1).width);
      return boxes;
    }
    async function crossTo(item){
      const box=await item.boundingBox();
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:23});
      await page.waitForTimeout(225);
      assert.ok(await item.isVisible(),'lost submenu on diagonal movement');
    }
    for(const key of ['type','parent','draw','display','analysis','options']){
      const [a,b]=await open(key);
      assert.deepEqual(await root.boundingBox(),first);
      assert.equal(a.right,b.x);
      console.log('Hover',key,a.width,b.width);
      if(key==='draw'||key==='parent')await shot('hover-'+key);
      // Cross intervening rows slowly, then dwell inside the flyout.
      await crossTo(panel(key).locator('button:enabled').last());
    }
    await root.locator('[data-plot-more=copy]').click();
    await root.locator('.plot-output-menu').waitFor();
    await panel('options').waitFor({state:'hidden'});
    await open('draw');
    await root.locator('.plot-output-menu').waitFor({state:'hidden'});
    await escape();
    assert.ok(await focused(trigger("draw")),"escape restores trigger after changing from output");
    await trigger('type').click();
    assert.ok(await focused(panel('type')));
    await page.keyboard.press('ArrowLeft');
    assert.ok(await focused(trigger('type')));
    await page.keyboard.press('ArrowDown');
    assert.ok(await focused(trigger('parent')));
    await page.keyboard.press('ArrowRight');
    assert.ok(await focused(panel('parent').locator('[aria-checked=true]')));
    await escape();
    assert.ok(await focused(trigger('parent')));
    await page.keyboard.press('Enter');
    await panel('parent').locator('[data-context-back]').click();
    assert.ok(await focused(trigger('parent')));
    const outputs=[];
    for(const group of ['copy','save']){
      const arrow=root.locator('[data-plot-more='+group+']');
      await arrow.hover();
      const output=root.locator('.plot-output-menu');
      await output.waitFor();
      await output.locator('button:enabled').first().hover();
      assert.ok(await output.isVisible());
      await page.waitForTimeout(180);
      outputs.push((await checkBounds()).at(-1).width);
      if(group==='save')await checkFormats(output);
      await escape();
    }
    assert.equal(outputs[0],outputs[1]);
    await escape();
    await root.waitFor({state:'hidden'});
    const title=page.locator('.plot-tile.active .plot-focus');
    await title.press('Shift+F10');
    await root.waitFor();
    assert.ok(await focused(root));
    await escape();
    await title.press('Alt+ArrowDown');
    await panel('parent').waitFor();
    assert.equal(await root.count(),0);
    await escape();
    // Gate hit, nested gate → plot → display, then close one level at a time.
    await canvas.click({button:'right',position:{x:frame.width*.4,y:frame.height*.44}});
    await panel('gate').waitFor();
    await open('child');
    await open('style');
    await panel('style').locator('[data-gate-color]').click();
    await page.locator('[data-gate-hex]').waitFor();
    await checkBounds();
    await escape();
    assert.ok(await focused(panel('style').locator('[data-gate-color]')));
    await open('plot');
    await open('display');
    await shot('nested');
    await escape();
    assert.ok(await focused(trigger('display')));
    await escape();
    assert.ok(await focused(trigger('plot')));
    await escape();
    await panel('gate').waitFor({state:'hidden'});
    // Include a synthetic corner event on the active tile and a live viewport resize.
    await page.locator('.plot-tile.active').evaluate(tile=>tile.dispatchEvent(
      new MouseEvent('contextmenu',{bubbles:true,clientX:1350,clientY:850,button:2})));
    const [a,b]=await open('draw');
    assert.equal(b.right,a.x);
    await shot('edge');
    await page.setViewportSize({width:320,height:320});
    await page.waitForTimeout(100);
    await checkBounds();
    await shot('narrow');
    const draw=panel('draw');
    assert.ok(await draw.evaluate(el=>el.scrollHeight>el.clientHeight));
    await draw.evaluate(el=>el.scrollTop=el.scrollHeight);
    await page.waitForTimeout(120);
    assert.ok(await draw.evaluate(el=>el.scrollTop>0),'narrow panel must remain scrollable');
    await panel('draw').locator('[data-menu-tool=select]').click();
    await root.waitFor({state:'hidden'});
    await page.setViewportSize({width:1360,height:860});
    await title.press('Shift+F10');
    await trigger('type').click();
    await panel('type').locator('[data-kind=spectrum]').click();
    const dialog=page.locator('.spectrum-settings-dialog');
    await dialog.locator('select').first().selectOption('area');
    await dialog.locator('.spectrum-settings-row').nth(1).locator('button').last().click();
    const apply=dialog.locator('.modal-footer .primary');
    await apply.click();
    await dialog.locator('.alert.warning h3').waitFor();
    await apply.click();
    await page.locator('.spectrum-overlay').click({button:'right'});
    const spectrum=trigger('spectrum-type');
    await spectrum.hover();
    const branch=page.locator('.gm-menu .gm-menu');
    await branch.waitFor();
    await shot('spectrum');
    await checkFormats(page.locator('.gm-menu:has([data-open=spectrum-type])'));
    await crossTo(branch.locator('button').last());
    await escape();
    assert.ok(await focused(spectrum));
    await page.keyboard.press('ArrowRight');
    assert.ok(await focused(branch));
    await page.keyboard.press('ArrowLeft');
    assert.ok(await focused(spectrum));
    await escape();
    console.log('Passed',zh?'zh-CN dark':'en-US light',{outputs});
  }
  assert.deepEqual(failures,[]);
} catch(error) {
  console.error(failures);
  await shot('failure');
  throw error;
} finally {
  await browser.close();
}
