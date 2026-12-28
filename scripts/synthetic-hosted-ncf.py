"""Two-well, data-only NCF fixture for the hosted reader. No external input."""
from pathlib import Path
import runpy
import sqlite3
import struct

model = runpy.run_path(str(Path(__file__).with_name("generate-ncf-model-fixtures.py")))
events = model["events"]
Object = events.Object
NS = "NovoCyte.ExpClass."


class Writer(model["Writer"]):
    def __init__(self):
        super().__init__()
        self.ids = {}

    def node(self, value):
        if isinstance(value, Object):
            if value in self.ids:
                self.data.append(9)
                self.i32(self.ids[value])
                return
            self.ids[value] = self.serial + 1
        super().node(value)


def obj(cls, **kw):
    return Object(NS + cls, **kw)


def num(n):
    return events.Primitive(8, n)


def flag(b):
    return events.Primitive(1, b)


def seq(*args):
    return Object("List", _items=list(args), _size=num(len(args)))


def enum(cls, value):
    return events.enum(NS + cls, value)


def experiment():
    root = obj("SampleGroup")
    group = obj("Specimen", **{"SampleGroup+_id":num(11), "SampleGroup+_name":"Controls",
                               "SampleGroup+_parent":root})
    root.fields["_children"] = obj("SampleGroups", **{"Collection`1+items":seq(group)})
    plate = Object("NovoCyte.SysClass.PlateType", _id=num(2), _name="96", _row=num(8), _column=num(12))
    return obj("ExpGraph", _plateId=num(2), _runPlateType=plate,
               _rootSampleGroup=root, _activeSampleID=num(1))


def graph(i, prefix):
    x, y = prefix + "BL1-A", "BL2-A"
    sample = events.graph([x, y])
    config = obj("SampleConfig", _sampleGraph=sample, _sc_id=num(i), _sampleName=f"Test {i}",
                 _wellID=obj("Well", _plateNo=num(1), _row=num(0), _col=num(i-1)))
    root = obj("Gate", _sample=config, _id=num(0), _name="All", _drawObject=None)
    params = sample.fields["_parameters"].fields["List`1+_items"]
    for j in range(2):
        params[j].fields["_flChannelID"] = enum("FLChannelID", j+1)

    def axis(param):
        return obj("PlotAxis", _parameter=param, _min=num(0), _max=num(200),
                   _linearMin=num(0), _isPercent=flag(False), _autoScale=flag(False),
                   _transform=enum("Transform",1))

    def stat(n):
        return obj("StatResult", _isExpired=flag(False), _isCalculating=flag(False),
                   _total=num(4), _inGate=num(n), _filteredInGate=num(0),
                   _mean_x=num(0), _mean_y=num(0), _param_x=x, _param_y=y)

    plot = obj("Plot", SC_ID=num(i), _gate=root, _stat=stat(4), _plotID=num(1),
               _plotName="Saved plot", _visible=flag(True), _axisX=axis(params[0]),
               _axisY=axis(params[1]), _plotType=enum("PlotType", 1),
               _contourLevel=enum("ContourLevel", 1), _densityColorScheme=num(1),
               _densitySmooth=flag(False), _showOutlier=flag(True), _overlayList=seq(), _zoomList=seq())
    rect = Object("DrawTools.DrawRectangle", _dataLeft=num(0), _dataBottom=num(0),
                  _dataRight=num(55), _dataTop=num(55), **{"DrawObject+_plot":plot,
                  "DrawObject+id":num(1), "DrawObject+name":"Low"})
    gate = obj("Gate", _id=num(1), _name="Low", _drawObject=rect, _stat=stat(2),
               _color=Object("System.Drawing.Color", state=num(1), knownColor=num(37), value=num(0)),
               _showColor=flag(True), _showLabel=flag(True), _showName=flag(True),
               _showPercentile=flag(True), _colorPrecedence=num(1))
    gate.fields["_color"].fields["name"] = None
    rect.fields["DrawObject+_gates"] = obj("Gates", list=Object("List", items=seq(gate)))
    plot.fields["_drawObjects"] = Object("DrawTools.GraphicsList", graphicsList=seq(rect))
    matrix, _ = model["matrix"](["BL1-A",y], [[1,0],[0.1,1]])
    sample.fields.update(_defaultGate=root, _flChannelConfig=obj("FLChannelConfig",
        _list=model["list_of"]([],NS+"FLChannel")), _plots=obj("Plots",list=seq(plot)),
        _Software="Synthetic", _Version="1.5.6.2101", _compensation=obj("Compensation",_compMatrix=matrix),
        _logicGates=obj("LogicGates", **{"List`1+_size":num(0)}))
    return sample


def create(path, prefix="Comp-"):
    if path.exists():
        raise FileExistsError(path)
    db = sqlite3.connect(path)
    db.executescript("""
    CREATE TABLE SampleConfig(SC_ID INTEGER,R_ID INTEGER,WellID TEXT,SampleName TEXT,
        ParameterNames TEXT,Graph BLOB, GroupID INTEGER);
    CREATE TABLE SampleData(SD_ID INTEGER, SC_ID INTEGER, Events INTEGER);
    CREATE TABLE SampleDataData(SD_ID INTEGER, "Order" INTEGER, Data BLOB);
    CREATE TABLE ExpDoc(FldName TEXT, FldOrder INTEGER, FldValue BLOB);
    """)
    db.execute("insert into ExpDoc values ('Graph',0,?)", (Writer().encode(experiment()),))
    for i in (1,2):
        db.execute("insert into SampleConfig values (?,1,?,?,?,?,11)",
                   (i, f"1,A{i}", f"Test {i}", prefix+"BL1-A\tBL2-A\t", Writer().encode(graph(i,prefix))))
        db.execute("insert into SampleData values (?,?,4)", (i,i))
        db.execute("insert into SampleDataData values (?,1,?)",
                   (i,struct.pack("<8f",10,30,80,100,15,35,85,100)))
    db.commit()
    db.close()
