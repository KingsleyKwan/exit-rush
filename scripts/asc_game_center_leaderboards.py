#!/usr/bin/env python3
"""Create Exit Rush Game Center leaderboard sets + per-stage×character boards via ASC API.

Requires AuthKey_8GYAY3DWT3.p8 (same as other ASC scripts).

  python3 scripts/asc_game_center_leaderboards.py --dry-run
  python3 scripts/asc_game_center_leaderboards.py

Id scheme: com.kingsleykwan.exitrush.lb.{hero|mage|tech}.l{1..100}
Score: Integer, ASC (low wins) — matches src/native/gameCenter.ts encodeGcScore.

IMPORTANT: Apple allows only 100 boards outside sets. Each new board is attached
to its character set immediately after create.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import jwt
import requests

KEY_ID = "8GYAY3DWT3"
ISSUER = "254f7807-4fbd-4d95-9033-68ba3e798c9d"
P8 = Path.home() / ".appstoreconnect/private_keys/AuthKey_8GYAY3DWT3.p8"
APP_ID = "6821815598"
BUNDLE = "com.kingsleykwan.exitrush"
BASE = "https://api.appstoreconnect.apple.com"

CHARS = [
    ("hero", "上班族", "Office Worker"),
    ("mage", "凱婷", "Katie"),
    ("tech", "裝備L", "Gear L"),
]


def token() -> str:
    now = int(time.time())
    payload = {"iss": ISSUER, "iat": now, "exp": now + 19 * 60, "aud": "appstoreconnect-v1"}
    return jwt.encode(payload, P8.read_text(), algorithm="ES256", headers={"alg": "ES256", "kid": KEY_ID})


def api(method: str, path: str, body: dict | None = None, tok: str | None = None) -> requests.Response:
    t = tok or token()
    headers = {"Authorization": f"Bearer {t}", "Content-Type": "application/json"}
    url = path if path.startswith("http") else f"{BASE}{path}"
    return requests.request(method, url, headers=headers, json=body, timeout=60)


def vendor_id(char: str, level: int) -> str:
    return f"{BUNDLE}.lb.{char}.l{level}"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--levels", type=int, default=100, help="1..N (default 100)")
    args = ap.parse_args()
    levels = range(1, max(1, min(100, args.levels)) + 1)

    if not P8.exists():
        print(f"Missing API key: {P8}", file=sys.stderr)
        return 2

    tok = token()
    print(f"App {APP_ID} ({BUNDLE}) — {len(CHARS)} sets × {len(list(levels))} boards", flush=True)

    r = api("GET", f"/v1/apps/{APP_ID}/gameCenterDetail", tok=tok)
    data = r.json().get("data") if r.status_code == 200 else None
    if not data:
        print("No gameCenterDetail — creating…", flush=True)
        cr = api(
            "POST",
            "/v1/gameCenterDetails",
            {
                "data": {
                    "type": "gameCenterDetails",
                    "relationships": {"app": {"data": {"type": "apps", "id": APP_ID}}},
                }
            },
            tok=tok,
        )
        if cr.status_code not in (200, 201):
            print("create gameCenterDetail failed:", cr.status_code, cr.text[:500], file=sys.stderr)
            return 1
        detail_id = cr.json()["data"]["id"]
    elif isinstance(data, list):
        detail_id = data[0]["id"]
    else:
        detail_id = data["id"]
    print(f"gameCenterDetail: {detail_id}", flush=True)

    existing_ids: set[str] = set()
    id_by_vendor: dict[str, str] = {}
    url = f"/v1/gameCenterDetails/{detail_id}/gameCenterLeaderboards?limit=200"
    while url:
        rr = api("GET", url, tok=tok)
        if rr.status_code != 200:
            print("list boards:", rr.status_code, rr.text[:600], flush=True)
            break
        payload = rr.json()
        for row in payload.get("data") or []:
            vid = (row.get("attributes") or {}).get("vendorIdentifier")
            if vid:
                existing_ids.add(vid)
                id_by_vendor[vid] = row["id"]
        url = (payload.get("links") or {}).get("next")
    print(f"Existing vendor IDs: {len(existing_ids)}", flush=True)

    set_ids: dict[str, str] = {}
    rs = api("GET", f"/v1/gameCenterDetails/{detail_id}/gameCenterLeaderboardSets?limit=50", tok=tok)
    if rs.status_code == 200:
        for row in rs.json().get("data") or []:
            ref = (row.get("attributes") or {}).get("referenceName") or ""
            for cid, _, _ in CHARS:
                if ref == cid or ref.endswith(cid):
                    set_ids[cid] = row["id"]
    else:
        print("list sets:", rs.status_code, rs.text[:400], flush=True)

    planned_sets = [cid for cid, _, _ in CHARS if cid not in set_ids]
    planned_boards = sum(
        1 for cid, _, _ in CHARS for lv in levels if vendor_id(cid, lv) not in existing_ids
    )
    print(f"To create: {len(planned_sets)} sets, {planned_boards} boards", flush=True)
    if args.dry_run:
        return 0

    for cid, zh, en in CHARS:
        if cid in set_ids:
            continue
        body = {
            "data": {
                "type": "gameCenterLeaderboardSets",
                "attributes": {"referenceName": cid, "vendorIdentifier": f"{BUNDLE}.set.{cid}"},
                "relationships": {
                    "gameCenterDetail": {"data": {"type": "gameCenterDetails", "id": detail_id}}
                },
            }
        }
        cr = api("POST", "/v1/gameCenterLeaderboardSets", body, tok=tok)
        print(f"set {cid}: {cr.status_code}", flush=True)
        if cr.status_code in (200, 201):
            set_ids[cid] = cr.json()["data"]["id"]
            sid = set_ids[cid]
            for loc, name in (("zh-Hant", zh), ("en-US", en)):
                api(
                    "POST",
                    "/v1/gameCenterLeaderboardSetLocalizations",
                    {
                        "data": {
                            "type": "gameCenterLeaderboardSetLocalizations",
                            "attributes": {"locale": loc, "name": name},
                            "relationships": {
                                "gameCenterLeaderboardSet": {
                                    "data": {"type": "gameCenterLeaderboardSets", "id": sid}
                                }
                            },
                        }
                    },
                    tok=tok,
                )
        else:
            print(cr.text[:500], flush=True)

    # Re-attach any existing orphans into sets (needed after a partial run)
    attached = 0
    for cid, _, _ in CHARS:
        sid = set_ids.get(cid)
        if not sid:
            continue
        for lv in levels:
            vid = vendor_id(cid, lv)
            bid = id_by_vendor.get(vid)
            if not bid:
                continue
            r = api(
                "POST",
                f"/v1/gameCenterLeaderboardSets/{sid}/relationships/gameCenterLeaderboards",
                {"data": [{"type": "gameCenterLeaderboards", "id": bid}]},
                tok=tok,
            )
            if r.status_code in (200, 201, 204, 409):
                attached += 1
            if attached % 50 == 0 and attached:
                tok = token()
    print(f"Re-attach pass: {attached}", flush=True)

    created = 0
    errors = 0
    for cid, zh, en in CHARS:
        sid = set_ids.get(cid)
        if not sid:
            print(f"No set for {cid} — skip boards", flush=True)
            continue
        for lv in levels:
            vid = vendor_id(cid, lv)
            if vid in existing_ids:
                continue
            body = {
                "data": {
                    "type": "gameCenterLeaderboards",
                    "attributes": {
                        "defaultFormatter": "INTEGER",
                        "referenceName": f"{cid} L{lv}",
                        "vendorIdentifier": vid,
                        "submissionType": "BEST_SCORE",
                        "scoreSortType": "ASC",
                    },
                    "relationships": {
                        "gameCenterDetail": {
                            "data": {"type": "gameCenterDetails", "id": detail_id}
                        }
                    },
                }
            }
            cr = api("POST", "/v1/gameCenterLeaderboards", body, tok=tok)
            if cr.status_code not in (200, 201):
                print(f"FAIL {vid}: {cr.status_code} {cr.text[:300]}", flush=True)
                errors += 1
                time.sleep(0.4)
                continue
            bid = cr.json()["data"]["id"]
            # Attach IMMEDIATELY — Apple caps unset boards at 100
            api(
                "POST",
                f"/v1/gameCenterLeaderboardSets/{sid}/relationships/gameCenterLeaderboards",
                {"data": [{"type": "gameCenterLeaderboards", "id": bid}]},
                tok=tok,
            )
            for loc, name in (("zh-Hant", f"{zh} · 第{lv}關"), ("en-US", f"{en} · Level {lv}")):
                api(
                    "POST",
                    "/v1/gameCenterLeaderboardLocalizations",
                    {
                        "data": {
                            "type": "gameCenterLeaderboardLocalizations",
                            "attributes": {"locale": loc, "name": name},
                            "relationships": {
                                "gameCenterLeaderboard": {
                                    "data": {"type": "gameCenterLeaderboards", "id": bid}
                                }
                            },
                        }
                    },
                    tok=tok,
                )
            existing_ids.add(vid)
            created += 1
            if created % 10 == 0:
                print(f"… created {created}", flush=True)
                tok = token()

    print(json.dumps({"created": created, "errors": errors, "sets": set_ids}, ensure_ascii=False), flush=True)
    return 0 if errors == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
