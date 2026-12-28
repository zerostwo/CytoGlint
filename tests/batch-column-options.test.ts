import assert from "node:assert/strict";
import test from "node:test";
import { columnScope, formulaFields, specimenColumns } from "../src/batch-column-options.ts";
import { displayTableCell } from "../src/report-tables.ts";
import { tableData, type BatchSource, type BatchSample } from "../src/batch-data.ts";
import { fieldId, type ChannelField } from "../src/batch-statistics.ts";
import { formulaText, type Formula } from "../src/batch-formula.ts";

const sample = (id:string, name:string, gate:string, channel:string, count:number): BatchSample => ({
  id, name, specimenId:"A", group:"Alpha", events:count, plate:"", well:"", time:"",
  populations:[{id:"",name:"",count,parentId:null,reason:null,measurements:[]},
    {id:"g"+id,name:gate,count,parentId:null,reason:null,measurements:[
      { parameter:channel, plot:"", axis:"", median:count/2, mean:count/2 }
    ]}]
});
const source:BatchSource = { id:"demo", saved:false, samples:[
  sample("1","Second","P","X",12), sample("2","First","P","Y",25), sample("3","Third","Q","X",35)
]};
const l = (en:string) => en;

test("Specimen picks follow sample, population, statistic and channel order and ignore missing options", () => {
  const columns = specimenColumns(source, ["First","Missing","Second","First","Third"], ["P","Q"], ["count","median"], ["X","Y"]);
  assert.deepEqual(columns.map(f=>[f.sampleName,f.gate,f.metric,f.parameter]),[
    ["Second","P","count",""], ["Second","P","median","X"],
    ["First","P","count",""], ["First","P","median","Y"],
    ["Third","Q","count",""], ["Third","Q","median","X"]
  ]);
  assert.deepEqual(specimenColumns(source,[],["P"],["count"],[]),[]);
});

test("Choosing All with individual tubes preserves both the specimen mean and unrounded named values", () => {
  const fields = specimenColumns(source, ["First","","Second"], [""], ["count"], []);
  const { rows } = tableData({source,l,fields}, "specimens", "count");
  assert.deepEqual(fields.map(f=>f.sampleName),["","Second","First"]);
  assert.deepEqual(fields.map(f=>rows[0].cells[fieldId(f)]),[12/3+25/3+35/3,12,25]);
  const duplicate = {...source,samples:[...source.samples,sample("4","First","P","Y",80)]};
  const changed = tableData({source:duplicate,l,fields}, "specimens", "count");
  assert.equal(changed.rows[0].cells[fieldId(fields[2])],null);
});

test("Bound the entire sample product to one overflow sentinel and deduplicate draft fields", () => {
  const samples = Array.from({length:100},(_,i)=>sample(String(i),String(i),"P","X",10));
  const names=samples.map(s=>s.name);
  const fields=specimenColumns({...source,samples},names,["P"],["mean","median"],["X"]);
  assert.equal(fields.length,65);
  assert.equal(fields[64].sampleName,"32");
  const a: ChannelField = {gate:"P",parameter:"",metric:"count"};
  assert.deepEqual(formulaFields([a,fields[0]],[fields[1],a]),[a,fields[0],fields[1]]);
});

test("Draft identity follows table, specimen, population and channel identities, not asynchronous measurements", () => {
  const key=columnScope(source,"specimens");
  assert.notEqual(columnScope(source,"samples"),key);
  const updated=structuredClone(source);
  updated.samples[0].populations[1].measurements[0].median=500;
  assert.equal(columnScope(updated,"specimens"),key);
  for (const change of [
    (s:BatchSample)=>s.id="changed",
    (s:BatchSample)=>s.specimenId="B",
    (s:BatchSample)=>s.channelLabels=new Map([["X","Marker 2"]]),
    (s:BatchSample)=>s.name="Other",
    (s:BatchSample)=>s.populations[1].name="Q",
    (s:BatchSample)=>s.populations[1].measurements[0].parameter="Z",
  ]) {
    const next=structuredClone(source);
    change(next.samples[0]);
    assert.notEqual(columnScope(next,"specimens"),key);
  }
});

test("Text formulas preserve tiny nonzero values across preview and shared report cells, never raw export rounding", () => {
  const text: Formula={id:"formula1",name:"Tiny",expression:"[events] / 100000000000",format:"text",decimals:2,grouping:false};
  const column={id:text.id,name:text.name,formula:text};
  for(const [n,expected] of [[4.6e-8,"4.6×10⁻⁸"],[-1e-9,"-10⁻⁹"],[0,"0"],[42.1234567,"42.123457"],[1e-6,"0.000001"]] as const){
    assert.equal(formulaText(n,text),expected);
    assert.equal(displayTableCell(String(n),column,2),expected);
  }
  assert.equal(formulaText(0.00000001,{...text,format:"number",decimals:3}),"0.000");
  assert.equal(formulaText(0.00000001,{...text,format:"percent",decimals:2}),"0.00%");
  assert.equal(formulaText(1234.567,{...text,format:"number",decimals:2,grouping:true}),"1,234.57");
  assert.equal(formulaText(null,text),"—");
  const { rows } = tableData({ source,l }, "samples", "count", [text]);
  assert.equal(rows[0].cells.formula1,String(12/100000000000));
});
