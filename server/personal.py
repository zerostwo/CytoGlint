"""Private, optional profile fields. The login name still identifies every analysis."""
import unicodedata

from flask import abort, g, jsonify, request

import activity
import spaces


def profile(db):
    # Also works for an old session which hasn't signed in since the upgrade.
    db.execute("""
        CREATE TABLE IF NOT EXISTS personal_profile(
          id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL,
          display_name TEXT NOT NULL, organization TEXT NOT NULL
        )
    """)
    row = db.execute("SELECT display_name, organization, revision FROM personal_profile WHERE id=1").fetchone()
    name, organization, revision = row or ("", "", 0)
    return dict(displayName=name, organization=organization, revision=revision)


def field(value, length):
    if (not isinstance(value, str) or len(value) > length or
            any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in value)):
        abort(400)
    return value.strip()


def configure(app, state, database, clouds):
    @app.route("/api/account", methods=["GET", "POST"])
    def personal_account():
        uid = g.user["uid"]
        if request.headers.get("X-Flow-Space") != uid:
            abort(401)
        if request.method == "POST":
            if not request.content_length or request.content_length > 4096:
                abort(400)
            data = request.get_json(silent=True)
            if (not isinstance(data, dict) or data.keys() != {"displayName", "organization", "revision"}
                    or type(data["revision"]) is not int or data["revision"] < 0):
                abort(400)
            name = field(data["displayName"], 64)
            org = field(data["organization"], 100)
            with database() as db:
                db.execute("BEGIN IMMEDIATE")
                current = profile(db)
                if current["revision"] != data["revision"]:
                    return jsonify(error="profile_changed"), 409
                db.execute("""
                    INSERT INTO personal_profile VALUES(1, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,
                      display_name=excluded.display_name, organization=excluded.organization
                """, (current["revision"]+1, name, org))
                return jsonify(profile(db))
        with database() as db:
            info = profile(db)
        storage = spaces.storage(g.home)
        return jsonify(
            username=g.user["name"], role="owner" if uid == "owner" else "member", profile=info,
            storage=dict(**storage, used=sum(storage.values()), quota=g.user["quota"]),
            activity=activity.totals(state, uid).get(uid, activity.EMPTY),
            linked=[name for name, provider in clouds.status().items() if provider["linked"]],
        )
