"""Invite-only registration and the existing site's owner console."""

import hmac
import re
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timezone
from urllib.parse import urlencode

from flask import abort, g, redirect, render_template, request, send_from_directory

import activity
import members
import spaces


GIB = 1024**3


def duration(seconds):
    hours, rem = divmod(seconds, 3600)
    return f"{hours:02d}:{rem // 60:02d}:{rem % 60:02d}"


def size(value):
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if value < 1024 or unit == "TiB":
            return f"{value:.2f}".rstrip("0").rstrip(".") + " " + unit
        value /= 1024


def number(field, maximum):
    value = request.form.get(field, "")
    if not re.fullmatch(r"[0-9]{1,7}", value) or not 1 <= int(value) <= maximum:
        raise ValueError("invalid_" + field)
    return int(value)


def overview(accounts, invites, now):
    enabled = [a for a in accounts if not a["disabled"]]
    unused = [i for i in invites if i["status"] == "active"]
    recent = sorted([a for a in accounts if a["activity"]["last_active"]],
                    key=lambda a: a["activity"]["last_active"], reverse=True)
    return dict(
        updated=now, enabled=len(enabled),
        active=sum(not a["disabled"] and a["activity"]["last_active"] >= now - 7*86400
                   for a in recent),
        recent=recent[:5], highest=sorted(accounts, key=lambda a: a["ratio"], reverse=True)[:5],
        near_limit=sum(a["used"] * 5 >= a["quota"] * 4 for a in accounts),
        used=sum(a["used"] for a in accounts), quota=sum(a["quota"] for a in accounts),
        storage={k: sum(a["storage"][k] for a in accounts) for k in ("inputs", "projects", "pending")},
        unused=len(unused), expiring=sum(i["expires"] <= now + 3*86400 for i in unused),
    )


def configure(app, state, account, database, session_id, folder_query):
    # Like login, the limiter is local to the one multi-threaded Gunicorn worker.
    # Registration attempts must never exhaust the sign-in budget.
    attempts = deque()
    lock = threading.Lock()
    signing_key = secrets.token_bytes(32)
    issue_forms = deque(maxlen=128)
    app.add_template_filter(size, "size")
    app.add_template_filter(duration, "duration")
    app.add_template_filter(lambda n: n // GIB, "gib")
    app.add_template_filter(
        lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M") if t else "—",
        "stamp",
    )

    @app.route("/register", methods=["GET", "POST"])
    def register():
        def page(error=None, status=200):
            return render_template(
                "login.html", register=True, error=error,
                registration_open=members.settings(state)["enabled"],
            ), status

        if request.method != "POST":
            return page()
        # The proxy hint can only tighten the site-wide ceiling. Keep a
        # short-lived bucket in memory, never an IP address in the database.
        address = request.headers.get("CF-Connecting-IP") or request.remote_addr or ""
        bucket = hmac.digest(signing_key, address.encode(), "sha256")
        with lock:
            now = time.monotonic()
            while attempts and attempts[0][0] <= now - 120:
                attempts.popleft()
            limited = len(attempts) >= 60 or sum(key == bucket for _, key in attempts) >= 12
            attempt = (now, bucket)
            if not limited:
                attempts.append(attempt)
        if limited:
            return page("too_many", 429)
        if not members.settings(state)["enabled"]:
            return page("registration_closed", 403)
        password = request.form.get("password", "")
        if password != request.form.get("confirm"):
            return page("mismatch", 400)
        try:
            members.register(state, request.form.get("username", "").strip(),
                             password, request.form.get("invite", ""))
        except ValueError as exc:
            return page(str(exc), 403 if str(exc) == "registration_closed" else 400)
        with lock:
            if attempt in attempts:
                attempts.remove(attempt)
        # Do not sign in over another tab's active account. Never put the
        # invitation, password or username in the redirect.
        query = folder_query()
        lang = request.args.get("lang")
        return redirect("/login" + query + ("&" if query else "?") + "registered=1"
                        + ("&lang=" + lang if lang in ("en", "zh") else ""), 303)

    def change_quota(uid, quota):
        if not re.fullmatch("[a-f0-9]{32}", uid):
            raise ValueError("unknown_user")
        root = state / "spaces" / uid
        if not (root / "library.sqlite").is_file():
            # A newly registered account has no personal files until login.
            members.set_quota(state, uid, quota)
            return
        with database(root) as db:
            db.execute("BEGIN IMMEDIATE")
            if quota < spaces.usage(root):
                raise ValueError("usage")
            members.set_quota(state, uid, quota)

    @app.get("/admin.js")
    def admin_script():
        if g.user["uid"] != "owner":
            abort(403)
        return send_from_directory(app.template_folder, "admin.js", mimetype="application/javascript")

    @app.route("/admin", methods=["GET", "POST"])
    def admin():
        if g.user["uid"] != "owner":
            abort(403)
        csrf = hmac.digest(signing_key, session_id().encode(), "sha256").hex()
        issued = error = None
        actions = {"settings": "settings", "issue": "invites", "revoke": "invites",
                   "quota": "users", "disable": "users", "enable": "users"}
        if request.method == "POST":
            if not secrets.compare_digest(request.form.get("csrf", "").encode(), csrf.encode()):
                abort(403)
            action = request.form.get("action")
            uid = request.form.get("uid", "")
            try:
                if action == "issue":
                    days, quota = number("days", 365), number("quota", 8388607) * GIB
                    # A refresh or double click must not create a second valid code.
                    with lock:
                        key = (csrf, request.form.get("nonce"))
                        if key not in issue_forms:
                            raise ValueError("invalid_request")
                        issue_forms.remove(key)
                    issued = members.issue(state, days, quota)
                elif action == "settings":
                    if request.form.get("enabled") not in (None, "1"):
                        raise ValueError("invalid_setting")
                    members.configure(state, "enabled" in request.form, number("quota", 8388607) * GIB)
                elif action == "revoke":
                    members.revoke_invite(state, request.form.get("id", ""))
                elif action == "quota":
                    change_quota(uid, number("quota", 8388607) * GIB)
                elif action in ("disable", "enable"):
                    members.set_disabled(state, uid, action == "disable")
                else:
                    raise ValueError("invalid_request")
            except ValueError as exc:
                error = str(exc)
            if not issued and not error:
                query = {"success": action}
                if request.args.get("lang") in ("en", "zh"):
                    query["lang"] = request.args["lang"]
                return redirect("/admin?" + urlencode(query) + "#" + actions[action], 303)

        nonce = secrets.token_urlsafe(24)
        with lock:
            issue_forms.append((csrf, nonce))
        owner = dict(name=account["name"], uid="owner", disabled=False, created=None,
                     quota=account.get("quota", members.DEFAULT_QUOTA))
        users = [owner, *members.list_users(state)]
        invites = members.list_invites(state)
        totals = activity.totals(state)
        for user in users:
            user["activity"] = totals.get(user["uid"], activity.EMPTY)
            root = state if user is owner else state / "spaces" / user["uid"]
            user["storage"] = (spaces.storage(root) if (root / "library.sqlite").is_file()
                               else dict(inputs=0, projects=0, pending=0))
            user["used"] = sum(user["storage"].values())
            user["ratio"] = user["used"] / user["quota"]
        success = request.args.get("success") if request.method == "GET" else None
        return render_template(
            "admin.html", csrf=csrf, nonce=nonce, settings=members.settings(state),
            owner=owner, users=users, summary=overview(users, invites, int(time.time())),
            invites=invites, issued=issued, error=error,
            success=success if success in actions else None,
        ), 400 if error else 200
