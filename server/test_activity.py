"""Synthetic activity, overlapping browsers and upgrade compatibility."""
import concurrent.futures
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import activity
import members
from administration import duration


class AccountActivity(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        members.initialize(self.root)
        activity.initialize(self.root)

    def report(self, wall_ms, elapsed):
        with patch.object(activity.time, "time_ns", return_value=wall_ms * 1_000_000):
            activity.report(self.root, "owner", elapsed)

    def test_overlap_idle_and_clock_changes(self):
        self.report(1000, 20000)  # first report establishes the start
        self.report(21000, 0)  # another tab received focus first
        self.report(21000, 20000)
        self.report(21500, 20000)  # same time period in another tab
        self.report(21000, 20000)  # clock stepped back
        self.report(42000, 19500)
        self.report(52000, 0)
        self.report(52000 + activity.SESSION_GAP_MS - 1, 0)
        row = activity.totals(self.root)["owner"]
        self.assertEqual((row["seconds"], row["sessions"]), (40, 1))
        resume = 51999 + 2 * activity.SESSION_GAP_MS
        self.report(resume, 30000)
        self.report(resume + 5000, 5000)
        row = activity.totals(self.root)["owner"]
        self.assertEqual((row["seconds"], row["sessions"]), (45, 2))
        self.assertEqual(row["last_active"], (resume + 5000) // 1000)
        self.assertEqual(duration(123 * 3600 + 64), "123:01:04")

    def test_concurrent_logins_and_tabs_do_not_lose_or_duplicate_time(self):
        self.report(10000, 0)
        def visit(_):
            activity.logged_in(self.root, "owner")
            activity.report(self.root, "owner", 20000)

        with patch.object(activity.time, "time_ns", return_value=30_000_000_000):
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as executor:
                list(executor.map(visit, range(12)))
        activity.initialize(self.root)
        row = activity.totals(self.root)["owner"]
        self.assertEqual((row["logins"], row["sessions"], row["seconds"]), (12, 1, 20))
        with members.registry(self.root) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM account_activity").fetchone()[0], 1)
