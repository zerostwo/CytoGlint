import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {UnsavedDraftClose,useUnsavedDraftClose}=await server.ssrLoadModule('/src/UnsavedDraftClose.tsx');
const {translate,translateDiagnostic}=await server.ssrLoadModule('/src/i18n-core.ts');
const props={open:true,pending:false,onApply(){},onDiscard(){},onKeepEditing(){}};
const render=(changes={})=>renderToStaticMarkup(createElement(UnsavedDraftClose,{...props,...changes}));

test('unsaved confirmation exposes three distinct choices and its accessible purpose',()=>{
 const html=render();
 assert.match(html,/<dialog[^>]*aria-labelledby="[^"]+"[^>]*aria-describedby="[^"]+"/);
 for(const label of ['Apply and close','Discard changes','Keep editing'])assert.equal((html.match(new RegExp(`>${label}</button>`,'g'))??[]).length,1);
 assert.match(html,/Unsaved changes/);assert.doesNotMatch(html,/Display language|language-control/);
 assert.doesNotMatch(html,/role="alert"/);
 assert.equal(render({open:false}),'');
});

test('unpreviewed draft can be discarded or kept while Apply is blocked with an explanation',()=>{
 const html=render({canApply:false,applyDisabledReason:'Preview the selected pair first'});
 assert.match(html,/<button class="button primary" disabled="">Apply and close/);
 assert.match(html,/Preview the selected pair first/);
 assert.match(html,/<button class="button">Discard changes/);
 assert.match(html,/<button class="button">Keep editing/);
});

test('pending Apply locks decisions, while failed Apply displays the current error without removing choices',()=>{
 const pending=render({pending:true});
 assert.equal((pending.match(/disabled=""/g)??[]).length,3);
 assert.match(pending,/aria-busy="true"/);assert.match(pending,/role="status">Applying changes/);
 const failed=render({error:'The diagonal must remain 100%'});
 assert.match(failed,/role="alert">The diagonal must remain 100%/);
 assert.doesNotMatch(failed,/disabled=""/);
 assert.match(failed,/>Keep editing<\/button>/);
});

test('close guard renders server-side without browser globals or an unsolicited initial prompt',()=>{
 function Editor(){const guard=useUnsavedDraftClose({dirty:true,blocked:false,onApply:async()=>false,onClose(){}});return createElement('section',null,guard.confirmation);}
 assert.equal(renderToStaticMarkup(createElement(Editor)),'<section></section>');
});

test('unsaved-draft messages are bilingual and generic failures translate in either direction',()=>{
 for(const key of ['title','description','apply','discard','keep','applying','failed']){
  assert.notEqual(translate(`unsavedDraft.${key}`,{},'en-US'),`unsavedDraft.${key}`);
  assert.match(translate(`unsavedDraft.${key}`,{},'zh-CN'),/[\u3400-\u9fff]/);
 }
 const en=translate('unsavedDraft.failed',{},'en-US'),zh=translate('unsavedDraft.failed',{},'zh-CN');
 assert.equal(translateDiagnostic(en,'zh-CN'),zh);assert.equal(translateDiagnostic(zh,'en-US'),en);
});


test('generic failure keys render translated error text rather than catalog identifiers',()=>{
 const html=render({error:'unsavedDraft.failed'});
 assert.match(html,/Changes were not applied/);
 assert.doesNotMatch(html,/unsavedDraft.failed/);
});

test('language has exactly one owner, the shared Settings dialog',async()=>{
 const {WorkspaceSettings}=await server.ssrLoadModule('/src/WorkspaceSettings.tsx');
 const html=renderToStaticMarkup(createElement(WorkspaceSettings,{display:{columns:0,comfortable:false,hints:false},family:'height',busy:false,update(){},onFamily(){}}));
 assert.equal(html.match(/class="language-control"/g)?.length,1);
 assert.match(html,/<dialog[^>]+aria-label="Settings"[^>]*>.*aria-label="Display language"/);
 const {readdirSync,readFileSync}=await import('node:fs');
 const dir=new URL('../src/',import.meta.url);
 const owners=readdirSync(dir).filter(f=>f.endsWith('.tsx')&&/<LanguageSelector\b/.test(readFileSync(new URL(f,dir),'utf8')));
 assert.deepEqual(owners,['WorkspaceSettings.tsx']);
});
