#!/usr/bin/env python3
"""Independent SQLite/NRBF metadata fixture; no vendor or production decoder."""
import importlib.util,json,sqlite3,struct,sys,tempfile,shutil
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('live',ROOT/'scripts/generate-ncf-live-spectral-fixtures.py')
live=importlib.util.module_from_spec(spec);spec.loader.exec_module(live)
Object,Primitive=live.Object,live.Primitive
TICKS=630874244961234567
class Writer(live.events.Writer):
 def primitive(self,value):
  if value.kind==13:self.data.extend(struct.pack('<Q',value.value))
  else:super().primitive(value)
 def encode(self,value):
  seen=set()
  def visit(v):
   if id(v) in seen:return
   seen.add(id(v))
   if isinstance(v,Object):
    if v.name=='NovoCyte.ExpClass.SpectralLibSetupItem':v.fields.update(_acquisitionTime=Primitive(13,TICKS|(3<<62)),_note='Library note\r\nsecond',_cytometerInfo=live.acquisition.instrument('modern','5.2.0'))
    if v.name=='NovoCyte.SysClass.CytometerInfo':
     v.fields['_configName']='Authored metadata configuration'
     v.fields['_advanteonType']=Primitive(8,0)
     v.fields['_systemInformation'][3]='AUTHORED-METADATA-01'
    if v.name=='NovoCyte.ExpClass.SampleGraph':v.fields['_notes']='Control note\r\n\n second'
    for child in v.fields.values():visit(child)
   elif isinstance(v,list):
    for child in v:visit(child)
  visit(value)
  return super().encode(value)
def main():
 out=ROOT/'fixtures/ncf-library-metadata';out.mkdir(exist_ok=True)
 live.events.Writer=Writer
 with tempfile.TemporaryDirectory() as staging:
  sys.argv=['generate','--out',staging];live.main()
  shutil.copyfile(Path(staging)/'library-qc-complete.ncf',out/'exact-time.ncf')
 with sqlite3.connect(out/'exact-time.ncf') as db:
  for sc,raw in [(7,'2000-02-29 12:34:56.1234567'),(8,'9999-12-31 23:59:59.9999999'),(9,'0001-01-01 00:00:00'),(13,'invalid-source-time')]:db.execute('UPDATE SampleData SET AcquisitionTime=? WHERE SC_ID=?',(raw,sc))
 manifest={'origin':'Independent authored NRBF/SQLite metadata fixture','generator_sha256':live.events.sha(Path(__file__).read_bytes()),'sha256':live.events.sha((out/'exact-time.ncf').read_bytes()),'control_ticks':{'7':str(TICKS),'8':'3155378975999999999','9':'0'},'library':{'wall_ticks':str(TICKS),'kind':'local_ambiguous','date_data_hex':format(TICKS|(3<<62),'016x')},'limitations':['No vendor runtime parity claim']}
 (out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
if __name__=='__main__':main()
