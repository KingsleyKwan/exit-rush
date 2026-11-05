#!/usr/bin/env python3
"""Create Exit Rush Game Center leaderboard sets + per-stage×character boards via ASC API.

Requires AuthKey_8GYAY3DWT3.p8 (same as other ASC scripts).

  python3 scripts/asc_game_center_leaderboards.py --dry-run
  python3 scripts/asc_game_center_leaderboards.py

Id scheme: com.kingsleykwan.exitrush.lb.{hero|mage|tech}.l{1..100}
Score: Integer, ASC (low wins) — matches src/native/gameCenter.ts encodeGcScore.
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
LEVELS = range(1, 101)


def token() -> str:
    now = int(time.time())
    payload = {"iss": ISSUER, "iat": now, "exp": now + 19 * 60, "aud": "appstoreconnect-v1"}
    key = P8.read_text()
    return jwt.encode(payload, key, algorithm="ES256", headers={"alg": "ES256", "kid": KEY_ID})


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
    print(f"App {APP_ID} ({BUNDLE}) — {len(CHARS)} sets × {len(list(levels))} boards")

    # Resolve gameCenterDetail for the app (create if missing)
    r = api("GET", f"/v1/apps/{APP_ID}/gameCenterDetail", tok=tok)
    data = r.json().get("data") if r.status_code == 200 else None
    if not data:
        print("No gameCenterDetail — creating…")
        cr = api(
            "POST",
            "/v1/gameCenterDetails",
            {
                "data": {
                    "type": "gameCenterDetails",
                    "relationships": {
                        "app": {"data": {"type": "apps", "id": APP_ID}}
                    },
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
    print(f"gameCenterDetail: {detail_id}")

    # List existing leaderboards
    existing_ids: set[str] = set()
    url = f"/v1/gameCenterDetails/{detail_id}/gameCenterLeaderboards?limit=200"
    while url:
        rr = api("GET", url, tok=tok)
        if rr.status_code != 200:
            print("list boards:", rr.status_code, rr.text[:600])
            break
        payload = rr.json()
        for row in payload.get("data") or []:
            vid = (row.get("attributes") or {}).get("vendorIdentifier")
            if vid:
                existing_ids.add(vid)
        next_link = (payload.get("links") or {}).get("next")
        url = next_link

    print(f"Existing vendor IDs: {len(existing_ids)}")

    # Leaderboard sets
    set_ids: dict[str, str] = {}
    rs = api("GET", f"/v1/gameCenterDetails/{detail_id}/gameCenterLeaderboardSets?limit=50", tok=tok)
    if rs.status_code == 200:
        for row in rs.json().get("data") or []:
            ref = (row.get("attributes") or {}).get("referenceName") or ""
            for cid, _, _ in CHARS:
                if ref == cid or ref.endswith(cid):
                    set_ids[cid] = row["id"]
    else:
        print("list sets:", rs.status_code, rs.text[:400])

    planned = []
    for cid, zh, en in CHARS:
        if cid not in set_ids:
            planned.append(("set", cid, zh, en))
        for lv in levels:
            vid = vendor_id(cid, lv)
            if vid not in existing_ids:
                planned.append(("board", cid, lv, vid, zh, en))

    print(f"To create: {sum(1 for p in planned if p[0]=='set')} sets, {sum(1 for p in planned if p[0]=='board')} boards")
    if args.dry_run:
        for p in planned[:12]:
            print(" ", p)
        if len(planned) > 12:
            print(f"  … +{len(planned)-12} more")
        return 0

    # Create sets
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
        # v2 endpoint fallback
        if cr.status_code not in (200, 201):
            cr = api("POST", "/v2/gameCenterLeaderboardSets", body, tok=tok)
        print(f"set {cid}: {cr.status_code}")
        if cr.status_code in (200, 201):
            set_ids[cid] = cr.json()["data"]["id"]
            # localizations
            sid = set_ids[cid]
            for loc, name in (("zh-Hant", zh), ("en-US", en)):
                loc_body = {
                    "data": {
                        "type": "gameCenterLeaderboardSetLocalizations",
                        "attributes": {"locale": loc, "name": name},
                        "relationships": {
                            "gameCenterLeaderboardSet": {
                                "data": {"type": "gameCenterLeaderboardSets", "id": sid}
                            }
                        },
                    }
                }
                api("POST", "/v1/gameCenterLeaderboardSetLocalizations", loc_body, tok=tok)
        else:
            print(cr.text[:500])

    created = 0
    errors = 0
    for cid, zh, en in CHARS:
        for lv in levels:
            vid = vendor_id(cid, lv)
            if vid in existing_ids:
                continue
            ref = f"{cid} L{lv}"
            body = {
                "data": {
                    "type": "gameCenterLeaderboards",
                    "attributes": {
                        "defaultFormatter": "INTEGER",
                        "referenceName": ref,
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
                print(f"FAIL {vid}: {cr.status_code} {cr.text[:300]}")
                errors += 1
                time.sleep(0.2)
                continue
            bid = cr.json()["data"]["id"]
            created += 1
            # localizations
            st_zh = f"{zh} · 第{lv}關"
            st_en = f"{en} · Level {lv}"
            for loc, name in (("zh-Hant", st_zh), ("en-US", st_en)):
                loc_body = {
                    "data": {
                        "type": "gameCenterLeaderboardLocalizations",
                        "attributes": {"locale": loc, "name": name},
                        "relationships": {
                            "gameCenterLeaderboard": {
                                "data": {"type": "gameCenterLeaderboards", "id": bid}
                            }
                        },
                    }
                }
                api("POST", "/v1/gameCenterLeaderboardLocalizations", loc_body, tok=tok)
            # attach to set
            sid = set_ids.get(cid)
            if sid:
                rel = {
                    "data": [{"type": "gameCenterLeaderboards", "id": bid}]
                }
                api(
                    "POST",
                    f"/v1/gameCenterLeaderboardSets/{sid}/relationships/gameCenterLeaderboards",
                    rel,
                    tok=tok,
                )
            if created % 25 == 0:
                print(f"… created {created}")
                tok = token()  # refresh
            time.sleep(0.05)

    print(json.dumps({"created": created, "errors": errors, "sets": set_ids}, ensure_ascii=False))
    return 0 if errors == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
