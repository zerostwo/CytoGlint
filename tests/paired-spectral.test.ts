import assert from 'node:assert/strict';
import test from 'node:test';
import {duplicatePairedControl,oppositeSource,pairedBases,sameSpectralBasis,updatePairedControl} from '../src/paired-spectral.ts';
import type {ReferenceControl} from '../src/reference-types';

const control=(name:string):ReferenceControl=>({source:{name,label:name,range:10000},sample_id:'donor',positive_gate_id:'positive',negative:{sample_id:'negative',gate_id:'unstained'},normalization:{mode:'detector',detector:'FL1-H'},quality_channel:'FL1-H'});

test('pair duplication deep-copies actual populations and starts independently selected normalization',()=>{
 const original=control(' Dye-H '),before=structuredClone(original),copy=duplicatePairedControl(original);
 assert.equal(copy.source.name,'Dye-A');
 assert.deepEqual(copy.negative,original.negative);
 assert.equal(copy.sample_id,original.sample_id);
 assert.equal(copy.positive_gate_id,original.positive_gate_id);
 assert.deepEqual(copy.normalization,{mode:'data_peak'});
 copy.negative.gate_id='another';
 assert.deepEqual(original,before);
 assert.equal(oppositeSource('Dye-A'),'Dye-H');
 assert.equal(oppositeSource('Dye'),null);
 assert.throws(()=>duplicatePairedControl(control('Dye')));
});

test('editing paired populations is immutable, bidirectional and leaves unrelated sources and normalization untouched',()=>{
 const rows=[control('Dye-H'),{...control('Dye-A'),normalization:{mode:'detector' as const,detector:'FL2-A'}},control('Other-H')];
 const before=structuredClone(rows);
 const changed=updatePairedControl(rows,1,{sample_id:'new donor',positive_gate_id:'',negative:{sample_id:'new donor',gate_id:''},quality_channel:undefined},true);
 assert.equal(changed[0].sample_id,'new donor');
 assert.equal(changed[0].positive_gate_id,'');
 assert.equal(changed[0].quality_channel,undefined);
 assert.deepEqual(changed[0].normalization,rows[0].normalization);
 assert.deepEqual(changed[1].normalization,rows[1].normalization);
 assert.equal(changed[2],rows[2]);
 assert.deepEqual(rows,before);
 const normalized=updatePairedControl(rows,0,{normalization:{mode:'data_peak'}},true);
 assert.deepEqual(normalized[1].normalization,rows[1].normalization);
 const unpaired=updatePairedControl(rows,0,{positive_gate_id:'new gate'},false);
 assert.equal(unpaired[1],rows[1]);
});

test('manual partition positions follow interleaved detector/source orders and prevent cross-family residuals',()=>{
 const groups=pairedBases(['FL1-A','FL1-H','FL2-H','FL2-A'],['B-H','A-A','A-H']);
 assert.deepEqual(groups,[{basis:'height',detector_indices:[1,2],source_indices:[0,2]},{basis:'area',detector_indices:[0,3],source_indices:[1]}]);
 assert.equal(sameSpectralBasis(groups,0,2),true);
 assert.equal(sameSpectralBasis(groups,0,1),false);
 assert.equal(sameSpectralBasis(groups,1,2),false);
 assert.equal(sameSpectralBasis(undefined,0,1),true);
 assert.throws(()=>pairedBases(['FL1'],['A-H']));
 assert.throws(()=>pairedBases(['FL1-H','FL1-A'],['A-H','B-H']));
 assert.deepEqual(pairedBases(['FL1-H','FL1-A'],['A-H']),[{basis:'height',detector_indices:[0],source_indices:[0]},{basis:'area',detector_indices:[1],source_indices:[]}]);
});
