import test from "node:test";
import assert from "node:assert/strict";
import {fileShortcut, gateToolForCode, shortcutAria, studioShortcut, type StudioKey} from "../src/studio-shortcuts.ts";

const ctrl = (code:string, extra:Partial<StudioKey>={}) => studioShortcut({
  code, ctrlKey:true, altKey:false, shiftKey:false, metaKey:false,
  isComposing:false, defaultPrevented:false, ...extra,
});

test("gate tools use physical keys and respect histogram dimensions",()=>{
  const codes=["R","P","E","J","Q","H","B","L","Digit1","r",""];
  assert.deepEqual(codes.map(k=>gateToolForCode("Key"+k,false)),[
    "rectangle","polygon","ellipse","freehand","quadrant","range","bi-range",
    undefined,undefined,undefined,undefined
  ]);
  assert.deepEqual(codes.flatMap(k=>gateToolForCode("Key"+k,true)??[]),["range","bi-range"]);
});
test("bare typing, already handled events, IME and AltGr stay with the editor",()=>{
  for(const flags of [{ctrlKey:false},{isComposing:true},{defaultPrevented:true},
     {altKey:true},{metaKey:true},{shiftKey:true}]){
    assert.equal(ctrl("KeyQ",flags),undefined);
  }
  assert.equal(ctrl("KeyQX"),undefined);
  assert.equal(ctrl("Numpad3"),undefined);
});
test("toolbar keys include sample steps, plot creation, conversion and QC",()=>{
  assert.equal(ctrl("BracketLeft"),"Ctrl [");
  assert.equal(ctrl("BracketRight"),"Ctrl ]");
  for(let i=1;i<=6;i++){
    assert.equal(ctrl("Digit"+i),"Ctrl "+i);
    assert.equal(ctrl("Digit"+i,{ctrlKey:false,altKey:true}),"Alt "+i);
  }
  assert.equal(ctrl("KeyJ",{ctrlKey:false,altKey:true}),"Alt J");
  assert.equal(ctrl("KeyJ",{ctrlKey:false,altKey:true,shiftKey:true}),"Alt Shift J");
  assert.equal(shortcutAria("Alt Shift J"),"Alt+Shift+J");
});
test("native command aliases are limited to copy, paste, undo and redo",()=>{
  for(const metaKey of [true,false]){
    const flags={ctrlKey:!metaKey,metaKey};
    for(const k of ["Z","C","V","Y"])assert.equal(ctrl("Key"+k,flags),"Ctrl "+k);
    assert.equal(ctrl("KeyZ",{...flags,shiftKey:true}),"Ctrl Y");
    assert.equal(ctrl("KeyC",{...flags,shiftKey:true}),undefined);
  }
  assert.equal(ctrl("KeyR",{ctrlKey:false,metaKey:true}),undefined);
  assert.equal(shortcutAria("Ctrl C"),"Control+C Meta+C");
  assert.equal(shortcutAria("Ctrl Y"),"Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z");
  assert.equal(shortcutAria(undefined),undefined);
});

test("File commands require one modifier and no text composition",()=>{
  const ctrl={key:"o",ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,isComposing:false,defaultPrevented:false};
  for(const key of ["n","O","g","S"]){
    const letter=key.toUpperCase();
    assert.equal(fileShortcut({...ctrl,key}),"Ctrl "+letter);
    assert.equal(fileShortcut({...ctrl,key,metaKey:true,ctrlKey:false}),"Ctrl "+letter);
    assert.equal(shortcutAria("Ctrl "+letter),"Control+"+letter+" Meta+"+letter);
  }
  for(const changes of [{altKey:true},{metaKey:true},{shiftKey:true},{ctrlKey:false},
    {defaultPrevented:true},{key:"F1"},{key:"x"},{isComposing:true}]){
    assert.equal(fileShortcut({...ctrl,...changes}),undefined);
  }
});
