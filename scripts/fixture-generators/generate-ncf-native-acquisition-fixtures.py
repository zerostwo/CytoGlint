#!/usr/bin/env python3
"""Independent ordinary recipient acquisition in a shared NCF container.

The source owner and ordinary recipient have distinct SampleGraph acquisition
records. No source-control membership is manufactured for the recipient.
"""
import copy
import importlib.util
import json
import sqlite3
import sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('af', ROOT/'scripts/generate-ncf-live-af-fixtures.py')
af = importlib.util.module_from_spec(spec)
spec.loader.exec_module(af)
events, models, metadata, acquisition = af.events, af.models, af.metadata, af.acquisition
Object, Primitive = events.Object, events.Primitive
NAMES = ['X-H','Y-H','AF-H','X-A','Y-A','AF-A']
SOURCE_QC = {'height':[2.,3.,4.], 'area':[4.,3.,2.]}


def qc_wire(values):
    rows = [acquisition.qc_row(c+suffix, q) for pulse,suffix in [('height','-H'),('area','-A')]
            for c,q in zip(af.CHANNELS,values.get(pulse) or [])]
    return Object('NovoCyte.ExpClass.QcGainCoefInfo', _qcLotId='Independent source-bound lot',
        _qcGainCoefInfoItems=models.list_of(rows, 'NovoCyte.ExpClass.QcGainCoefInfoItem'))


def source_qc(refs):
    for pulse,suffix in [('height','-H'),('area','-A')]:
        p = refs.fields['_'+pulse+'RefSpectra']
        p.fields['_channelParaQcGainCoefs'] = metadata.dictionary(dict(zip([c+suffix for c in af.CHANNELS],SOURCE_QC[pulse])))
        for row in p.fields['_spectra'].fields['_items']:
            if isinstance(row,Object): row.fields['_flagUseQcGainCoef'] = Primitive(1,True)


def calibrated(recipe, gains, qc):
    value = copy.deepcopy(recipe)
    fallback = qc is None or all(qc.get(p) is None for p in ['height','area'])
    for pulse in ['height','area']:
        new_qc = SOURCE_QC[pulse] if fallback else qc.get(pulse)
        factors = [g/100. for g in gains]
        spectral_factors = [f*n/o for f,n,o in zip(factors,new_qc,SOURCE_QC[pulse])] if new_qc is not None else factors
        for row in value[pulse]['dyes']:
            scaled = [v*f for v,f in zip(row['values'],spectral_factors)]
            norm = scaled[af.CHANNELS.index(row['normalize'])]
            row['values'] = [v/norm for v in scaled]
        for row in value[pulse]['backgrounds']:
            row['values'] = [v*f for v,f in zip(row['values'],factors)]
    return value


def oracle(value, record, spill, disabled=False):
    value = copy.deepcopy(value)
    if disabled: value['disabled'] = ['AF']
    pulses = {p: af.spectral.expected_pulse(value[p],suffix,value,record)
              for p,suffix in [('height','-H'),('area','-A')]}
    names = [n for n in NAMES if not disabled or not n.startswith('AF-')]
    matrix = [[spill[NAMES.index(r)][NAMES.index(c)] for c in names] for r in names]
    return af.groups.residual_oracle(pulses,record,names,matrix)


def generate():
    out = ROOT/'fixtures/ncf-native-acquisition'
    out.mkdir(parents=True,exist_ok=True)
    manifest = dict(origin='Independent SQLite/NRBF authors and Python normal-equation/inverse oracle',
        generator_sha256=events.sha(Path(__file__).read_bytes()),
        limitations=['Synthetic static contract, no native runtime parity',
            'Recipient is a separate ordinary group in the same archive, not a separate UI append import',
            'Marker equality binds replay metadata but is not cryptographic authentication of arbitrary edited JSON'],fixtures={})
    variants = {
        'same-gain-null-qc':([100.,100.,100.],None,143.,.75,False),
        'different-gain-null-qc':([200.,50.,150.],None,143.,.75,False),
        'different-gain-partial-qc':([200.,50.,150.],{'height':[1.,2.,5.],'area':None},143.,.75,False),
        'different-gain-complete-qc':([200.,50.,150.],{'height':[1.,2.,5.],'area':[2.,5.,3.]},143.,.75,False),
        'percent-only':([100.,100.,100.],None,214.5,.5,False),
        'changed-power':([100.,100.,100.],None,143.,.5,False),
        'unknown-gains':([-1.,-1.,-1.],None,143.,.75,True),
    }
    for name,(gains,qc,max_power,percentage,unknown) in variants.items():
        value = af.recipe(False)
        spill = af.identity(6);spill[0][2]=.2;spill[3][5]=.25
        samples=[]
        for sc,label,owned in [(7,'X control',['X']),(8,'Y control',['Y']),
                                (9,af.AF_OWNER,['AF']),(10,af.NEGATIVE_OWNER,[])]:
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
        graph.fields['_qcGainCoefInfo']=None if qc is None else qc_wire(qc)
        graph.fields['_laserPowerSettings']=Object('NovoCyte.ExpClass.LaserPowerSettings',**{
            'List`1+_items':[acquisition.laser(1,max_power,percentage)],'List`1+_size':Primitive(8,1)})
        if unknown:
            # Preserve raw decoder instrument identity; only recipient effective
            # gain evidence is malformed and must remain explicitly Invalid.
            graph.fields['_flChannelConfig'].fields['_list'].fields['_items'][0].fields['_pmtGain']=Primitive(11,float('nan'))
        samples.append(target)
        setup=[af.controls.control_row(1,7,'X-H',1,_fluorochrome=metadata.fluorochrome('X'),_dyeParameter='X-H'),
               af.controls.control_row(1,8,'Y-H',2,_fluorochrome=metadata.fluorochrome('Y'),_dyeParameter='Y-H')]
        for sc in [9,10]:setup.append(af.controls.control_row(1,sc,None,0,
            _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',2),_useAsSource=Primitive(1,True)))
        setup.append(af.controls.control_row(1,0,'AF-H',3,
            _itemType=events.enum('NovoCyte.ExpClass.CompSetupItem+ItemType_e',3),
            _fluorochrome=metadata.fluorochrome('AF',af=True,owner=af.AF_OWNER),_dyeParameter='AF-H',
            _posSampleID=Primitive(8,9),_posGateName='All',_negSampleID=Primitive(8,0),_negGateName=None))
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
        record=next(r for r in records if r['sc_id']==21)
        effective_qc = qc if qc is not None and all(qc.get(p) is not None for p in ['height','area']) else None
        case=dict(sha256=events.sha(path.read_bytes()),recipient_sc_id=21,recipient_name='Independent recipient',
            source_sc_id=9,source_group=101,recipient_group=102,raw_source=record,
            expected_gains=None if unknown else dict(zip(af.CHANNELS,gains)),raw_qc_table=qc,expected_qc=effective_qc,
            expected_laser_powers={'nm488':max_power*percentage},expected_laser_percentages={'nm488':percentage},
            source_qc=SOURCE_QC,saved_residual=spill,expected_copy_status='reject' if unknown else ('unavailable' if name=='changed-power' else 'ready'))
        if case['expected_copy_status']=='unavailable':
            case['expected_unavailable_outputs']=NAMES
        if case['expected_copy_status']=='ready':
            adjusted=calibrated(value,gains,effective_qc)
            case.update(expected_references=adjusted,expected_all=oracle(adjusted,record,spill),
                expected_reference=oracle(adjusted,record,af.identity(6)),
                expected_disabled=oracle(adjusted,record,spill,True))
        manifest['fixtures'][path.name]=case
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2,sort_keys=True,allow_nan=False)+'\n')
    (out/'README.md').write_text('# Independent native acquisition recipients\n\nSeven authored NCF archives contain spectral source controls in group101 and an ordinary recipient SC21 in group102. The recipient has its own gain/QC/laser SampleGraph and no source-control row. Source and recipient raw buffers are retained; source spectra carry nonunit split QC and useQC flags. All expected references and events are independently calculated. Both-null recipient QC falls back to incoming source QC. A raw H-only QC table fails native combined H/A coverage and therefore resolves to BOTH null; no partial effective family is fabricated. Percent-only change retains actual power; changed physical power invalidates references. Unknown instrument/default gains remain unavailable. Existing historical fixtures are unchanged.\n')
    print(json.dumps({'fixtures':len(manifest['fixtures']),'output':str(out)}))
if __name__=='__main__':generate()
