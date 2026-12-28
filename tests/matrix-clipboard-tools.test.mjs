import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});after(()=>server.close());
const {useMatrixClipboardTools}=await server.ssrLoadModule('/src/MatrixClipboardTools.tsx');
const {translate}=await server.ssrLoadModule('/src/i18n-core.ts');
function Tools({disabled=false}){const data={labels:['A'],values:[['100']]};const tools=useMatrixClipboardTools({copy:data,prepareCopy:async()=>data,onPaste:async()=>{},copyDisabled:disabled,pasteDisabled:disabled,scopeKey:'A'});return createElement('section',null,tools.toolbar,tools.dialog,createElement('table',tools.handlers,createElement('tbody',null,createElement('tr',null,createElement('td',tools.cell(0,0),'100')))));}
test('clipboard toolbar and focusable diagonal cells render without invoking clipboard or scientific callbacks',()=>{
 const html=renderToStaticMarkup(createElement(Tools));assert.match(html,/>Copy matrix<\/button>/);assert.match(html,/>Paste matrix<\/button>/);assert.match(html,/data-matrix-row="0" data-matrix-column="0" tabindex="0"/);assert.doesNotMatch(html,/<dialog/);
 const disabled=renderToStaticMarkup(createElement(Tools,{disabled:true}));assert.equal((disabled.match(/disabled=""/g)??[]).length,2);
});
test('clipboard controls and fallback instructions have independent English and Chinese strings',()=>{
 for(const key of ['copyMatrix','pasteMatrix','clipboardHint','clipboardFallback','clipboardText','clipboardClose','clipboardInvalid']){assert.notEqual(translate('signal.'+key,{},'en-US'),'signal.'+key);assert.match(translate('signal.'+key,{},'zh-CN'),/[\u3400-\u9fff]/);}
});

test('clipboard preflight diagnostics are bilingual and preserve numerical limits',()=>{
 for(const key of ['Matrix clipboard draft is stale; reopen the editor','Matrix clipboard cannot change reference spectra or solver settings','Matrix clipboard draft changes a protected residual coefficient','Matrix clipboard residual draft is outside -100 to 100 percent','Matrix clipboard text exceeds 1 MiB',"Aggregate clipboard history exceeds 1 MiB","Aggregate clipboard parameters must match the complete canonical grid","Aggregate clipboard receiver is unavailable"])assert.match(translate(key,{},'zh-CN'),/[\u3400-\u9fff]/);
 assert.match(translate('Matrix clipboard residual draft is outside -100 to 100 percent',{},'zh-CN'),/-100%.*100%/);
});
