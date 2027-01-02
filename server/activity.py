"""Account totals only. Never retain a stream of individual browser events."""

import time

import members


SESSION_GAP_MS = 30 * 60 * 1000
MAX_INTERVAL_MS = 30_000
EMPTY = dict(logins=0, sessions=0, seconds=0, last_active=None, last_login=None)


def initialize(state):
    with members.registry(state) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS account_activity(
                uid TEXT PRIMARY KEY,
                logins INTEGER NOT NULL DEFAULT 0,
                last_login INTEGER,
                sessions INTEGER NOT NULL DEFAULT 0,
                active_ms INTEGER NOT NULL DEFAULT 0,
                last_active_ms INTEGER,
                counted_through_ms INTEGER
            )
        """)


def logged_in(state, uid):
    with members.registry(state) as db:
        db.execute("""
            INSERT INTO account_activity(uid, logins, last_login) VALUES (?, 1, ?)
            ON CONFLICT(uid) DO UPDATE SET logins=logins+1,
                last_login=excluded.last_login
        """, (uid, int(time.time())))


def report(state, uid, active_ms):
    if type(active_ms) is not int or not 0 <= active_ms <= MAX_INTERVAL_MS:
        raise ValueError("invalid activity interval")
    with members.registry(state) as db:
        # Serialize all tabs and devices for an account. Only credit the part
        # of this interval that falls after the last credited interval. Never
        # backfill a gap from a stale, backgrounded or disconnected browser.
        db.execute("BEGIN IMMEDIATE")
        now = time.time_ns() // 1_000_000
        row = db.execute(
            "SELECT last_active_ms, counted_through_ms FROM account_activity WHERE uid=?", (uid,)
        ).fetchone()
        last = row["last_active_ms"] if row else None
        if last is not None and now < last:
            return
        new_session = last is None or now - last >= SESSION_GAP_MS
        # A new tab's focus report (0 ms) can arrive just before the previous
        # tab's final interval. Do not discard that time on a quick switch.
        counted = now if new_session else row["counted_through_ms"]
        elapsed = min(now - counted, active_ms)
        db.execute("""
            INSERT INTO account_activity(uid, sessions, active_ms, last_active_ms, counted_through_ms)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(uid) DO UPDATE SET sessions=sessions+excluded.sessions,
                active_ms=active_ms+excluded.active_ms, last_active_ms=excluded.last_active_ms,
                counted_through_ms=excluded.counted_through_ms
        """, (uid, int(new_session), elapsed, now, now if active_ms else counted))


def totals(state, uid=None):
    where, args = (" WHERE uid=?", (uid,)) if uid is not None else ("", ())
    with members.registry(state) as db:
        return {
            uid: dict(logins=logins, sessions=sessions, seconds=seconds,
                      last_login=login, last_active=active)
            for uid, logins, sessions, seconds, login, active in db.execute("""
                SELECT uid, logins, sessions, active_ms / 1000,
                       last_login, last_active_ms / 1000 FROM account_activity
            """ + where, args)
        }
