// node scripts/check-context-menus.mjs [dist] [optional screenshot directory]
// Requires Playwright. Uses only synthetic NCF/FCS data and the built application.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
import {syntheticWell, serveExperiment} from './workbench-fixture.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const dist = path.resolve(process.argv[2] || 'dist'), shots = process.argv[3];
const browser = await chromium.launch();
const desktop = {width:1460, height:900};
async function check(locale, theme) {
  const page = await browser.newPage({viewport:desktop, serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const wells = [1,2,0].map((hits,i)=>syntheticWell(i+1,hits));
  if (locale==='zh-CN') wells[0].tube.spec.plots[0].kind='contour';
  const {url,failures} = await serveExperiment(page,dist,wells);
  // Review sessions follow the local clock, ignoring saved theme preferences.
  await page.clock.setFixedTime(new Date(2026,11,29,theme==='Dark'?22:12));
  await page.addInitScript(locale=>localStorage.setItem('flowforge.locale',locale),locale);
  await page.goto(url);
  const tree = page.locator('summary[data-tree-sample]');
  await tree.nth(2).waitFor();
  await page.locator('.gate-divider').press('Home');
  await page.locator('.dock-heading').getByRole('button',{name:locale==='en-US'?'Gate Manager':'门管理',exact:true}).click();
  await tree.first().locator('.sample-expander').click();
  await page.locator('[data-tree-analysis]').first().click();
  assert.equal(await page.locator('.workbench.ff-studio').getAttribute('data-theme'),theme.toLowerCase());

  const context = page.locator('.tree-context');
  const manager = page.locator('.gm-menu[data-gate-manager]');
  const gate = page.locator('.gm-table tbody .table-link').first();
  const widths = {};
  let skin;
  async function measure(menu, family, name) {
    await menu.waitFor();
    const result = await menu.evaluate(el=>{
      const {x,y,right,bottom,width} = el.getBoundingClientRect(), css = getComputedStyle(el);
      return {
        fits:x>=0 && y>=0 && right<=innerWidth && bottom<=innerHeight,
        overflow:el.scrollWidth - el.clientWidth,
        clipped:[...el.querySelectorAll('button,kbd')].filter(b=>b.scrollWidth>b.clientWidth+1).map(b=>b.textContent),
        x,y,width,
        skin:[css.backgroundColor,css.color,css.boxShadow,css.border,css.borderRadius,css.font]
      };
    });
    if (shots && name) await menu.screenshot({path:path.join(shots,locale+'-'+name+'.png')});
    assert.ok(result.fits && result.overflow<=1,JSON.stringify({family,name,result}));
    assert.deepEqual(result.clipped,[],family);
    if (family) {
      widths[family] ??= result.width;
      assert.equal(result.width,widths[family],family+' changed width at '+name);
    }
    skin ??= result.skin;
    assert.deepEqual(result.skin,skin,'Menu surfaces disagree at '+name);
    return result;
  }

  // Check real tree commands and the same menu after switching rows. Walk
  // all enabled command groups without activating a destructive action.
  let visited = 0;
  for (const [label,target] of [
    ['sample',tree.first()], ['specimen',page.locator('[data-branch-id]').first()],
    ['plot',page.locator('.experiment-plot').first()],
    ['gate',page.locator('.experiment-plot-node .tree-children button').first()],
    ['table',page.locator('[data-view-folder=table]').first()]
  ]) {
    await target.click({button:'right'});
    const root = await measure(context,'tree',label);
    const groups = context.locator('[data-submenu]:enabled');
    const count = await groups.count();
    for (let i=0;i<count;i++) {
      const item = groups.nth(i);
      if (i%2) await item.press('ArrowRight');
      else await item.click();
      await context.locator('[data-tree-back]').waitFor();
      const child = await measure(context,'tree',label+'-'+i);
      assert.equal(child.x,root.x);
      if (i%2) await context.locator('[data-tree-back]').click();
      else await page.keyboard.press('ArrowLeft');
      assert.ok(await item.evaluate(el=>el===document.activeElement));
      await measure(context,'tree');
      visited++;
    }
    await page.keyboard.press('Escape');
    await context.waitFor({state:'hidden'});
  }
  assert.ok(visited>=7);
  // The paste label and its shortcut used to widen this specific root.
  await page.locator('[data-tree-analysis]').first().press('Control+c');
  await tree.nth(1).click({button:'right'});
  await context.getByText('Ctrl+V',{exact:true}).waitFor();
  await measure(context,'tree','after-copy');
  await context.locator('[data-submenu]:enabled').first().click();
  await context.locator('[data-tree-back]').waitFor();
  await measure(context,'tree','after-copy-submenu');
  await page.keyboard.press('Escape');
  await gate.click({button:'right'});
  const root = await measure(manager,'manager','manager');
  for (const id of ['create','gating','ink']) {
    const target = manager.locator('[data-gate-submenu="'+id+'"]');
    await target.click();
    await target.waitFor({state:'detached'});
    const child = await measure(manager,'manager','manager-'+id);
    assert.equal(child.x,root.x);
    assert.equal(child.y,root.y);
    if (id==='ink') await manager.locator('button[type=button]').last().click();
    else await page.keyboard.press('ArrowLeft');
    await target.waitFor();
    assert.ok(await target.evaluate(el=>el===document.activeElement));
  }
  await page.keyboard.press('Escape');
  await page.locator('.plot-frame').first().click({button:'right',position:{x:105,y:100}});
  await measure(page.locator('.plot-menu[role]').first(),'plot','plot-context');
  await page.keyboard.press('Escape');

  // Following the well's sample command replaces the plate menu with the
  // tree menu. Its anchor should not follow the pointer down the menu.
  const togglePlate = async () => {
    await page.locator('.studio-menu').getByText(locale==='en-US'?'Window':'窗口',{exact:true}).click();
    await page.locator('.gm-menu').getByText(locale==='en-US'?'Plate Manager':'孔板管理',{exact:true}).click();
  };
  await togglePlate();
  await page.locator('[data-plate-cell=A1]').first().click({button:'right'});
  const plate = page.locator('.pm-context');
  const well = await measure(plate,'tree','well');
  await plate.locator('.pm-well-tools').click();
  await measure(plate,'tree','well-tools');
  await page.keyboard.press('ArrowLeft');
  await plate.locator('.pm-sample-menu').click();
  const handoff = await measure(context,'tree','well-sample');
  assert.equal(handoff.x,well.x);
  await page.keyboard.press('Escape');
  await context.waitFor({state:'hidden'});
  await togglePlate();
  await page.locator('.ps-toggle').first().click();
  await page.locator('.ps-grid.expanded td').first().click({button:'right'});
  await measure(page.locator('dialog.ps-menu'),'stats','stats');
  await page.keyboard.press('Escape');

  // The narrow layout can collapse sidebars. Send the same contextmenu
  // event to the mounted rows with coordinates at the viewport corner.
  await page.setViewportSize({width:320,height:276});
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  for (const [label,trigger,menu] of [['sample',tree.first(),context],['manager',gate,manager]]) {
    await trigger.evaluate(el=>el.dispatchEvent(new MouseEvent('contextmenu',{clientX:319,clientY:275,button:2,bubbles:true,cancelable:true})));
    await measure(menu,label==='sample'?'tree':'manager','narrow-'+label);
    await page.keyboard.press('End');
    const accessible = await menu.evaluate(el=>{
      const current = document.activeElement, rect = current.getBoundingClientRect();
      return el.contains(current) && rect.bottom<=innerHeight && rect.top>=0;
    });
    assert.ok(accessible,label+' last command cannot be reached');
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
  }
  await page.setViewportSize(desktop);
  await page.locator('[data-tree-report]').first().dblclick();
  const paper = page.locator('.paper-live');
  await page.locator('.paper-item[data-kind=plot]').first().dblclick();
  await paper.locator('.paper-live-view canvas').first().click({button:'right'});
  const tools = page.locator('.paper-live > .report-context');
  const submenu = tools.locator('[role=menu]');
  const buttons = tools.locator('button[aria-haspopup=menu]');
  await tools.waitFor();
  const options = await buttons.count();
  assert.equal(options,locale==='zh-CN'?3:2);
  const plotKind = await paper.getAttribute('data-kind');
  const initial = await measure(tools,'paper','paper');
  for (let i=0;i<options;i++) {
    const button = buttons.nth(i);
    await button.hover();
    await submenu.waitFor();
    assert.equal(await button.getAttribute('aria-expanded'),'true');
    const side = await measure(submenu,'paper','paper-'+i);
    assert.ok(side.x+side.width<=initial.x+1 || side.x>=initial.x+initial.width-1);
    await submenu.locator('button:enabled').first().hover({steps:10});
    await page.waitForTimeout(210);
    assert.equal(await button.getAttribute('aria-expanded'),'true');
    await page.keyboard.press('Escape');
    await submenu.waitFor({state:'hidden'});
    if (i%2) await button.click();
    else await button.press('ArrowRight');
    await submenu.waitFor();
    assert.ok(await submenu.evaluate(el=>el.contains(document.activeElement)));
    await page.keyboard.press('ArrowLeft');
    assert.ok(await button.evaluate(el=>el===document.activeElement));
    assert.equal(await paper.getAttribute('data-kind'),plotKind);
  }
  await page.keyboard.press('Escape');
  await tools.waitFor({state:'hidden'});
  assert.deepEqual(failures,[]);
  console.log(locale,theme,{widths,visited});
  await page.close();
}

try {
  await check('en-US','Light');
  await check('zh-CN','Dark');
} finally {
  await browser.close();
}
