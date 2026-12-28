import assert from 'node:assert/strict';
import test from 'node:test';
import {qcCsvParts,qcReasonAt} from '../src/smart-qc-export.ts';

test('QC exports every original ordinal, keeps good events and overlapping reason bits',()=>{
 const report={events:6,reason_ranges:[[1,3,5],[4,5,10]] as [number,number,number][]};
 assert.deepEqual(Array.from({length:6},(_,i)=>qcReasonAt(report,i)),[0,5,5,0,10,0]);
 assert.equal(qcCsvParts(report).join(''),
  'event_index_0based,qc_mask,qc_reason,nonfinite,detector_upper_range,signal_window,time_rate\r\n'+
  '0,1,0,0,0,0,0\r\n1,0,5,1,0,1,0\r\n2,0,5,1,0,1,0\r\n3,1,0,0,0,0,0\r\n4,0,10,0,1,0,1\r\n5,1,0,0,0,0,0\r\n');
 assert.throws(()=>qcReasonAt(report,6));
 assert.throws(()=>qcReasonAt(report,0.5));
});

test('QC chunk boundaries preserve ordinals and reject corrupt ranges',()=>{
 const report={events:4097,reason_ranges:[[4095,4097,8]] as [number,number,number][]};
 const rows=qcCsvParts(report).join('').trim().split('\r\n');
 assert.equal(rows.length,4098);
 assert.equal(rows[4096],'4095,0,8,0,0,0,1');
 assert.equal(rows[4097],'4096,0,8,0,0,0,1');
 for(const reason_ranges of [[[2,4,1],[3,5,2]],[[0,8,1]],[[1,2,16]],[[1,1,1]]]) {
  assert.throws(()=>qcCsvParts({events:6,reason_ranges:reason_ranges as [number,number,number][]}));
 }
});
