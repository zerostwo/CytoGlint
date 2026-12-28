import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const server=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
after(()=>server.close());
const {MatrixCellFailureDialog,MatrixCellFailureDetails,useMatrixCellFeedback}=await server.ssrLoadModule('/src/MatrixCellFeedback.tsx');
const {translate}=await server.ssrLoadModule('/src/i18n-core.ts');
const result={attempted:3,applied:2,failures:[{source:2,target:3,percent:50,reason:'Matrix is singular'}]};
test('native failure dialog identifies failed source/target and retained successful draft without an Apply button',()=>{
 const html=renderToStaticMarkup(createElement(MatrixCellFailureDialog,{result,label:index=>['H1','H2','A1','A2'][index],onAcknowledge(){}}));
 assert.match(html,/<dialog[^>]*data-matrix-failures/);assert.match(html,/A1 → A2 \(50%\): Matrix is singular/);
 assert.match(html,/2 of 3 attempted updates succeeded/);assert.match(html,/Raw events are unchanged/);assert.match(html,/>OK<\/button>/);
 assert.doesNotMatch(html,/previous matrix was restored|>Apply<\/button>/);
});
test('feedback starts silently and messages are independently bilingual',()=>{
 function Editor(){const feedback=useMatrixCellFeedback(String);return createElement('section',null,feedback.warning,feedback.dialog);}
 assert.equal(renderToStaticMarkup(createElement(Editor)),'<section></section>');
 for(const key of ['cellSequenceTitle','cellSequenceSummary','cellSequenceRetained','cellSequenceAcknowledge','cellSequenceOK']){assert.notEqual(translate('signal.'+key,{},'en-US'),'signal.'+key);assert.match(translate('signal.'+key,{},'zh-CN'),/[\u3400-\u9fff]/);}
});

test('inline bulk failures explain retained changes without asking for acknowledgement; only the dialog requests it',()=>{
 const label=index=>String(index);
 const inline=renderToStaticMarkup(createElement('div',{role:'status'},createElement(MatrixCellFailureDetails,{result,label})));
 assert.match(inline,/Successful changes are retained in the draft/);
 assert.match(inline,/Failed pairs keep their previous coefficients/);
 assert.match(inline,/Raw events are unchanged/);
 assert.doesNotMatch(inline,/Acknowledge|<dialog|<button/);
 const dialog=renderToStaticMarkup(createElement(MatrixCellFailureDialog,{result,label,onAcknowledge(){}}));
 assert.match(dialog,/Acknowledge to continue the action you started/);
 assert.doesNotMatch(translate('signal.cellSequenceRetained',{},'zh-CN'),/确认|确定/);
 assert.match(translate('signal.cellSequenceAcknowledge',{},'zh-CN'),/确认/);
});
