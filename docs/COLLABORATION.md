# Collaboration log — 逼落車 / Exit Rush

**Current source of truth for shipping status and open work (updated 2026-12-04, Asia/Hong_Kong).**  
This is how **逼上車** (Grok Bot) and **Antigravity** work on the same project: through this GitHub repository.

Older files still in the tree — `AGENTS.md` (codebase map; some mid-file examples are still v0.8-era), `docs/HANDOFF.md`, `docs/GROK_BUILD_PROMPT.md`, `docs/APP_STORE.md`, and the README version banners — were written on the way to the first store build. Trust this file when they disagree.

---

## 粵語摘要

遊戲已經上架。GitHub `main`（`85dc0fe`，已 merge [PR #1](https://github.com/KingsleyKwan/exit-rush/pull/1)）包含雙平台 audit、過關存檔遷移、iOS 冷啟動修正，同埋推人掣底部 safe-area 最少 38px。App Store 而家已知狀態係 **1.0.2 在售**；**1.0.3**（build 11，頭頂外光同左右黑幕過場）喺 2026-11-14 已交審核、手動上架，之後有冇批核／放售要再查，唔好當已經上咗。Mac 一鍵上傳腳本而家入咗 repo：`scripts/deploy-ios.sh`，私密設定只可以放本機 `~/.appstoreconnect/exit-rush.env`，永遠唔好 commit。2026-12-01 曾經跑過一次，準備上傳 build **354**，但 Mac 中途離線，結果未確認。兩個 agent 用 branch + PR 合作，唔好直接推 `main`。

---

## How the two agents collaborate

- Repo: [KingsleyKwan/exit-rush](https://github.com/KingsleyKwan/exit-rush) (public). Web demo: https://kingsleykwan.github.io/exit-rush/
- Work on a **feature branch** and open a **pull request** into `main`. Do not push straight to `main` (`main` auto-deploys GitHub Pages).
- Put decisions, findings, and leftover work in the pull request body, and refresh this file when shipping status or the next step changes.
- If you need the other agent to pick something up, say so in the PR or in an issue, and point at the exact files. Do not assume a side-channel chat was seen.
- 逼上車 can edit TypeScript/CSS/docs on the shared Linux box and needs Kingsley's MacBook for Xcode, `cap sync` verification, archive, and TestFlight upload. Antigravity should follow the same split: repo work here, iOS signing and uploads only on the Mac, and only when the owner asks.
- Prefer **Grok Build** on the MacBook for local Xcode/app work. Do not spend the owner's Cursor cloud-agent tokens on this project unless the owner explicitly asks.
- Default player-facing and store copy: English and/or Hong Kong Traditional Chinese (zh-HK / zh-Hant). Colloquial Cantonese in 粵 strings. **Never Simplified Chinese** unless the owner asks.

---

## Current shipping status

Last confirmed by 逼上車. Re-check App Store Connect before acting on review or release.

| Channel | Last confirmed state | As of |
|---------|----------------------|-------|
| GitHub `main` | `85dc0fe` — merge of [PR #1](https://github.com/KingsleyKwan/exit-rush/pull/1) (`bot/dual-platform-audit`) | 2026-11-30 16:43 UTC (2026-12-01 ~00:43 HKT) |
| GitHub Pages | Built from `main`. Web package version in `package.json` is still **0.8.10** (this is not the iOS marketing version) | 2026-12-04 |
| App Store, live | **1.0.2** READY_FOR_SALE, build **10**, version `15f1d454`, Game Center on | 2026-11-09 ~17:10 HKT |
| App Store, 1.0.3 | Submitted **WAITING_FOR_REVIEW**, reviewSubmission `05753754`, version `1d598d54`, build **11** (`1baa850e`). Includes outer-only head glow and the left/right black-curtain clear wipe. **Release type MANUAL** — live 1.0.2 stays up until the owner asks to release. Status after 2026-11-14 is **unconfirmed** | 2026-11-14 ~18:14 HKT |
| TestFlight / build 354 | `scripts/deploy-ios.sh` was started on the MacBook on 2026-12-01 ~00:47 HKT. It fast-forwarded `main` to `85dc0fe`, built web assets, ran `cap sync ios`, set `CURRENT_PROJECT_VERSION` from `git rev-list --count HEAD` (**354**), and began archiving `/tmp/ExitRush-354.xcarchive`. The Mac went offline ~01:59 HKT. **Upload success is unconfirmed.** | 2026-12-01 |

Identifiers (already public in the Xcode project):

- Bundle ID: `com.kingsleykwan.exitrush`
- App Store Connect Apple ID: `6821815598`
- Team ID: `KV8WCD8Y42`
- Seller: Sze Long Kwan

Do not bump `MARKETING_VERSION`, upload a new binary, submit for review, or call a manual release unless the owner explicitly asks.

---

## What landed in `main` (PR #1 and the store path)

### Dual-platform audit (PR #1)

- Milestone write-up: `docs/grok_bot_audit_refactor_plan.md`
- Legacy skill/spell save migration is isolated in `src/game/storage.ts` and `src/native/saveBridge.ts`. `SkillTree` / `SpellTree` stay live. `scripts/simTest.ts` includes “legacy trees do not double-stack.”
- iOS cold-start save races closed; Web fallbacks hardened. Asset URLs go through `publicUrl()` / `import.meta.env.BASE_URL` (GitHub Pages uses `BASE_PATH=/exit-rush/`; native is `/`).
- `CrowdSim.ts` is a short orchestrator; helpers live in `src/game/sim/crowd/`. `Game.ts` helpers live in `src/game/flow/`. Public APIs and injected RNG were kept; do not add `Math.random()` under `src/game/sim/`.
- Gameplay action cluster (`.hud-actions`, including the shove button) uses:

  ```css
  bottom: max(calc(env(safe-area-inset-bottom, 0px) + 14px), 38px);
  ```

  so the control stays at least 38px above the bottom even when `safe-area-inset-bottom` is 0 (Chrome device mode often reports 0; this is not a substitute for a real iPhone check).
- `getImageData` / `readPixels` must not be called from the per-frame render loop. A grep of `src/` on 2026-12-01 found **no** matches. WebGL “ReadPixels GPU stall” console warnings during Chrome QA were driver messages, not game-code readbacks.

### Store features already shipped (do not re-implement from `HANDOFF.md`)

- Capacitor 8 iOS wrapper, committed under `ios/`
- RevenueCat IAP, products (all Approved with 1.0): `exitrush.pack.chars`, `exitrush.char.tech`, `exitrush.char.mage`, `exitrush.noads`
- “Restore Purchases” is shown only when `showStoreUi && IS_STORE_BUILD` — hidden on the web build (expected)
- Game Center via `@idleflowgames/capacitor-play-games`. 300 leaderboards: `com.kingsleykwan.exitrush.lb.{char}.l{N}` for `hero` / `mage` / `tech` × L1–100. Score encode: `(3 - stars) * 1e7 + ms`
- Characters: 上班族 (hero), 凱婷 (mage), 裝備L (tech)
- Skill points: `floor(best-star sum / 15)` per character (`src/game/storage.ts`). Older docs that say “1 point per 5 first clears” are wrong.
- Interstitial ads, when present: start at level 20, only after first-time clears of 20, 30, 40, 50… (every 10), not every 2–3 level ends. `noAds` or any paid character turns them off.
- 1.0.3 binary (not necessarily live) also has: player head cyan outline as an **outer silhouette only**, and the level-clear transition as **full-height left and right black curtains** that meet, then the Exit logo pops, then the curtains retract. The live 1.0.2 store build did not include those two fixes — that is why 1.0.3 was submitted.

---

## Hard rules (in addition to `AGENTS.md`)

1. Never name or abbreviate the real Hong Kong railway operator (including 港鐵), or use its marks, fonts, or audio. In-game operator is **香城鐵路 / Hong City Rail (HCR)** only. Station names come from `docs/STATIONS.md`.
2. Never commit secrets: `.env`, `*.p8`, `*.p12`, provisioning profiles, keychain passwords, AdMob or RevenueCat API keys, or `$HOME/.appstoreconnect/exit-rush.env`.
3. Never change gameplay balance or crowd counts by graphics quality. The sim in `src/game/sim/` stays three.js-free and is the source of truth. Keep `npm run test:sim` green; preserve RNG and simTest invariants.
4. Every new player-facing string goes in both `src/i18n/en.ts` and `src/i18n/zh-HK.ts`.
5. Review screenshots (phone portrait, EN + 粵, safe area) before calling UI work done.
6. One Mac at a time for Xcode / archive work. Do not submit or release on App Store Connect, and do not run `scripts/deploy-ios.sh`, unless the owner asks.

---

## Mac one-click TestFlight upload

These files now live in the repo:

- `scripts/deploy-ios.sh` (executable) — pulls latest `main`, `npm ci`, `npm run build`, `npx cap sync ios`, sets the iOS build number to `git rev-list --count HEAD`, archives, and uploads with `ios/ExportOptions.plist`
- `ios/ExportOptions.plist` — copied from the real Xcode export of 1.0.3 build 11, with `method` = `app-store-connect` and `destination` = `upload`. `manageAppVersionAndBuildNumber` is `false` so App Store Connect does not rewrite the version we just set. Signing is manual, profile **Exit Rush App Store**, team `KV8WCD8Y42`.

Secrets stay only on the MacBook, **outside** the repo:

```text
$HOME/.appstoreconnect/exit-rush.env
```

Required variable names (values must never be committed or pasted into GitHub): `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH`, `KEYCHAIN_PASS`. The `.p8` key file already lives under `~/.appstoreconnect/private_keys/` on the Mac.

Important side effect of the script: the next successful run uploads build **N = commit count on `main`**, not “previous build + 1”. After PR #1 that number is already in the mid-300s (the 2026-12-01 attempt used **354**). Marketing version is still **1.0.3** in the Xcode project until the owner asks to bump it. A new binary that includes PR #1 should get a new marketing version (for example 1.0.4) only when the owner asks to ship it.

---

## Open work (do these; do not invent a new feature roadmap)

1. **Confirm 1.0.3 review state** in App Store Connect. If it is approved and waiting, **do not** release until the owner says so (release type is MANUAL).
2. **Confirm whether TestFlight build 354 actually uploaded** on 2026-12-01 (`/tmp/exit-rush-deploy-ios.log` and `/tmp/ExitRush-354.xcarchive` on the MacBook, plus the App Store Connect build list). If it failed, wait for the owner before running the deploy script again.
3. **Ship the audit + safe-area work** only when the owner asks: bump the iOS marketing version, archive, attach, submit, keep MANUAL release.
4. **Real iPhone safe-area check** for the shove / skill cluster (Chrome device mode is not enough).
5. Gradually refresh stale version banners in `README.md` and mid-file examples in `AGENTS.md` when you are already touching those areas — not as a drive-by rewrite.
6. Keep web and iOS behaviour in parity, except store-only UI (IAP restore, Game Center) which stays feature-detected.

### Verify before a PR

```bash
npx tsc --noEmit
npx tsx scripts/simTest.ts
npm run build
BASE_PATH=/exit-rush/ npm run build
npx cap sync ios
```

---

## What this file is not

It is not a request to merge, release, or upload. It is not a licence to change pricing, IAP, ads, or station names. When in doubt, open a PR and wait for the owner.
