"""Offline projection of the NovoExpress 1.5.6 sample and experiment graphs.

Use the repository's bounded, data-only NRBF decoder.  No analysis is applied.
No plot position, channel, well, or gate relation is derived from file order,
sample name, event statistics, or acquisition time.
"""
import argparse
import json
import math
from pathlib import Path
import re
import sqlite3

try:
    from .ncf_graph import Ref, parse_graph, same_ref
except ImportError:  # Executed directly or with scripts/ on sys.path.
    from ncf_graph import Ref, parse_graph, same_ref


def require(ok, reason):
    if not ok:
        raise ValueError("NCF layout: " + reason)


def finite(value):
    return type(value) in (float, int) and math.isfinite(value)


class Graph:
    def __init__(self, parsed, root_type):
        self.classes, self.values = parsed
        self.root_ref = getattr(self.values, "root_ref", None)
        self.root = self.obj(self.root_ref, root_type)

    def get(self, ref):
        return self.values[ref] if isinstance(ref, Ref) else ref

    def obj(self, ref, name):
        require(isinstance(ref, Ref) and self.classes.get(ref) == name,
                "missing or unexpected " + name)
        return self.values[ref]

    def items(self, ref, prefix=""):
        seq = self.get(ref)
        size = seq[prefix + "_size"]
        items = self.get(seq[prefix + "_items"])
        require(isinstance(items, list) and type(size) is int and 0 <= size <= len(items),
                "invalid list size")
        return items[:size]

    def enum(self, ref, name):
        value = self.obj(ref, "NovoCyte.ExpClass." + name)["value__"]
        require(type(value) is int, "invalid enum value")
        return value


def extract_experiment(db, parsed=None):
    """Evidence for plate geometry and group names, keyed by SampleConfig.GroupID."""
    if parsed is None:
        row, = db.execute("SELECT FldValue FROM ExpDoc WHERE FldName='Graph' AND length(FldValue)<=16777216")
        parsed = parse_graph(row[0])
    g = Graph(parsed, "NovoCyte.ExpClass.ExpGraph")
    exp = g.root
    plate = g.obj(exp["_runPlateType"], "NovoCyte.SysClass.PlateType")
    require(exp["_plateId"] == plate["_id"], "conflicting plate keys")
    root_ref = exp["_rootSampleGroup"]
    root = g.obj(root_ref, "NovoCyte.ExpClass.SampleGroup")
    children = g.obj(root["_children"], "NovoCyte.ExpClass.SampleGroups")
    groups = {}
    for ref in g.items(children["Collection`1+items"]):
        item = g.obj(ref, "NovoCyte.ExpClass.Specimen")
        key = item["SampleGroup+_id"]
        require(key not in groups and same_ref(item["SampleGroup+_parent"], root_ref),
                "inconsistent specimen hierarchy")
        groups[key] = g.get(item["SampleGroup+_name"])
    return dict(activeSampleId=exp["_activeSampleID"], groups=groups,
                plate=dict(id=plate["_id"], name=g.get(plate["_name"]),
                           rows=plate["_row"], columns=plate["_column"]))


def detector(name):
    # Same deserialization rule as flow-core ncf_layout::unqualified.
    # Leave Comp-Unmix- intact and never guess by marker or detector position.
    require(isinstance(name, str), "invalid detector name")
    return name if name.startswith("Comp-Unmix-") else name.removeprefix("Comp-")


def _channels(g, stored):
    """Link channel labels by FLChannelID, never by the detector's list offset."""
    stored = [detector(name) for name in stored]
    require(all(stored) and len(stored) == len(set(stored)), "ambiguous stored channels")
    fl = g.obj(g.root["_flChannelConfig"], "NovoCyte.ExpClass.FLChannelConfig")
    by_id = {}
    for ref in g.items(fl["_list"]):
        channel = g.obj(ref, "NovoCyte.ExpClass.FLChannel")
        key = g.enum(channel["_id"], "FLChannelID")
        require(key not in by_id, "ambiguous FLChannelID")
        by_id[key] = channel
    result = {}
    for ref in g.items(g.root["_parameters"], "List`1+"):
        parameter = g.obj(ref, "NovoCyte.ExpClass.Parameter")
        name = detector(g.get(parameter["_name"]))
        if name not in stored:
            continue
        cid = g.enum(parameter["_flChannelID"], "FLChannelID")
        channel = by_id.get(cid, {})
        dye, custom = g.get(channel.get("_dye")), g.get(channel.get("_name"))
        display = g.get(parameter.get("_displayName"))
        label = display or (dye if channel.get("_useDyeAsName") else custom) or None
        require(ref not in result, "duplicate parameter reference")
        result[ref] = dict(name=name, index=stored.index(name), label=label, dye=dye,
                           channelId=cid, displayName=display, customName=custom,
                           useDyeAsName=channel.get("_useDyeAsName"))
    require(sorted(item["index"] for item in result.values()) == list(range(len(stored))),
            "stored channels and graph disagree")
    return result


def _axis(g, ref, channels, stat_param):
    axis = g.obj(ref, "NovoCyte.ExpClass.PlotAxis")
    param = axis["_parameter"]
    require(isinstance(param, Ref) and param in channels, "unresolved axis parameter")
    ch = channels[param]
    require(ch["name"] == detector(stat_param), "axis and statistics parameter disagree")
    lo, hi = axis["_min"], axis["_max"]
    require(finite(lo) and finite(hi) and lo < hi and not axis["_isPercent"],
            "unsupported axis range")
    code = g.enum(axis["_transform"], "Transform")
    # Validate every mapping against the serialized scale-specific minimum.
    # _log and the mere presence of _logicleParam can reflect an older setting.
    anchor = {1: "_linearMin", 2: "_logMin", 3: "_logicleMin"}.get(code)
    require(anchor and axis[anchor] == lo, "unknown or ambiguous scale")
    transform = {"type": {1: "linear", 2: "log10", 3: "logicle"}[code]}
    p = None
    if code == 2:
        require(lo > 0, "non-positive log minimum")
    if code == 3:
        saved = g.obj(axis["_logicleParam"], "NovoCyte.Algorithm.Transform.LogicleParam")
        t, m, w, p = (saved[k] for k in ("_t", "_m", "_w", "_p"))
        require(all(finite(v) for v in (t, m, w, p)) and t > 0 and m > 0
                and 0 <= 2*w <= m and p >= 1
                and math.isclose(w, 2*math.log10(p)*p/(p+1), abs_tol=1e-7),
                "inconsistent Logicle parameters")
        # FlowForge has an extra negative-decades parameter. This NCF record
        # contains only T, M, W, P. A=0 is the preview convention, not a saved field.
        transform.update(t=t, m=m, w=w, a=0)
    return dict(name=ch["name"], index=ch["index"], label=ch["label"],
                range=[lo, hi], transform=transform, transformCode=code,
                autoScale=axis["_autoScale"], logicleP=p)


def _plot(g, ref, order, sc, events, channels):
    p = g.obj(ref, "NovoCyte.ExpClass.Plot")
    require(p["SC_ID"] == sc, "plot belongs to a different sample config")
    gate = g.obj(p["_gate"], "NovoCyte.ExpClass.Gate")
    stat = g.obj(p["_stat"], "NovoCyte.ExpClass.StatResult")
    require(not stat["_isExpired"] and not stat["_isCalculating"] and
            stat["_total"] == events and 0 <= stat["_inGate"] <= events,
            "missing or stale plot statistics")
    if gate["_id"] == 0:
        require(stat["_inGate"] == events, "inconsistent All population")
    else:
        gs = g.obj(gate["_stat"], "NovoCyte.ExpClass.StatResult")
        require(not gs["_isExpired"] and not gs["_isCalculating"] and
                gs["_inGate"] == stat["_inGate"] and gs["_total"] == events,
                "plot and population counts disagree")
    saved_stats = {}
    for key in ("_mean_x", "_mean_y", "_median_x", "_median_y", "_cv_x", "_cv_y",
                "_std_x", "_std_y", "_geomean_x", "_geomean_y", "_absCount"):
        saved_stats[key[1:]] = stat[key] if finite(stat.get(key)) else None
    return dict(plotId=p["_plotID"], name=g.get(p["_plotName"]), order=order,
                visible=p["_visible"], gateId=gate["_id"], gateName=g.get(gate["_name"]),
                total=stat["_total"], inGate=stat["_inGate"], savedStats=saved_stats,
                x=_axis(g, p["_axisX"], channels, g.get(stat["_param_x"])),
                y=_axis(g, p["_axisY"], channels, g.get(stat["_param_y"])),
                plotType=g.enum(p["_plotType"], "PlotType"), kind=None,
                contourLevel=g.enum(p["_contourLevel"], "ContourLevel"),
                densityColorScheme=p["_densityColorScheme"], densitySmooth=p["_densitySmooth"],
                showOutlier=p["_showOutlier"], overlayCount=len(g.items(p["_overlayList"])),
                zoomCount=len(g.items(p["_zoomList"])), windowBounds=None)


def extract_layout(db, sd_id, parsed=None):
    """Project one SD, optionally sharing parse_graph(SampleConfig.Graph)."""
    row, = db.execute("""
        SELECT d.SD_ID,d.Events,c.SC_ID,c.R_ID,c.WellID,c.SampleName,c.GroupID,c.ParameterNames
        FROM SampleData d JOIN SampleConfig c ON d.SC_ID=c.SC_ID WHERE d.SD_ID=?
    """, (sd_id,))
    sd, events, sc, run, well_id, sample, group, stored = row
    if parsed is None:
        graph, = db.execute("SELECT Graph FROM SampleConfig WHERE SC_ID=? AND length(Graph)<=16777216", (sc,))
        parsed = parse_graph(graph[0])
    g = Graph(parsed, "NovoCyte.ExpClass.SampleGraph")
    default = g.obj(g.root["_defaultGate"], "NovoCyte.ExpClass.Gate")
    config = g.obj(default["_sample"], "NovoCyte.ExpClass.SampleConfig")
    require(config["_sc_id"] == sc and same_ref(config["_sampleGraph"], g.root_ref)
            and g.get(config["_sampleName"]) == sample, "sample identity mismatch")
    # Keep the unparsed field even when the key is absent or ambiguous.
    well = plate_no = None
    w = g.get(config.get("_wellID"))
    match = re.fullmatch(r"([1-9][0-9]*),([A-Z])([1-9][0-9]*)", well_id or "")
    if match and isinstance(w, dict):
        number, letter, column = match.groups()
        if (w.get("_plateNo"), w.get("_row"), w.get("_col")) == (
                int(number), ord(letter)-ord("A"), int(column)-1):
            well, plate_no = letter + column, int(number)
    channels = _channels(g, stored.rstrip("\t").split("\t"))
    plots = g.obj(g.root["_plots"], "NovoCyte.ExpClass.Plots")
    views = [_plot(g, ref, idx, sc, events, channels)
             for idx, ref in enumerate(g.items(plots["list"]))]
    require(len({p["plotId"] for p in views}) == len(views), "duplicate plot ID")
    return dict(sdId=sd, scId=sc, runId=run, sampleName=sample, groupId=group,
                wellId=well_id, well=well, plateNo=plate_no, events=events,
                software=g.get(g.root["_Software"]), version=g.get(g.root["_Version"]),
                channels=sorted(channels.values(), key=lambda ch: ch["index"]), plots=views)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ncf", type=Path)
    parser.add_argument("sd", nargs="*", type=int)
    args = parser.parse_args()
    source = args.ncf.resolve(strict=True).as_uri() + "?mode=ro&immutable=1"
    db = sqlite3.connect(source, uri=True)
    try:
        ids = args.sd or [row[0] for row in db.execute("SELECT SD_ID FROM SampleData ORDER BY SD_ID")]
        print(json.dumps(dict(experiment=extract_experiment(db),
                              samples=[extract_layout(db, sd) for sd in ids]),
                         allow_nan=False, ensure_ascii=False))
    finally:
        db.close()


if __name__ == "__main__":
    main()
