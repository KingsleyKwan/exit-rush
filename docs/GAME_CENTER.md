# Game Center online ranking（每關）

Exit Rush submits each clear to **Apple Game Center** on iOS. Web / Android are no-ops.

## Player flow

1. App boots → silent `PlayGames.initialize()` + `signIn({ silent: true })`.
2. On clear → local Top 10 **and** `submitScore` to the stage×character board.
3. Win screen **排行** → native Game Center UI for that board (falls back to local Top 10 if unsigned / unavailable).

Plugin: `@idleflowgames/capacitor-play-games` (Capacitor 8 / GameKit).

## Leaderboard ID scheme

```
com.kingsleykwan.exitrush.lb.{hero|mage|tech}.l{N}
```

Examples:

- `com.kingsleykwan.exitrush.lb.hero.l1` — 上班族 · L1
- `com.kingsleykwan.exitrush.lb.mage.l42` — 凱婷 · L42
- `com.kingsleykwan.exitrush.lb.tech.l100` — 裝備L · L100

**300 boards** (3 characters × 100 levels). Apple allows **500** only with **leaderboard sets** enabled (≤100 sets, ≤100 boards per set). Use **3 sets** (`hero` / `mage` / `tech`), 100 boards each.

Code: `src/native/gameCenter.ts` → `leaderboardId()`.

## Score encoding (low score wins)

ASC board: **Score Format = Integer**, **Sort = Low to High** (`scoreSortType: ASC`), submission type Best Score.

```
score = (3 - stars) × 10_000_000 + round(timeSec × 1000)
```

| Clear        | Score    |
|--------------|----------|
| 3★ 12.480 s  | 12480    |
| 2★ 10.000 s  | 10010000 |
| 1★ 9.000 s   | 20009000 |

3★ always ranks above 2★/1★; within the same star tier, faster time wins.

## App Store Connect checklist

1. App Store Connect → Exit Rush → **Game Center** → enable.
2. Enable **Leaderboard Sets**.
3. Create 3 sets (reference names `hero` / `mage` / `tech`; localized 上班族 / 凱婷 / 裝備L).
4. Create 300 classic leaderboards with the vendorIdentifier IDs above, Integer + Low→High, attach each to its set.
5. Add zh-Hant + en-US localizations (name + formatter suffix optional).
6. Include new Game Center components in the next App Review submission (first time with an app version).

Apple allows only **100 leaderboards outside sets** — the helper attaches each board to its character set immediately after create.

Helper (creates missing boards via ASC API when run on a machine with the API key):

```bash
python3 scripts/asc_game_center_leaderboards.py --dry-run
python3 scripts/asc_game_center_leaderboards.py
```

## Xcode / signing (Mac)

1. Target **App** → **Signing & Capabilities** → **+ Capability** → **Game Center**.
2. Confirm `com.apple.developer.game-center = true` in the entitlements file.
3. `npm run build && npx cap sync ios`, then archive as usual.

Sandbox: Settings → Game Center → Sandbox account on the device / Simulator.

## Files

| Path | Role |
|------|------|
| `src/native/gameCenter.ts` | IDs, score encode, submit / show |
| `src/game/Game.ts` | submit on clear |
| `src/ui/playScreens.ts` | win **排行** → online UI |
| `src/main.ts` | silent ensure on boot |
| `scripts/asc_game_center_leaderboards.py` | ASC create sets + boards |
