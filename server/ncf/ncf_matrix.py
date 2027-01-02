"""Offline, read-only projection of ordinary NCF compensation and display labels.

The web preview consumes the result keyed by SampleData.SD_ID. Only validated
models receive a compensation payload. Empty, malformed or unknown source data
must never become a newly invented identity matrix. See ncf_compensation.rs,
ncf_layout.rs, ncf_derived.rs and ncf_workspace.rs for the native contracts.
"""
from contextlib import closing
import json
import math
from pathlib import Path
import sqlite3
import struct

if __package__:
    from .ncf_graph import Array, Ref, parse_graph
else:
    from ncf_graph import Array, Ref, parse_graph


_NS = "NovoCyte.ExpClass."
_MAX_GRAPH = 16 * 1024 * 1024
_INVALID = (ValueError, KeyError, TypeError, IndexError, struct.error)


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


class _Graph:
    def __init__(self, blob, kind, parsed=None):
        self.types, self.objects = parse_graph(blob) if parsed is None else parsed
        self.root = self.typed(Ref(struct.unpack_from("<i", blob, 1)[0]), kind)

    def typed(self, ref, kind):
        _require(isinstance(ref, Ref) and self.types.get(ref) == _NS + kind,
                 f"Expected {kind}")
        return self.objects[ref]

    def value(self, item):
        return self.objects[item] if isinstance(item, Ref) else item

    def enum(self, item, kind):
        x = self.typed(item, kind)["value__"] if isinstance(item, Ref) else item
        _require(type(x) is int, "Expected integer or enum")
        return x

    def items(self, ref, element=None):
        if element is None:
            record, prefix = self.typed(ref, "Parameters"), "List`1+"
            _require(not {"_items", "_size"}.intersection(record), "Ambiguous Parameters list")
        else:
            _require(isinstance(ref, Ref) and self.types.get(ref, "").startswith(
                f"System.Collections.Generic.List`1[[{element},"), "Unexpected list type")
            record, prefix = self.objects[ref], ""
        values = self.value(record[prefix + "_items"])
        count = record[prefix + "_size"]
        _require(isinstance(values, Array) and values.dimensions == [len(values)]
                 and not any(values.lower_bounds) and type(count) is int
                 and 0 <= count <= min(len(values), 4096), "Invalid active list length")
        return values[:count]

    def legacy(self):
        # A matched legacy ID overrides only the ordinary matrix, even for ID 0.
        rows = self.root.get("_compensations")
        if rows is None:
            return {}
        collection = self.typed(rows, "Compensations")
        _require("items" not in collection, "Ambiguous legacy collection")
        result = {}
        for ref in self.items(collection["Collection`1+items"], _NS + "Compensation"):
            owner = self.typed(ref, "Compensation")
            key = owner.get("_id", 0)
            _require(type(key) is int and key not in result, "Invalid legacy compensation ID")
            result[key] = (self, owner)
        return result

    def labels(self):
        def text(ref):
            s = self.value(ref)
            if isinstance(s, str) and len(s.encode()) <= 512 and s.isprintable():
                return s.strip() or None

        dyes = {}
        if self.root.get("_flChannelConfig") is not None:
            config = self.typed(self.root["_flChannelConfig"], "FLChannelConfig")
            for ref in self.items(config["_list"], _NS + "FLChannel"):
                row = self.typed(ref, "FLChannel")
                key = self.enum(row["_id"], "FLChannelID")
                if key <= 0:
                    continue
                name, dye = text(row.get("_name")), text(row.get("_dye"))
                label = (name or dye) if row.get("_useDyeAsName") is False else (dye or name)
                dyes[key] = None if key in dyes else label

        channels, labels, gains = [], [], []
        for ref in self.items(self.root["_parameters"]):
            p = self.typed(ref, "Parameter")
            raw = self.value(p["_name"])
            _require(isinstance(raw, str), "Invalid parameter")
            name = raw if raw.startswith("Comp-Unmix-") else raw.removeprefix("Comp-")
            _require(name and name.isprintable() and name not in channels, "Ambiguous parameter")
            display = text(p.get("_displayName"))
            display = None if display == name else display
            dye = dyes.get(self.enum(p.get("_flChannelID", 0), "FLChannelID"))
            label = display or dye
            if display and dye:
                label = dye if display in dye else display if dye in display else f"{dye} · {display}"
            channels.append(name)
            labels.append(label)
            gains.append(p.get("_postGain", 1.0))
        return channels, labels, gains

    def project(self, legacy, info):
        _require(self.root.get("_onlyUnmixedData", False) is False, "Only unmixed data")
        channels, labels, gains = self.labels()
        _require(channels, "No source channels")
        info.update(channels=channels, labels=labels)
        _require(legacy is not None, "Legacy matrix lookup unavailable")
        current = self.root.get("_compensation")
        model = self.typed(current, "Compensation") if current is not None else {}
        key = self.root.get("_compensationID", 0)
        _require(type(key) is int, "Invalid compensation ID")
        source, record = legacy.get(key, (self, model))
        _require(not key or key in legacy, "Unresolved legacy ID")
        if record.get("_compMatrix") is None:
            info.update(status="absent")
            return
        info["source"] = f"ExpGraph[{key}]" if key in legacy else "SampleGraph._compensation._compMatrix"
        m = source.typed(record["_compMatrix"], "CompMatrix")
        params = [source.value(p) for p in source.items(m["_paras"], "System.String")]
        n = len(params)
        _require(n <= 512 and all(isinstance(p, str) and p and p.isprintable() for p in params)
                 and len(set(params)) == n, "Invalid matrix parameters")
        saved = source.value(m["_value"])
        _require(isinstance(saved, Array) and saved.dimensions == [n, n]
                 and not any(saved.lower_bounds) and saved.primitive == 6
                 and len(saved) == n*n and all(math.isfinite(x) for x in saved),
                 "Expected a square finite Double[,] matrix")
        if not n:
            info.update(status="empty")
            return

        # No spectral, control, auto, link, calibration or draft substitutions.
        info.update(parameters=params, negative_inverse=[saved[i:i+n] for i in range(0, n*n, n)])
        _require(self.enum(model.get("_unmixType", 0), "Compensation+UnmixTypee") == 0
                 and model.get("_compMatrixForUnmixed") is None, "Spectral or residual model")
        _require(all(model.get(k, False) is False for k in (
            "_expired", "_enableLink", "_linkExpired", "_needManualUpdate", "_needManualValidate",
            "_unmixExpired", "_needManualUnmix", "_syncExpiredFromSpecimenToControlSample",
            "_needManualSyncFromSpecimenToControlSample", "_needManualSyncFromSampleToControlSpecimen"
        )), "Pending or linked model")
        _require(all(g == 1.0 for g in gains), "Non-unit postgain")
        _require(not set(m).difference({"_paras", "_value", "_disableParas", "_notVisibleParas"}),
                 "Additional operator fields require native review")
        for flag in ("_disableParas", "_notVisibleParas"):
            if m.get(flag) is not None:
                _require(not source.items(m[flag], "System.String"), "Disabled or hidden source")
        _require(all(name in channels for name in params), "Matrix inputs unavailable")
        indices = [channels.index(name) for name in params]
        identity = all(x == (-1.0 if k // n == k % n else 0.0) for k, x in enumerate(saved))
        if identity:
            spill = [[float(i == j) for j in range(n)] for i in range(n)]
        else:
            spill = _spillover(info["negative_inverse"])
        info.update(status="ready", identity=identity,
                    compensation={"channels": indices, "matrix": spill, "method": "compensation"})


def _spillover(negative_inverse):
    # Preserve row-target / column-source orientation. Ratios, no percent scaling.
    try:
        import numpy as np
    except ImportError as exc:
        raise ValueError("NumPy required for non-identity operators") from exc
    op = -np.array(negative_inverse, dtype=np.float64)
    _require((op.diagonal() != 0).all(), "Missing own-source coefficient")
    try:
        # The native operator filters very small terms. Preserve the source matrix
        # separately and fail closed if the effective operator would change it.
        _require(not ((op != 0) & (np.abs(op) <= 1e-10)).any(), "Subthreshold operator terms")
        spill = np.linalg.inv(op)
        _require(np.linalg.cond(op) < 1e9 and np.isfinite(spill).all()
                 and np.allclose(spill @ op, np.eye(len(op)), atol=1e-10, rtol=1e-10),
                 "Unstable inverse")
    except np.linalg.LinAlgError as exc:
        raise ValueError("Singular operator") from exc
    return spill.tolist()


def matrix_context(db):
    """Validate table identities and read the optional experiment-wide matrix."""
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, _MAX_GRAPH + 4096)
    objects = dict(db.execute("""
        SELECT lower(name), type FROM sqlite_schema
        WHERE lower(name) IN ('sampledata', 'sampleconfig', 'expdoc')
    """))
    _require(objects.get('sampledata') == objects.get('sampleconfig') == 'table'
             and objects.get('expdoc', 'table') == 'table', "Expected real NCF tables")
    docs = (db.execute("SELECT FldValue FROM ExpDoc WHERE FldOrder=0 LIMIT 2").fetchall()
            if "expdoc" in objects else [])
    try:
        _require(len(docs) <= 1, "Ambiguous legacy document")
        legacy = _Graph(docs[0][0], "ExpGraph").legacy() if docs else {}
    except _INVALID:
        legacy = None
    return legacy


def sample_matrix(sc, graph, legacy, parsed=None):
    """Project this acquisition from the same inert parse as its plots and gates."""
    item = {"sc_id": sc, "channels": [], "labels": [], "status": "unavailable",
            "compensation": None, "identity": None}
    try:
        _Graph(graph, "SampleGraph", parsed).project(legacy, item)
    except _INVALID as exc:
        item["reason"] = str(exc)
    return item


def read_matrices(path):
    """Return metadata keyed by SD_ID. Never read event blocks or issue writes."""
    uri = Path(path).resolve(strict=True).as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        legacy = matrix_context(db)
        output = {}
        for sd, sc, graph in db.execute("""
            SELECT d.SD_ID, d.SC_ID, c.Graph FROM SampleData d
            LEFT JOIN SampleConfig c ON c.SC_ID=d.SC_ID ORDER BY d.SD_ID LIMIT 10001
        """):
            _require(type(sd) is int and sd not in output and len(output) < 10000,
                     "Duplicate or missing SD_ID, or too many acquisitions")
            output[sd] = sample_matrix(sc, graph, legacy)
        return output


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ncf", type=Path)
    print(json.dumps(read_matrices(parser.parse_args().ncf), allow_nan=False, ensure_ascii=False))
