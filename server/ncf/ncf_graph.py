"""Offline adapter to the repository's data-only, bounded Rust MS-NRBF reader.

No .NET runtime or object activation. IDs are local to each graph. Compile the
reader once in a private temporary directory; only graph bytes go to its stdin.
"""

import atexit
import functools
import json
from pathlib import Path
import struct
import subprocess
import tempfile


class Ref(int):
    """Object reference, distinct by type from numeric fields."""

    def __repr__(self):
        return f"Ref({int(self)})"


def same_ref(left, right):
    """Ref inherits int for ID lookup, so equality alone also accepts plain numbers."""
    return isinstance(left, Ref) and isinstance(right, Ref) and left == right


class ObjectTable(dict[int, object]):
    """Object IDs are scoped to this decoded stream, including the declared root."""

    def __init__(self, root_ref: Ref):
        super().__init__()
        self.root_ref = root_ref


class Array(list):
    """Row-major flattened NRBF array with the original shape and element kind."""


def _reader():
    return Path(__file__).with_name("nrbf-reader")


def _string(s):
    return bytes.fromhex(s).decode("utf-8")


def _scalar(s):
    if s == "N":
        return None
    return {"I": int, "F": float, "B": lambda b: b == "1", "R": Ref, "S": _string}[s[0]](s[1:])


def parse_graph(blob: bytes) -> tuple[dict[int, str], ObjectTable]:
    """Return class names and inert values keyed by object ID. References are Ref."""
    if not isinstance(blob, bytes) or len(blob) > 16 * 1024 * 1024:
        raise ValueError("Invalid NRBF input")
    if len(blob) < 17 or blob[0] != 0:
        raise ValueError("Invalid NRBF header")
    root_ref = Ref(struct.unpack_from("<i", blob, 1)[0])
    if root_ref <= 0:
        raise ValueError("Invalid NRBF root ID")
    result = subprocess.run([_reader()], input=blob, capture_output=True, timeout=30)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace")[:256])
    lines = iter(result.stdout.decode("ascii").splitlines())
    classes, objects = {}, ObjectTable(root_ref)
    for line in lines:
        oid, val = line.split(" ", 1)
        index = int(oid)
        if val.startswith("C"):
            count, name = val[1:].split(" ", 1)
            classes[index] = _string(name)
            fields = {}
            for _ in range(int(count)):
                field, scalar = next(lines).split(" ", 1)
                key = _string(field)
                if key in fields:
                    raise ValueError("Duplicate NRBF member")
                fields[key] = _scalar(scalar)
            objects[index] = fields
        elif val.startswith("A"):
            count, shape, lower, primitive = json.loads(val[1:])
            array = Array(_scalar(next(lines)) for _ in range(count))
            array.dimensions = shape
            array.lower_bounds = lower
            array.primitive = primitive or None
            objects[index] = array
        else:
            objects[index] = _scalar(val)
    if root_ref not in objects:
        raise ValueError("Missing NRBF root")
    return classes, objects
