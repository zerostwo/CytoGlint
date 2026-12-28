#!/usr/bin/env python3
"""Independent copied Remove same-open master-order discriminator.

Reuses authored SQLite/NRBF primitives; no vendor bytes or production solver.
Every control has null raw acquisition QC. Local reference QC differs by
setup row, while background-only SC10 and unselected SC11 provide independent
Height/Area fallback frames. The Rust integration adds C with gains100 and
null raw QC. SC7 uses instrument display B100 while SC11 uses UV100.
SC8 Area QC [23,29,31] distinguishes preserved master order from a fresh sort.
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

def instrument_display(graph):
    graph.fields['_cytometerInfo'].fields['_defaultFLChannelConfig']=Object('NovoCyte.ExpClass.FLChannelConfig',
        _list=models.list_of([Object('NovoCyte.ExpClass.FLChannel',_id=Primitive(8,i),_name=name)
            for i,name in [(1,'UV100'),(2,'U200'),(3,'B300')]],'NovoCyte.ExpClass.FLChannel'))

def generate():
    out=ROOT/'fixtures/ncf-copied-source-remove'
    out.mkdir(parents=True,exist_ok=True)
    name='same-open-order'
    gains,qc,max_power,percentage=[200.,50.,150.],{'height':[1.,2.,5.],'area':[2.,5.,3.]},143.,.75
    value = af.recipe(False)
    spill = af.identity(6);spill[0][2]=.2;spill[3][5]=.25
    samples=[]
    for sc,label,owned in [(7,'X control',['X']),(8,'Y control',['Y']),
                            (9,af.AF_OWNER,['AF']),(10,af.NEGATIVE_OWNER,[]),(11,'Alternate X',['X'])]:
        sample,_=af.wire_sample(sc,label,value,NAMES,owned)
        graph=sample['graph']; graph.fields['_qcGainCoefInfo']=None
        instrument_display(graph)
        if sc==7:
            graph.fields['_cytometerInfo'].fields['_defaultFLChannelConfig'].fields['_list'].fields['_items'][0].fields['_name']='B100'
        graph.fields['_SampleOrder']=Primitive(8,20-sc)
        comp=graph.fields['_compensation']
        comp.fields['_controlCompMatrix']=None;comp.fields['_controlAutoCalCompMatrix']=None
        for key in ['_refSpectras','_controlRefSpectras']: source_qc(comp.fields[key])
        local_refs=comp.fields['_controlRefSpectras']
        for pulse,suffix in [('height','-H'),('area','-A')]:
            refs=local_refs.fields['_'+pulse+'RefSpectra']
            if sc==8 and pulse=='area':
                refs.fields['_channelParaQcGainCoefs']=metadata.dictionary(dict(zip([c+suffix for c in af.CHANNELS],[23.,29.,31.])))
            if sc in (9,10,11):
                values=None if sc==9 else (([5.,7.,11.] if pulse=='height' else None) if sc==10 else (None if pulse=='height' else [13.,17.,19.]))
                refs.fields['_channelParaQcGainCoefs']=None if values is None else metadata.dictionary(dict(zip([c+suffix for c in af.CHANNELS],values)))
            for bg in refs.fields['_backgroundSpectra'].fields['_items']:
                if isinstance(bg,Object):
                    values=({'height':[31.,37.,41.],'area':[43.,47.,53.]} if sc==9 else {'height':[11.,13.,17.],'area':[19.,23.,29.]})[pulse]
                    # RefSpectrum background vector field follows independent writer.
                    bg.fields['_spectrum']=af.spectral.doubles(values)
        comp.fields['_compMatrixForUnmixed']=models.matrix(NAMES,spill)[0]
        local=spill if sc==9 else af.identity(6)
        comp.fields['_controlCompMatrixForUnmixed']=models.matrix(NAMES,local)[0]
        samples.append(sample)
    ordinary=models.compensation(models.matrix(af.DETECTORS,af.identity(6))[0],link=False)
    target,_=af.wire_sample(21,'Independent recipient',value,NAMES,[])
    graph=target['graph'];graph.fields['_compensation']=copy.deepcopy(ordinary)
    instrument_display(graph)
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
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',2),_useAsSource=Primitive(1,sc==9)))
    setup.append(af.controls.control_row(1,0,'AF-H',3,
        _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',3),
        _fluorochrome=metadata.fluorochrome('AF',af=True,owner=af.AF_OWNER),_dyeParameter='AF-H',
        _posSampleID=Primitive(8,9),_posGateName='All',_negSampleID=Primitive(8,0),_negGateName=None))
    setup.append(af.controls.control_row(2,11,'X-H',1,_fluorochrome=metadata.fluorochrome('X'),_dyeParameter='X-H',_useAsSource=Primitive(1,False),_useAsCompensationSource=Primitive(1,False)))
    # Serialized setup order deliberately differs from SampleOrder and output order.
    setup=[setup[i] for i in [3,5,0,2,1,4]]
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
    manifest=dict(origin='Independent SQLite/NRBF authoring; no vendor artifacts or production solver oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        writer_dependencies={Path(m.__file__).name:events.sha(Path(m.__file__).read_bytes()) for m in (acq,af,events,models,metadata,acquisition,af.spectral,af.groups,af.controls,af.live)},
        fixture_sha256=events.sha(path.read_bytes()), source_sc_id=9, original_x_sc_id=7,
        alternate_x_sc_id=11, recipient_sc_id=21, accepted_qc=SOURCE_QC,
        recipient_qc=qc,recipient_gains=gains, source_records=records,
        instrument_channel_displays={'default':{'1':'UV100','2':'U200','3':'B300'},'SC7':{'1':'B100','2':'U200','3':'B300'}},native_editor_control_order=[10,9,11,7,8],serialized_setup_sc_ids=[10,11,7,9,8,0],sample_order={str(sc):20-sc for sc in [7,8,9,10,11]},
        local_source_qc={'10':{'height':[5.,7.,11.],'area':None},'11':{'height':None,'area':[13.,17.,19.]},'7':SOURCE_QC,'8':{'height':[2.,3.,4.],'area':[23.,29.,31.]},'9':{'height':None,'area':None}},
        local_backgrounds={'9':{'height':[31.,37.,41.],'area':[43.,47.,53.]},'10':{'height':[11.,13.,17.],'area':[19.,23.,29.]}},
        saved_aggregate_backgrounds={'9':{'height':[2.,3.,5.],'area':[4.,6.,8.]},'10':{'height':[5.,6.,8.],'area':[7.,9.,11.]}},
        expected_load_backgrounds={'9':{'height':[31.,37.,41.],'area':[43.,47.,53.]},'10':{'height':[5.,6.,8.],'area':[7.,9.,11.]}},
        unselected_sc_ids=[10,11],
        limitations=['Synthetic saved-state input, not native runtime or instrument parity',
            'Serialized setup and sample order are raw evidence; final native setup order requires separate source proof',
            'No refitting or gate derivation'])
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2,sort_keys=True)+'\n')
    (out/'README.md').write_text('# Copied source Remove order fixture\n\nIndependent SQLite/NRBF input, no vendor bytes or production solver.\nDerived from authored split-QC fixture. SC7 full instrument maps BL1 to B100;\nSC11 maps BL1 to UV100; Y maps BL2 to U200. SC8 Area QC is [23,29,31].\nInitial master order is SC10,SC9,SC11,SC7,SC8. Removing SC11 then SC10\nin one editor opening must preserve SC9,SC7,SC8 and choose SC7 Area QC.\nA fresh opening sorts Y before X and chooses SC8 Area QC after removing SC9.\nThe instrument display changes do not rename acquired detector axes.\nSee manifest for exact authored fields and hashes. Static evidence only.\n')

if __name__=='__main__': generate()
