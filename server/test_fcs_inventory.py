"""Only synthetic input, an isolated cache and the local flow-project CLI."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

FCS = (Path(__file__).resolve().parents[1] / "fixtures/mock-reference-a.fcs").read_bytes()


class InventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.enterClassContext(patch.dict(os.environ, FLOW_STATE=temp.name, FLOW_ROOT=""))
        cls.enterClassContext(patch.dict(sys.modules))
        sys.modules.pop("source", None)
        import source

        cls.source = source
        cls.path = source.CACHE / ("1" * 64)
        cls.file = {"path": "private-folder/private.FcS"}

    def read(self, contents):
        self.path.write_bytes(contents)
        try:
            return self.source.inventory(self.file, self.path)
        finally:
            self.assertEqual(self.path.read_bytes(), contents)

    def rejected(self, contents, code):
        with self.assertRaises(self.source.InventoryError) as err:
            self.read(contents)
        self.assertEqual(err.exception.code, code)
        self.assertEqual(str(err.exception), code)

    def test_real_cli_valid_and_invalid_extensionless_sources(self):
        row, = self.read(FCS)
        self.assertEqual((row["id"], row["events"]), ("fcs", 600))
        self.assertEqual(row["channels"], ["V1-A", "V2-A", "V3-A"])
        for bad, code in [
            (FCS[:20], "fcs_invalid"),
            (FCS[:-12], "fcs_data"),
            (FCS.replace(b"00007504", b"00007503"), "fcs_data"),
            (FCS.replace(b"$P2N", b"$P1N"), "fcs_text"),
            (FCS.replace(b"V1-A", b"    "), "fcs_text"),
            (FCS.replace(b"V1-A", b"\xffxyz"), "fcs_text"),
            (FCS.replace(b"$NEXTDATA|0", b"$NEXTDATA|1"), "fcs_unsupported"),
            (FCS.replace(b"$MODE|L", b"$MODE|A"), "fcs_unsupported"),
        ]:
            with self.subTest(code=code):
                self.rejected(bad, code)
        self.assertEqual(self.read(FCS), [row])

    def test_no_diagnostic_is_reflected(self):
        private = b"private-folder/private.FcS?secret=secret"
        for failure, code in [
            (FileNotFoundError(private), "inventory_unavailable"),
            (subprocess.SubprocessError(private), "inventory_failed"),
            (subprocess.TimeoutExpired(private, 180), "inventory_timeout"),
            (subprocess.CalledProcessError(1, private, stderr=private), "inventory_failed"),
            (subprocess.CalledProcessError(1, private, stderr=b"flow-project: Duplicate TEXT keyword " + private), "fcs_text"),
        ]:
            with self.subTest(code=code), patch.object(subprocess, "run", side_effect=failure):
                self.rejected(FCS, code)

    def test_reject_broken_or_incompatible_inventory_before_publication(self):
        row, = self.read(FCS)
        for output, code in [
            (b"not json", "inventory_failed"),
            (b"[]", "inventory_failed"),
            (b"[{}]", "inventory_failed"),
            (json.dumps([row, row]), "inventory_failed"),
            (json.dumps([dict(row, id="91")]), "inventory_failed"),
            (json.dumps([dict(row, events=-1)]), "inventory_failed"),
            (json.dumps([dict(row, events=33_333_334)]), "fcs_too_large"),
        ]:
            with self.subTest(code=code), patch.object(subprocess, "run") as run:
                run.return_value.stdout = output
                self.rejected(FCS, code)


if __name__ == "__main__":
    unittest.main()
