import { test } from "node:test";
import assert from "node:assert/strict";
import {documentName, prependDocuments, recentName, type RecentDocument} from "../src/recent-documents.ts";

const input=(name:string):RecentDocument=>({kind:"fcs",file:new File(["mock"],name,{lastModified:123})});
test("recent files keep selection order, evict at ten and promote reopened handles",()=>{
 const list=Array.from({length:13},(_,i)=>input(i+".fcs"));
 const first=prependDocuments([],list);
 assert.deepEqual(first,list.slice(0,10));
 assert.deepEqual(prependDocuments(first,[first[9]]),[first[9],...first.slice(0,9)]);
 assert.deepEqual(first,list.slice(0,10));
});
test("identical names and metadata never substitute another selected file",()=>{
 const a=input("same.fcs"),b=input("same.fcs");
 const list=prependDocuments([a],[b,a,b]);
 assert.equal(list[0],b);assert.equal(list[1],a);assert.equal(list.length,2);
 assert.equal(recentName(a,1),"#1 · same.fcs");
 assert.equal(recentName(input("x".repeat(200)+"_003.fcs"),0).endsWith("_003.fcs"),true);
});
test("browser versions are keyed by id and digest; paths never form the displayed label",()=>{
 const revision=(sha:string):RecentDocument=>({kind:"revision",version:{id:"id",name:"V1",stamp:0,sources:[],sha,size:20}});
 const a=revision("a"),b=revision("b"),c=revision("a");
 const list=prependDocuments([b,a],[c]);
 assert.equal(list.length,2);assert.equal(list[0],c);assert.equal(list[1],b);
 const entry={id:"f",path:"folder/sample.fcs",version:"1",folder:"folder",size:90,modified:"",online:1,digest:"a",samples:[],cached:false};
 const item:RecentDocument={kind:"library",entry,tube:{id:"fcs",events:100}};
 assert.equal(documentName(item),"sample.fcs");
 const changed={...item,entry:{...entry,digest:"b"}};
 assert.deepEqual(prependDocuments([item],[changed]),[changed]);
});
