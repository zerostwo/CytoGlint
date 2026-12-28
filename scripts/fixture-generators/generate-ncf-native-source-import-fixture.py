#!/usr/bin/env python3
"""Independent coherent acquired A10 target for source-import lifecycle tests.

Keeps the earlier deliberately inconsistent kind2/raw-linear fixture unchanged.
Only SC21's instrument is a separately authored type5/firmware5.2.0 instrument;
its saved linear gains, acquisition layout, QC and raw event words are unchanged.
"""
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('carrier',ROOT/'scripts/generate-ncf-native-import-carrier-fixture.py')
carrier=importlib.util.module_from_spec(spec);spec.loader.exec_module(carrier)
inventory=carrier.inventory
events=carrier.events

def create(path,samples):
    for sample in samples:
        sc=sample['sc_id']
        graph=sample['graph']
        if sc==21:
            display=graph.fields['_cytometerInfo'].fields['_defaultFLChannelConfig']
            instrument=inventory.acquisition.instrument('a10','5.2.0')
            instrument.fields['_defaultFLChannelConfig']=display
            instrument.fields['_configName']='authored-coherent-SC21'
            instrument.fields['_systemInformation'][3]='authored-linear-A10-target'
            graph.fields['_cytometerInfo']=instrument
    return carrier.original_create(path,samples)

def main():
    out=ROOT/'fixtures/ncf-native-source-import';out.mkdir(parents=True,exist_ok=True)
    events.create=create
    with tempfile.TemporaryDirectory() as staging:
        inventory.ROOT=Path(staging);inventory.generate()
        shutil.copyfile(Path(staging)/'fixtures/ncf-copied-setup-inventory/split-qc-independent-backgrounds.ncf',out/'coherent-linear-target.ncf')
    manifest={'origin':'Independent Python SQLite/NRBF writers; no vendor bytes or production solver','generator_sha256':events.sha(Path(__file__).read_bytes()),'sha256':events.sha((out/'coherent-linear-target.ncf').read_bytes()),'target':{'sc_id':21,'instrument_type':5,'firmware':'5.2.0','config':'authored-coherent-SC21','linear_gain':True,'gains':{'BL1':200.,'BL2':50.,'BL3':150.},'qc_height':[1.,2.,5.],'qc_area':[2.,5.,3.]},'oracle':'After removing every old source and importing unit basis P/Q/R on BL1/2/3 independently for H/A, accepted matrix is identity in each family; each output event equals its own original detector event. Raw event IEEE words never change.','limitations':['Authored fixture validation, not vendor runtime parity']}
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+'\n')
if __name__=='__main__':main()
