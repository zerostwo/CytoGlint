import assert from "node:assert/strict";
import {test} from "node:test";
import {lastMonth, localStamp, parseLog, logResults, logCsv, maxLogBytes, logSheet} from "../src/audit-log.ts";
const parse = (s:string)=>parseLog(new TextEncoder().encode(s),"system");
const base = "ID,Batch,Time,Software,User Group,User,Category,Action,Description,Rank,Reason\r\n";
const row = '00012,0011,2024-02-29 23:59:59.102,Test,T1,Lee,Login,Log in,"check ""1"",\r\nok",Information,说明\r\n';
const raw = base + row + row + '9223372036854775807,0012,2024/3/1 0:00:00,Test,T2,,Sample,New sample,1,Warning,=1+1\r\n';
const table = parse(raw);
const all = {search:"",from:"",to:"",selected:{}};
test("Log reader keeps duplicate events, source timestamps, multiline quotes and IDs exactly",()=>{
  assert.equal(table.lines.length,3);
  assert.deepEqual(table.lines[1],table.lines[0]);
  assert.equal(table.lines[0].cells[8],'check "1",\r\nok');
  assert.equal(table.lines[2].cells[0],"9223372036854775807");
  assert.equal(table.lines[2].cells[2],"2024/3/1 0:00:00");
  assert.equal(table.lines[2].stamp,"2024-03-01 00:00:00.000000000");
  assert.equal(table.index.rank,9);
  assert.equal(table.index.group,4);
});
test("Filter imported audit including last day, blank users, group, rank, action, category and hidden fields",()=>{
  const found = logResults(table,{from:"2024-02-29",to:"2024-02-29",search:"说明",selected:{
    user:"Lee",group:"T1",category:"Login",action:"Log in",rank:"Information"}},2,true);
  assert.deepEqual(found,table.lines.slice(0,2));
  assert.deepEqual(logResults(table,{...all,selected:{user:""}},2,false),[table.lines[2]]);
  assert.deepEqual(logResults(table,{...all,selected:{category:"Sample",group:"T1"}},2,false),[]);
  assert.deepEqual(logResults(table,{...all,search:"Log IN"},2,true),found);
  assert.deepEqual(logResults(table,all,2,true),[table.lines[2],...found]);
  assert.deepEqual(logResults(table,all,0,false),table.lines);
});
test("Export protects formulas, preserves field order, and does not modify the log",()=>{
  const values=logResults(table,{...all,selected:{rank:"Warning"}},2,true);
  assert.equal(logCsv(table,values,[0,10]),'\uFEFF"ID","Reason"\r\n"9223372036854775807","\'=1+1"\r\n');
  assert.equal(values[0].cells[10],"=1+1");
  for(const c of ["＝5"," \t+6","-4","@name"]) {
    const t=parse("Time,Action,"+c+"\n2022-01-01 00:00,Save,"+c);
    assert.equal(logCsv(t,t.lines,[2]),'\uFEFF"\''+c+'"\r\n"\''+c+'"\r\n');
  }
});
test("Recognize localized headers and UTF16 TSV with an extra column without inventing fields",()=>{
  const t=parseLog(Buffer.from("\uFEFF操作\t时间\t用户组\t类别\t用户名\t附加项\n重命名\t2024-02-29 00:00\t甲组\t文件\t甲\t12","utf16le"),"file");
  assert.equal(t.index.rank,undefined);
  assert.equal(t.index.user,4);
  assert.equal(t.index.group,2);
  assert.equal(t.lines[0].cells[5],"12");
  assert.deepEqual(parse("Time;Action;Description\r2024-03-20 10:00;OK;\";test\"").lines[0].cells.slice(1),["OK",";test"]);
});
test("A malformed row fails the whole import with no partial export",()=>{
  for(const input of [base+row+"x",base+row+'a,"x',raw.replace("T1","\"T\"1"),base.replace("Rank","Time"),base.replace("Rank","用户组"),base.replace("Action",""),raw.replace("Test","T\0"),raw.replace("Test","x".repeat(32769))])assert.throws(()=>parse(input));
  for (const d of ["2023-02-29 10:00:00","2024-02-29 24:00:00","3/1/2024 0:00","2023-01-01 00:00Z",""]) {
    assert.throws(()=>parse(raw.replace("2024/3/1 0:00:00",d)),/time/);
  }
  assert.throws(()=>parseLog(new Uint8Array([255,127]),"system"),/read/);
  assert.throws(()=>parseLog(new Uint8Array(maxLogBytes+1),"system"),/limit/);
  assert.throws(()=>logSheet("file",["Time","Action"],Array(50001).fill([])),/limit/);
});
test("Calendar month boundaries and browser history retain the local source clock",()=>{
  assert.deepEqual(lastMonth(new Date(2024,2,31)),{from:"2024-02-29",to:"2024-03-31"});
  assert.deepEqual(lastMonth(new Date(2025,0,1)),{from:"2024-12-01",to:"2025-01-01"});
  const time = localStamp(new Date(2025,0,2,0,1,2,3).getTime());
  assert.equal(time,"2025-01-02 00:01:02.003");
  const t=logSheet("local",["时间","状态","操作"],[[time,"未确认","重命名"]]);
  assert.deepEqual(logResults(t,{...all,selected:{status:"未确认"}},0,false),t.lines);
  assert.equal(t.index.user,undefined);
});
