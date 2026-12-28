"""Stream-local NRBF roots and typed back-references. Uses synthetic data only."""
from pathlib import Path
import runpy
import sqlite3
import struct
import tempfile
import unittest

from ncf.ncf_gates import extract_gates
from ncf.ncf_graph import parse_graph
from ncf.ncf_layout import extract_experiment, extract_layout

FIX = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/synthetic-hosted-ncf.py"))


def header(blob, oid):
    return blob[:1] + struct.pack("<i", oid) + blob[5:]


def encode(root, oid=1, first=None):
    # Renumber the actual objects and references, not just the header.
    w = FIX["Writer"]()
    if first is None:
        w.serial = oid - 1
        w.encode(root)
    else:
        w.encode(first)
        end = w.data.pop()
        assert end == 11 and w.serial < oid
        w.serial = oid - 1
        w.node(root)
        w.data.append(11)
    assert w.ids[root] == oid
    return header(bytes(w.data), oid)


def plot(graph):
    return graph.fields["_plots"].fields["list"].fields["_items"][0]


class RootTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "test.ncf"
        FIX["create"](path)
        self.db = sqlite3.connect(path)
        self.addCleanup(self.db.close)

    def test_independent_streams(self):
        exp = extract_experiment(self.db)
        layouts = [extract_layout(self.db, sd) for sd in (1, 2)]
        experiment = encode(FIX["experiment"](), 7)
        self.db.execute("UPDATE ExpDoc SET FldValue=?", (experiment,))
        streams = [encode(FIX["graph"](sd, "Comp-"), oid) for sd, oid in [(1, 17), (2, 7)]]
        for sd, blob in enumerate(streams, 1):
            self.db.execute("UPDATE SampleConfig SET Graph=? WHERE SC_ID=?", (blob, sd))
        parsed_exp = parse_graph(experiment)
        parsed = [parse_graph(blob) for blob in streams]
        for sd in (2, 1, 2):
            with self.subTest(sd=sd):
                self.assertEqual(extract_layout(self.db, sd), layouts[sd-1])
                self.assertEqual(extract_layout(self.db, sd, parsed[sd-1]), layouts[sd-1])
                self.assertEqual(extract_gates(streams[sd-1], parsed[sd-1]), extract_gates(streams[sd-1]))
        self.assertEqual(extract_experiment(self.db), exp)
        self.assertEqual(extract_experiment(self.db, parsed_exp), exp)

    def test_two_complete_roots(self):
        other, real = (FIX["graph"](2, "Comp-") for _ in range(2))
        plot(other).fields["_plotName"] = "Other"
        blob = encode(real, 1001, other)
        for oid, name in [(1, "Other"), (1001, "Saved plot")]:
            with self.subTest(oid=oid):
                layout = extract_layout(self.db, 2, parse_graph(header(blob, oid)))
                self.assertEqual(layout["plots"][0]["name"], name)
        config = real.fields["_defaultGate"].fields["_sample"]
        config.fields["_sampleGraph"] = other
        with self.assertRaises(ValueError):
            extract_layout(self.db, 2, parse_graph(encode(real, 1001, other)))

    def test_invalid_header_and_wrong_root(self):
        blob = encode(FIX["graph"](2, "Comp-"))
        classes, objects = parse_graph(blob)
        gate = next(i for i, name in classes.items() if name.endswith(".Gate"))
        for bad in [blob[:16], b"\x01" + blob[1:], *(header(blob, i) for i in (0, -1, 999999, gate))]:
            with self.subTest(head=bad[:5]), self.assertRaises(ValueError):
                extract_layout(self.db, 2, parse_graph(bad))
        with self.assertRaises(ValueError):
            extract_layout(self.db, 2, (classes, dict(objects)))

    def test_plain_integer_is_not_a_sample_reference(self):
        for oid in (1, 7):
            graph = FIX["graph"](2, "Comp-")
            graph.fields["_defaultGate"].fields["_sample"].fields["_sampleGraph"] = FIX["num"](oid)
            with self.subTest(oid=oid), self.assertRaisesRegex(ValueError, "sample identity"):
                extract_layout(self.db, 2, parse_graph(encode(graph, oid)))

    def test_plain_integer_is_not_a_group_reference(self):
        graph = FIX["experiment"]()
        group = graph.fields["_rootSampleGroup"]
        child = group.fields["_children"].fields["Collection`1+items"].fields["_items"][0]
        writer = FIX["Writer"]()
        writer.encode(graph)
        child.fields["SampleGroup+_parent"] = FIX["num"](writer.ids[group])
        with self.assertRaisesRegex(ValueError, "specimen hierarchy"):
            extract_experiment(self.db, parse_graph(encode(graph)))

    def test_plain_integer_is_not_a_drawing_reference(self):
        for field in ("DrawObject+_plot", "_drawObject"):
            graph = FIX["graph"](2, "Comp-")
            owner = plot(graph)
            draw = owner.fields["_drawObjects"].fields["graphicsList"].fields["_items"][0]
            gate = draw.fields["DrawObject+_gates"].fields["list"].fields["items"].fields["_items"][0]
            writer = FIX["Writer"]()
            writer.encode(graph)
            obj = draw if field == "DrawObject+_plot" else gate
            obj.fields[field] = FIX["num"](writer.ids[obj.fields[field]])
            with self.subTest(field=field), self.assertRaises(ValueError):
                extract_gates(encode(graph))


if __name__ == "__main__":
    unittest.main()
