"""Optional Cloudflare tunnel integration. No credentials or automatic registration."""

import copy
import json
import re
import tempfile


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def configure(call, account, tunnel, *, zone, domain, service, backup_dir):
    """Apply one route through the caller's authenticated provider adapter."""
    require(re.fullmatch(r"[a-z0-9.-]+", zone) and re.fullmatch(r"[a-z0-9.-]+", domain)
            and domain.endswith("." + zone), "Invalid public host or zone")
    zones = call("GET", "/zones?name=" + zone)
    require(
        len(zones) == 1
        and zones[0]["account"]["id"] == account
        and zones[0]["status"] == "active",
        "Check zone account and permissions",
    )
    dns = f"/zones/{zones[0]['id']}/dns_records"
    records = dns + "?name=" + domain
    target = tunnel + ".cfargotunnel.com"

    def established():
        rows = call("GET", records)
        if not rows:
            return False
        require(
            len(rows) == 1
            and rows[0]["type"] == "CNAME"
            and rows[0]["content"].rstrip(".") == target
            and rows[0]["proxied"],
            "Conflicting DNS record, refusing to change it",
        )
        return True

    established()
    route = f"/accounts/{account}/cfd_tunnel/{tunnel}/configurations"
    before = call("GET", route)
    config = copy.deepcopy(before["config"])
    rules = config["ingress"]
    require(
        rules and not rules[-1].get("hostname") and not rules[-1].get("path"),
        "Cannot identify fallback route",
    )
    existing = [r for r in rules if r.get("hostname") == domain]
    rule = {"hostname": domain, "service": service}
    if existing:
        require(
            len(existing) == 1
            and existing[0]["service"] == service
            and not existing[0].get("path"),
            "Conflicting tunnel rule",
        )
    else:
        require(
            not any(
                r.get("hostname") in ("*", "*." + zone) or not r.get("hostname")
                for r in rules[:-1]
            ),
            "Review wildcard routes before continuing",
        )
        with tempfile.NamedTemporaryFile(
            "w", dir=backup_dir, prefix="previous-", suffix=".json", delete=False
        ) as f:
            json.dump(before, f)
        rules.insert(-1, rule)
        check = call("GET", route)
        require(
            check["version"] == before["version"]
            and check["config"] == before["config"],
            "Concurrent tunnel update",
        )
        call("PUT", route, {"config": config})
        after = call("GET", route)["config"]["ingress"]
        require(
            [(r.get("hostname"), r.get("path"), r["service"]) for r in after]
            == [(r.get("hostname"), r.get("path"), r["service"]) for r in rules],
            "Unexpected ingress result, DNS not created",
        )
    if not established():
        call(
            "POST",
            dns,
            {
                "type": "CNAME",
                "name": domain,
                "content": target,
                "proxied": True,
                "ttl": 1,
            },
        )
    require(established(), "DNS readback failed")
