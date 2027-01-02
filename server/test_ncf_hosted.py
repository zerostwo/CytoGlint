"""Cache and reader limits using only disposable, synthetic source bytes."""

import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import ncf_hosted


class HostedSnapshotTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.addCleanup(ncf_hosted._snapshot.cache_clear)
        self.root = Path(root.name)
        self.file = self.root / "source.ncf"
        self.file.write_bytes(b"synthetic")
        self.row = dict(path=self.file.name, samples="[]", size=9,
                        digest=hashlib.sha256(b"synthetic").hexdigest())

    def personal_input(self):
        (self.root / "inputs").mkdir()
        (self.root / "cache").mkdir()
        path = self.file.rename(self.root / "inputs" / ("a" * 64))
        return path, ncf_hosted.input_receipt(self.root, path)

    @patch("ncf_hosted._boot_id", "test-boot")
    def test_restart_reuses_only_immutable_personal_input_on_same_boot(self):
        path, receipt = self.personal_input()
        token = ncf_hosted.verify_sample(path, self.row, input_root=self.root)
        self.assertEqual(receipt.stat().st_size, 32)
        self.assertEqual(receipt.stat().st_mode & 0o077, 0)
        ncf_hosted._verified.clear()
        with patch("ncf_hosted.hashlib.file_digest", side_effect=AssertionError):
            self.assertEqual(ncf_hosted.verify_sample(path, self.row, input_root=self.root), token)
        ncf_hosted._verified.clear()
        with patch("ncf_hosted.subprocess.run", return_value=subprocess.CompletedProcess(
                [], 0, stdout=b"ok")) as reader:
            ncf_hosted.snapshot(path, self.row, input_root=self.root)
            self.assertEqual(json.loads(reader.call_args.kwargs["input"])["verifiedStat"], list(token[2:]))
        ncf_hosted._verified.clear()
        with self.assertRaises(FileNotFoundError):
            ncf_hosted.verify_sample(path, dict(self.row, digest="5"*64), input_root=self.root)
        # Same bytes length and mtime, new inode.
        replacement = self.root / "replace"
        replacement.write_bytes(b"synthEtic")
        os.utime(replacement, ns=(token[-2], token[-2]))
        replacement.replace(path)
        with self.assertRaises(FileNotFoundError):
            ncf_hosted.verify_sample(path, self.row, input_root=self.root)

    def test_restart_rechecks_unavailable_or_stale_receipts(self):
        path, receipt = self.personal_input()
        with patch("ncf_hosted._boot_id", "first"):
            ncf_hosted.verify_sample(path, self.row, input_root=self.root)
        for case in ("boot", "no-boot", "malformed", "missing", "other-space"):
            with self.subTest(case=case):
                ncf_hosted._verified.clear()
                root = self.root if case != "other-space" else self.root / "another"
                if case == "malformed":
                    receipt.write_bytes(b"0" * 32)
                elif case == "missing":
                    receipt.unlink()
                boot = "" if case == "no-boot" else "second"
                with patch("ncf_hosted._boot_id", boot), patch(
                        "ncf_hosted.hashlib.file_digest", wraps=hashlib.file_digest) as verify:
                    ncf_hosted.verify_sample(path, self.row, input_root=root)
                    verify.assert_called_once()
        self.assertIsNone(ncf_hosted.input_receipt(self.root, self.root / "cache" / path.name))

    def test_oversized_graph_inventory_only_allows_guarded_raw_reads(self):
        self.row["samples"] = json.dumps(["a" * (2*1024**2)])
        with patch("ncf_hosted.subprocess.run") as reader:
            with self.assertRaisesRegex(ncf_hosted.AnalysisUnavailable, "acquisitions"):
                ncf_hosted.snapshot(self.file, self.row)
            self.file.write_bytes(b"synthEtic")
            with self.assertRaises(FileNotFoundError):
                ncf_hosted.snapshot(self.file, self.row)
            reader.assert_not_called()

    def test_warm_result_does_not_wait_for_an_unrelated_cold_worker(self):
        response = subprocess.CompletedProcess([], 0, stdout=b"verified")
        with patch("ncf_hosted.subprocess.run", return_value=response) as reader:
            self.assertEqual(ncf_hosted.snapshot(self.file, self.row), b"verified")
            with concurrent.futures.ThreadPoolExecutor(1) as executor:
                with ncf_hosted._analysis_lock:
                    result = executor.submit(ncf_hosted.snapshot, self.file, self.row)
                    self.assertEqual(result.result(timeout=2), b"verified")
            reader.assert_called_once()

    def test_large_raw_roster_keeps_every_identity_in_the_worker_budget(self):
        rows = [dict(id=str(i), sc=str(10000+i), name="Similar", events=32) for i in range(10000)]
        full = json.dumps([dict(t, labels=["x"*250]) for t in rows])
        reduced = ncf_hosted._reader_inventory(full)
        self.assertLess(len(reduced), 2*1024**2)
        self.assertEqual(json.loads(reduced), rows)
        self.assertIsNone(ncf_hosted._reader_inventory(json.dumps([dict(rows[0], labels=["x"*2**22])])))

    def test_rejected_analysis_with_verified_mapping_is_cached_by_exact_identity(self):
        rows = [{"id":"1", "sc":"1", "groupId":"8"}]
        response = subprocess.CompletedProcess([], 2, stdout=json.dumps(rows).encode(), stderr=b"gates")
        with patch("ncf_hosted.subprocess.run", return_value=response) as reader:
            for _ in range(2):
                with self.assertRaises(ncf_hosted.AnalysisUnavailable) as problem:
                    ncf_hosted.snapshot(self.file, self.row)
                self.assertEqual(problem.exception.specimens, rows)
            reader.assert_called_once()
            with patch("ncf_hosted.hashlib.file_digest", side_effect=AssertionError):
                ncf_hosted.verify_sample(self.file, self.row)
            self.file.write_bytes(b"synThetic")
            with self.assertRaises(FileNotFoundError):
                ncf_hosted.verify_sample(self.file, self.row)

    def test_unverified_failure_is_not_a_positive_cache_entry(self):
        self.row["digest"] = "5"*64
        response = subprocess.CompletedProcess([], 2, stdout=b"", stderr=b"experiment")
        with patch("ncf_hosted.subprocess.run", return_value=response):
            with self.assertRaises(ncf_hosted.AnalysisUnavailable):
                ncf_hosted.snapshot(self.file, self.row)
            with self.assertRaises(FileNotFoundError):
                ncf_hosted.verify_sample(self.file, self.row)
