"""Extract source-only gate definitions from *one* SampleConfig.Graph.

A caller must keep these local to that sample (SampleData.SC_ID). NRBF IDs
are not stable across samples. A native _stat is evidence, not a recomputed
mask. Vertices are the stored data points, never screen or viewport positions.
"""

from math import isfinite
from struct import unpack_from

if __package__:
    from .ncf_layout import detector
    from .ncf_graph import Array, Ref, parse_graph, same_ref
else:
    from ncf_layout import detector
    from ncf_graph import Array, Ref, parse_graph, same_ref


class UnsupportedQuadrant(ValueError):
    """A native four-way drawing cannot be decoded as independent gates."""


def _number(value):
    if type(value) not in (float, int) or not isfinite(value):
        raise ValueError("Invalid source geometry")
    return value


def _identifier(value):
    if type(value) is not int or value < 0:
        raise ValueError("Invalid source ID or count")
    return value


def _mean(value):
    return value if type(value) in (float, int) and isfinite(value) else None


def extract_gates(blob: bytes, parsed=None) -> list[dict]:
    """Return gates in parent-before-child order. Unsupported graphs fail closed."""
    classes, objects = parsed if parsed is not None else parse_graph(blob)

    def resolve(ref, expected=None):
        if not isinstance(ref, Ref) or ref not in objects:
            raise ValueError("Missing source gate reference")
        if expected and classes.get(ref) != expected:
            raise ValueError(f"Expected {expected} in source gate graph")
        return objects[ref]

    def string(ref):
        text = resolve(ref)
        if not isinstance(text, str) or not text:
            raise ValueError("Invalid source gate string")
        return text

    def items(ref, limit=4096):
        collection = resolve(ref)
        array = resolve(collection["_items"])
        size = _identifier(collection["_size"])
        if (not isinstance(array, Array) or array.dimensions != [len(array)]
                or any(array.lower_bounds) or size > min(limit, len(array))):
            raise ValueError("Invalid or oversized source gate collection")
        return array[:size]

    def channel(plot, axis):
        spec = resolve(plot["_axis" + axis], "NovoCyte.ExpClass.PlotAxis")
        parameter = resolve(spec["_parameter"], "NovoCyte.ExpClass.Parameter")
        return detector(string(parameter["_name"]))

    def geometry(ref):
        draw = resolve(ref)
        if classes[ref] == "DrawTools.DrawPolyLine":
            points = []
            for p in items(draw["_pointArray"]):
                point = resolve(p, "System.Drawing.PointF")
                points.append([_number(point["x"]), _number(point["y"])])
            if len(points) < 3:
                raise ValueError("Incomplete polygon")
            return "polygon", points
        if classes[ref] == "DrawTools.DrawRectangle":
            left, bottom, right, top = (
                _number(draw["_data" + side]) for side in ("Left", "Bottom", "Right", "Top")
            )
            if left >= right or bottom >= top:
                raise ValueError("Invalid rectangle")
            return "rectangle", [[left, bottom], [right, top]]
        raise ValueError("Unsupported source gate geometry")

    def stat(gate, plot):
        result = resolve(gate["_stat"], "NovoCyte.ExpClass.StatResult")
        if any(type(result[k]) is not bool for k in ("_isExpired", "_isCalculating")):
            raise ValueError("Invalid source statistics status")
        if not result["_isExpired"] and not result["_isCalculating"]:
            parent = resolve(plot["_stat"], "NovoCyte.ExpClass.StatResult")
            if (detector(string(result["_param_x"])) != channel(plot, "X")
                    or detector(string(result["_param_y"])) != channel(plot, "Y")
                    or result["_total"] != parent["_total"]
                    or result["_inGate"] > parent["_inGate"]):
                raise ValueError("Source statistics disagree with owner plot")
        return {
            "total": _identifier(result["_total"]),
            "inGate": _identifier(result["_inGate"]),
            "filteredInGate": _identifier(result["_filteredInGate"]),
            "expired": result["_isExpired"],
            "calculating": result["_isCalculating"],
            "meanX": _mean(result["_mean_x"]),
            "meanY": _mean(result["_mean_y"]),
        }

    sample = resolve(Ref(unpack_from("<i", blob, 1)[0]), "NovoCyte.ExpClass.SampleGraph")
    if resolve(sample["_logicGates"])["List`1+_size"] != 0:
        raise ValueError("Unsupported source logic gates")
    plots = resolve(sample["_plots"], "NovoCyte.ExpClass.Plots")
    gates, gate_refs, parents, plot_ids = {}, {}, {}, set()
    for plot_ref in items(plots["list"]):
        plot = resolve(plot_ref, "NovoCyte.ExpClass.Plot")
        pid = _identifier(plot["_plotID"])
        if pid in plot_ids:
            raise ValueError("Duplicate source plot")
        plot_ids.add(pid)
        parent = resolve(plot["_gate"], "NovoCyte.ExpClass.Gate")
        parent_id = _identifier(parent["_id"])
        graphics = resolve(plot["_drawObjects"], "DrawTools.GraphicsList")
        for draw_ref in items(graphics["graphicsList"]):
            draw = resolve(draw_ref)
            if not same_ref(draw["DrawObject+_plot"], plot_ref):
                raise ValueError("Mismatched drawing owner")
            collection = resolve(resolve(draw["DrawObject+_gates"])["list"])
            refs = items(collection["items"])
            if classes.get(draw_ref) == "DrawTools.DrawQuadrant" and len(refs) == 4:
                # Neither display names nor the order or event counts in this
                # collection prove which source gate owns each quadrant.
                raise UnsupportedQuadrant("Unsupported source quadrant")
            if len(refs) != 1:
                raise ValueError("Expected one gate for this drawing")
            gate = resolve(refs[0], "NovoCyte.ExpClass.Gate")
            gid = _identifier(gate["_id"])
            if (gid == 0 or gid in gates or not same_ref(gate["_drawObject"], draw_ref)
                    or draw["DrawObject+id"] != gid
                    or string(draw["DrawObject+name"]) != string(gate["_name"])):
                raise ValueError("Ambiguous source gate")
            kind, points = geometry(draw_ref)
            color = resolve(gate["_color"], "System.Drawing.Color")
            gates[gid] = {
                "id": gid,
                "name": string(gate["_name"]),
                "parentId": parent_id or None,
                "plotId": pid,
                "xChannel": channel(plot, "X"),
                "yChannel": channel(plot, "Y"),
                "kind": kind,
                "points": points,
                "stat": stat(gate, plot),
                "color": {
                    "name": string(color["name"]) if color["name"] is not None else None,
                    "state": color["state"],
                    "knownColor": color["knownColor"],
                    "value": color["value"],
                },
                "showColor": gate["_showColor"],
                "showLabel": gate["_showLabel"],
                "showName": gate["_showName"],
                "showPercentile": gate["_showPercentile"],
                "colorPrecedence": _number(gate["_colorPrecedence"]),
            }
            if kind == "polygon" and draw.get("_drawAreaSize") is not None:
                size = resolve(draw["_drawAreaSize"], "System.Drawing.Size")
                gates[gid]["drawSize"] = [size["width"], size["height"]]
            gate_refs[gid] = refs[0]
            parents[gid] = plot["_gate"]
            if len(gates) > 4096:
                raise ValueError("Too many gates")
    # Multiple distinct Gate objects may represent the unfiltered root (_id=0).
    # All other parents must match by object reference, not only by ID or name.
    ordered = {}
    while len(ordered) != len(gates):
        previous = len(ordered)
        for gid, gate in gates.items():
            parent_id = gate["parentId"]
            if parent_id is None:
                if resolve(parents[gid])["_drawObject"] is not None:
                    raise ValueError("Unexpected root gate geometry")
            elif gate_refs.get(parent_id) != parents[gid]:
                raise ValueError("Missing or mismatched gate parent")
            elif parent_id not in ordered:
                continue
            ordered[gid] = gate
        if previous == len(ordered):
            raise ValueError("Cyclic gate hierarchy")
    return list(ordered.values())
