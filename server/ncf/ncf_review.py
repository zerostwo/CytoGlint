"""Join verified NCF event pages to the source graph by SD_ID and SC_ID."""
import os,sys,pathlib,sqlite3,json,hashlib
from ncf_graph import parse_graph
from ncf_layout import extract_experiment,extract_layout
from ncf_gates import extract_gates
from ncf_matrix import matrix_context,sample_matrix
INK = {141:"#ff0000",79:"#008000",37:"#0000ff",39:"#a52a2a",51:"#b8860b",123:"#000080",140:"#800080",117:"#c71585"}
def check(test):
    if not test: raise ValueError("Inconsistent NCF snapshot")
def build(path,index,*,ncf_grid=False,stage=lambda _:None):
    stage('digest')
    with path.open('rb') as stream:
        check(hashlib.file_digest(stream,'sha256').hexdigest()==index['sha'])
    return build_verified(path,index,ncf_grid=ncf_grid,stage=stage)
def build_verified(path,index,*,ncf_grid,stage):
    stage('experiment')
    db=sqlite3.connect(path.as_uri()+'?mode=ro&immutable=1',uri=True)
    db.execute('pragma query_only=ON')
    db.execute('pragma trusted_schema=OFF')
    exp=extract_experiment(db)
    index['experiment']=exp
    stage('matrix')
    legacy=matrix_context(db)
    # Retain the full inventory uniqueness check even for an offline subset.
    # Never keep a plate of parsed sample graphs in memory.
    sources={}
    for sd,sc in db.execute("""
        SELECT d.SD_ID,d.SC_ID FROM SampleData d
        LEFT JOIN SampleConfig c ON c.SC_ID=d.SC_ID LIMIT 10001
    """):
        check(type(sd) is int and sd not in sources and len(sources)<10000)
        sources[sd]=sc
    wells=set()
    for t in index['samples']:
        sd=int(t['id'])
        stage('layout')
        blob,=db.execute('SELECT Graph FROM SampleConfig WHERE SC_ID=? AND length(Graph)<=16777216',(int(t['sc']),)).fetchone()
        parsed=parse_graph(blob)
        l=extract_layout(db,sd,parsed)
        stage('matrix')
        check(str(sources[sd])==t['sc'])
        matrix=sample_matrix(sources[sd],blob,legacy,parsed)
        check(matrix['status']=='ready' and matrix['channels']==t['channels'] and matrix['labels']==t['labels'])
        stage('layout')
        check(l['sdId']==sd and str(l['scId'])==t['sc'] and l['events']==t['events'])
        check(l['wellId'] not in wells and l['well'])
        wells.add(l['wellId'])
        check([c['name'] for c in l['channels']]==t['channels'])
        stage('gates')
        gates=extract_gates(blob,parsed)
        check(len(gates)<=4096)
        t.update(gates=gates,plots=l['plots'],well=l['well'],group=exp['groups'][l['groupId']],groupId=str(l['groupId']),
                 compensation=matrix['compensation'],version=l['version'])
        spec=t['spec']=dict(sd=t['id'],sc=t['sc'],plate=str(l['plateNo']),well=l['well'],
                    channels=t['channels'],events=t['events'],compensation=t['compensation'],plots=[],gates=[])
        owner={p['plotId']:p for p in l['plots']}
        def key(prefix,k):return f"ncf-{sd}-{prefix}{k}" if k else None
        for p in l['plots']:
            x,y=p['x'],p['y']
            check(all(t['channels'][a['index']]==a['name'] for a in (x,y)))
            # Source graph has no pixel bounds. Never invent window positions.
            spec['plots'].append(dict(id=key('p',p['plotId']),name=p['name'],kind=p['kind'] or 'scatter',
                population=key('g',p['gateId']),
                settings=dict(x=x['index'],y=y['index'],x_transform=x['transform'],y_transform=y['transform'],max_points=20000),
                ranges=dict(x=x['range'],y=y['range'])))
        for g in gates:
            p=owner[g['plotId']]
            check(g['xChannel']==p['x']['name'] and g['yChannel']==p['y']['name'] and (g['parentId'] or 0)==p['gateId'])
            if g['kind']=='rectangle':
                (x,y),(xx,yy)=g['points']
                shape=dict(type='rectangle',x_min=x,x_max=xx,y_min=y,y_max=yy)
            else:
                check(g['kind']=='polygon')
                shape=dict(type='polygon',vertices=g['points'])
            color=g['color']
            if color['state']==1 and g['showColor']:
                g['ink']=INK.get(color['knownColor'])
            spec['gates'].append(dict(id=key('g',g['id']),name=g['name'],owner=key('p',g['plotId']),parent=key('g',g['parentId']),shape=shape))
            if (ncf_grid and g['kind']=='polygon' and t['version']=='1.5.6.2101'
                    and g.get('drawSize')==[256,256]
                    and all(p[k]['transform']['type'] in ('linear','log10') for k in 'xy')):
                spec['gates'][-1]['polygon_rule']='ncf_grid_v1'
    return index
if __name__=='__main__':
    os.umask(0o077)
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ('path','idx','out','name'):
        parser.add_argument(key)
    parser.add_argument('--ncf-grid',action='store_true',help='Enable the inferred 1.5.6 grid on supported source polygons')
    args=parser.parse_args()
    path,idx,out,name=args.path,args.idx,args.out,args.name
    index=build(pathlib.Path(path).resolve(),json.loads(pathlib.Path(idx).read_text()),ncf_grid=args.ncf_grid)
    index['name']=name
    pathlib.Path(out).write_text(json.dumps(index,separators=(',',':'),allow_nan=False))
    print(len(index['samples']),'acquisitions verified')
