#!/usr/bin/env python3
"""Independent copied multi-donor positive-QC discriminator.

Reuses authored SQLite/NRBF primitives; no vendor bytes or production solver.
Source SC9 and alternative SC11 have QC H=[2,3,4], A=[4,3,2]. Recipient
SC21 uses gains=[200,50,150], QC H=[1,2,5], A=[2,5,3]. The Rust integration
adds a recipient C at gains100 with null QC and uses an analytic inverse.
"""
import copy
import importlib.util
import json
import sqlite3
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('acq', ROOT/'scripts/generate-ncf-native-acquisition-fixtures.py')
acq=importlib.util.module_from_spec(spec);spec.loader.exec_module(acq)
af=acq.af
events,models,metadata,acquisition=af.events,af.models,af.metadata,af.acquisition
Object,Primitive=events.Object,events.Primitive
NAMES=acq.NAMES
SOURCE_QC=acq.SOURCE_QC
source_qc,qc_wire=acq.source_qc,acq.qc_wire

def generate():
    out=ROOT/'fixtures/ncf-copied-multi-donor'
    out.mkdir(parents=True,exist_ok=True)
    name='positive-qc'
    gains,qc,max_power,percentage=[200.,50.,150.],{'height':[1.,2.,5.],'area':[2.,5.,3.]},143.,.75
    value = af.recipe(False)
    spill = af.identity(6);spill[0][2]=.2;spill[3][5]=.25
    samples=[]
    for sc,label,owned in [(7,'X control',['X']),(8,'Y control',['Y']),
                            (9,af.AF_OWNER,['AF']),(10,af.NEGATIVE_OWNER,[]),(11,'Alternate X',['X'])]:
        sample,_=af.wire_sample(sc,label,value,NAMES,owned)
        graph=sample['graph']; graph.fields['_qcGainCoefInfo']=qc_wire(SOURCE_QC)
        comp=graph.fields['_compensation']
        comp.fields['_controlCompMatrix']=None;comp.fields['_controlAutoCalCompMatrix']=None
        for key in ['_refSpectras','_controlRefSpectras']: source_qc(comp.fields[key])
        comp.fields['_compMatrixForUnmixed']=models.matrix(NAMES,spill)[0]
        local=spill if sc==9 else af.identity(6)
        comp.fields['_controlCompMatrixForUnmixed']=models.matrix(NAMES,local)[0]
        samples.append(sample)
    ordinary=models.compensation(models.matrix(af.DETECTORS,af.identity(6))[0],link=False)
    target,_=af.wire_sample(21,'Independent recipient',value,NAMES,[])
    graph=target['graph'];graph.fields['_compensation']=copy.deepcopy(ordinary)
    graph.fields['_dyeParameters']=Object('NovoCyte.ExpClass.Parameters',**{'List`1+_items':[],'List`1+_size':Primitive(8,0)})
    graph.fields['_dyeFlChannelConfig']=None;graph.fields['_fluorochromes']=None
    for row,gain in zip(graph.fields['_flChannelConfig'].fields['_list'].fields['_items'],gains):
        if isinstance(row,Object):row.fields['_pmtGain']=Primitive(11,gain)
    graph.fields['_qcGainCoefInfo']=qc_wire(qc)
    graph.fields['_laserPowerSettings']=Object('NovoCyte.ExpClass.LaserPowerSettings',**{
        'List`1+_items':[acquisition.laser(1,max_power,percentage)],'List`1+_size':Primitive(8,1)})
    samples.append(target)
    setup=[af.controls.control_row(1,7,'X-H',1,_fluorochrome=metadata.fluorochrome('X'),_dyeParameter='X-H'),
           af.controls.control_row(1,8,'Y-H',2,_fluorochrome=metadata.fluorochrome('Y'),_dyeParameter='Y-H')]
    for sc in [9,10]:setup.append(af.controls.control_row(1,sc,None,0,
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',2),_useAsSource=Primitive(1,True)))
    setup.append(af.controls.control_row(1,0,'AF-H',3,
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',3),
        _fluorochrome=metadata.fluorochrome('AF',af=True,owner=af.AF_OWNER),_dyeParameter='AF-H',
        _posSampleID=Primitive(8,9),_posGateName='All',_negSampleID=Primitive(8,0),_negGateName=None))
    setup.append(af.controls.control_row(2,11,'X-H',1,_fluorochrome=metadata.fluorochrome('X'),_dyeParameter='X-H',_useAsSource=Primitive(1,False),_useAsCompensationSource=Primitive(1,False)))
    owner_value=copy.deepcopy(value)
    for pulse in ['height','area']:owner_value[pulse]['dyes'].sort(key=lambda d:not d['af'])
    ownercomp=af.comp(owner_value,NAMES);source_qc(ownercomp.fields['_refSpectras'])
    ownercomp.fields['_compMatrixForUnmixed']=models.matrix(NAMES,spill)[0]
    root,_,owner,_=af.groups.tree(ownercomp,ordinary)
    owner.fields.update(_controlType=events.enum('NovoCyte.ExpClass.Specimen+ControlType_e',3),
        _flagControlSampleWithAllDyes=Primitive(1,True),_flagAreaControl=Primitive(1,True),
        _flagManualUpdateCompensationMode=Primitive(1,False),_flagUseBackgroundWhenSpectralUnmixNoAF=Primitive(1,True),
        _flagUseBackgroundWhenDyeCompensation=Primitive(1,False),_compSetup=af.controls.setup(setup))
    path=out/(name+'.ncf');records=events.create(path,samples)
    document=events.Writer().encode(Object('NovoCyte.ExpClass.ExpGraph',_rootSampleGroup=root))
    with sqlite3.connect(path) as db:
        db.execute('ALTER TABLE SampleConfig ADD COLUMN GroupID INTEGER')
        db.execute('UPDATE SampleConfig SET GroupID=CASE WHEN SC_ID=21 THEN 102 ELSE 101 END')
        db.execute('CREATE TABLE ExpDoc(FldOrder INTEGER,FldValue BLOB)')
        db.execute('INSERT INTO ExpDoc VALUES(0,?)',(document,))
        assert db.execute('PRAGMA integrity_check').fetchone()==('ok',)
    manifest=dict(origin='Independent SQLite/NRBF authoring, no vendor artifact bytes',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name:events.sha(Path(m.__file__).read_bytes()) for m in (acq,af,events,models,metadata,acquisition,af.spectral,af.groups,af.controls,af.live)},
        fixture_sha256=events.sha(path.read_bytes()), source_sc_id=9, original_x_sc_id=7,
        alternate_x_sc_id=11, recipient_sc_id=21, source_qc=SOURCE_QC,
        recipient_qc=qc,recipient_gains=gains, source_records=records,
        limitations=['Synthetic static contract, no native Windows or real instrument validation',
            'Same source QC across donors; not a mixed-QC setup-order oracle',
            'All populations are saved references; no fitting or gate derivation'],
        formula='AF=(d3-x*d1-y*d2)/(1-x*a-y*b); X=d1-a*AF; Y=d2-b*AF; round f32; X-=residual*AF')
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+'\n')
    (out/'README.md').write_text('# Copied multi-donor positive-QC fixture\n\nIndependent source-bound NCF with SC7 original X (H=.2,A=.25), SC11\nalternative X (H=.4,A=.45), SC8 Y, SC9 AF and SC10 background.\nSC21 is an ordinary recipient with different gains and positive QC.\nThe integration imports another raw FCS recipient with gains100 and null QC.\nAccepted A→B→C retains QC history, while source-editor Apply commits\noriginal donor alternatives. Output disable/re-enable must not commit them.\nThe test supplies an analytic event oracle; this is not native runtime parity.\n')

if __name__=='__main__': generate()
