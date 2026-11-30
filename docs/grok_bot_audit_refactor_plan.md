# Exit Rush — Dual-Platform (iOS + Web) Code Audit, Bug Hunt & Refactor Plan

> **Target Orchestrator:** Grok Bot (Cloud VM + Chrome Browser Verification)
>
> **Target Code Engine:** `grok-build` (Non-interactive / Headless execution)
>
> **Repository:** `kingsleykwan/exit-rush`
>
> **Target Platforms:**
> 1. **Web / PWA** (Vite production bundle, Desktop & Mobile browsers, GitHub Pages deployment via `.github/workflows/pages.yml`)
> 2. **iOS Native App** (Capacitor wrapper in `ios/`, StoreKit IAP, Game Center, Ads, Haptics, Native Save Bridge)

---

## 0. Operational Rules & Guardrails (CRITICAL)

1. **Branch Isolation:** Never commit or push directly to `main`. Create and work exclusively on `git checkout -b bot/dual-platform-audit`.
2. **Dual-Target Parity Mandate:** Every fix or refactor MUST preserve compatibility across **both** Web (`isNative === false`) and iOS (`isNative === true`). Never introduce bare native plugin calls without Web fallbacks, and never hardcode root-relative asset paths that break GitHub Pages subpath hosting.
3. **Strict Role Separation:**
   * Delegate all TypeScript, CSS, and config refactoring/fixes to `grok-build` (run in non-interactive/headless mode so it never hangs on TUI prompts).
   * Grok Bot handles `git` operations, running Web + Capacitor build/sync commands, spinning up the local Vite server, and performing visual/console QA in Chrome (Desktop + Mobile iPhone viewports).
4. **Preserve Existing Conventions:** Read `AGENTS.md`, `docs/HANDOFF.md`, `docs/APP_STORE.md`, and `docs/BALANCE.md` first. Do not break deterministic RNG (`src/game/sim/rng.ts`) or simulation invariants tested by `scripts/simTest.ts`.
5. **3-Strike Circuit Breaker:** If any milestone fails verification after **3 retry attempts** via `grok-build`, STOP immediately, commit work-in-progress to the feature branch, and report the exact failure logs and screenshots.

---

## Milestone 1: Dual-Platform Baseline Verification

**Goal:** Establish a verified green baseline for both Web and iOS targets before modifying source files.

1. Read `AGENTS.md`, `docs/HANDOFF.md`, `capacitor.config.ts`, and `.github/workflows/pages.yml` to confirm current build flags and deployment paths.
2. Run baseline checks:
   * **TypeScript Check:** `npx tsc --noEmit`
   * **Web Production Build:** `npm run build` (verify `dist/` output and asset paths)
   * **iOS Capacitor Sync & Config Check:** Run `npx cap sync ios` (or `npx cap copy ios`) to verify Web assets sync cleanly into `ios/App/` without plugin or config errors. *(If running on macOS with Xcode installed, also run a dry `xcodebuild` check; if on a Linux VM, verify `Info.plist`, `PrivacyInfo.xcprivacy`, `App.entitlements`, and `ExitRush.storekit` integrity).*
   * **Headless Simulation Suite:** Run `scripts/simTest.ts` (check `package.json` for exact script command, e.g., `npx tsx scripts/simTest.ts` or `npm test`).
3. Record baseline metrics (build times, simulation pass rate, and any existing warnings).

---

## Milestone 2: Legacy Skill/Spell Tree Dead-Code & Cross-Platform Save Audit

**Context:** The codebase contains older skill modules (`src/game/SkillTree.ts`, `src/game/SpellTree.ts`) alongside newer progression systems (`src/ui/constellationSkills.ts`, `src/game/techKit.ts`, `src/ui/techShop.ts`), persisted across Web `localStorage` and iOS native storage.

**Instructions for `grok-build`:**

1. Trace all imports and references to `SkillTree.ts` and `SpellTree.ts` across `src/` and `scripts/`.
2. Audit `src/game/storage.ts` to see how skill/spell/tech state is serialized, migrated, and loaded on both Web and iOS.
3. **Fix & Clean Up:**
   * If `SkillTree.ts` or `SpellTree.ts` are unused dead code, remove them cleanly and strip orphaned types/UI styles.
   * If legacy save keys are still needed for backwards compatibility with existing Web or iOS players, isolate a minimal, explicit migration adapter inside `src/game/storage.ts` and ensure stats cannot double-stack between old and new trees.
4. Verify with `npx tsc --noEmit` and `scripts/simTest.ts`.

---

## Milestone 3: iOS Native Bridges, Cold-Start Races & Web Fallback Audit

**Context:** The game shares one codebase across iOS native (`src/game/platform.ts`, `src/native/*`) and Web/PWA (`public/manifest.webmanifest`). Divergent behavior between platforms is a high-risk bug source.

**Instructions for `grok-build`:**

1. **iOS Cold-Start Save & StoreKit Race Conditions (`src/main.ts`, `src/game/storage.ts`, `src/native/saveBridge.ts`, `src/game/entitlements.ts`, `src/native/purchases.ts`):**
   * Prevent default state in `storage.ts` from overwriting native persisted data before `saveBridge.ts` completes async hydration on iOS cold boot.
   * Ensure Ads (`src/native/ads.ts`) and locked characters wait for StoreKit entitlement resolution, and `Restore Purchases` merges entitlements idempotently without wiping level stars or currency.
   * Ensure verified non-consumable entitlements remain cached offline (e.g., underground MTR tunnels / Airplane Mode).
2. **Web Platform Graceful Fallbacks & Monetization UI Parity (`src/game/platform.ts`, `src/native/gameCenter.ts`, `src/native/shell.ts`, `src/game/haptics.ts`):**
   * Verify every native bridge (`purchases.ts`, `ads.ts`, `gameCenter.ts`, `saveBridge.ts`, `haptics.ts`) degrades gracefully on Web without throwing unhandled promise rejections or leaving UI buttons stuck in loading spinners.
   * Audit IAP-gated characters/features on Web: ensure Web players either have an appropriate Web unlock path or clean UI states without dead StoreKit buttons.
3. **Asset Path & Lifecycle Parity (`src/game/publicUrl.ts`, `src/game/Audio.ts`, `src/game/Game.ts`):**
   * Verify all art (`public/art/*`), fonts (`public/fonts/*`), and icons resolve cleanly both under a GitHub Pages subpath (e.g., `/exit-rush/`) and Capacitor's root scheme (`capacitor://localhost`).
   * Ensure audio context unlock works reliably on mobile Safari/Chrome first-tap, and iOS app backgrounding (`appStateChange` / `visibilitychange`) cleanly pauses the game loop and audio.
4. Verify with `npx tsc --noEmit`, `npm run build`, and `npx cap sync ios`.

---

## Milestone 4: Modularize God Files (`CrowdSim.ts` & `Game.ts`)

**Context:** `src/game/sim/CrowdSim.ts` (~71 KB) and `src/game/Game.ts` (~66 KB) are oversized single files, increasing regression risk during future AI iterations.

**Instructions for `grok-build`:**

1. **Refactor `src/game/sim/CrowdSim.ts`:**
   * Split cohesive responsibilities into pure, platform-agnostic modules inside `src/game/sim/crowd/` (e.g., `crowdPathing.ts`, `doorFlow.ts`, `specialPassengers.ts`, `crowdForces.ts`).
   * Keep `CrowdSim.ts` as a clean orchestrator preserving its existing public API so `Sim.ts` and `scripts/simTest.ts` require zero breaking changes.
   * Ensure all random calls route through the injected `rng.ts` instance.
2. **Refactor `src/game/Game.ts`:**
   * Extract UI/HUD bridge bindings, screen transitions, and platform/audio/haptics triggers into dedicated helper modules without altering gameplay frame timing.
3. Run `scripts/simTest.ts` after each file split to guarantee 100% behavioral parity.

---

## Milestone 5: Dual-Platform End-to-End QA & Pull Request Delivery

**Instructions for Grok Bot:**

1. **Run Full Build & Sync Verification:**
   * `npx tsc --noEmit`
   * `npm run build`
   * `npx cap sync ios`
   * `scripts/simTest.ts`
2. **Web Browser QA (Desktop + Mobile iPhone Emulation in Chrome):**
   * Start the Vite preview server locally (`npm run preview`) and test in Chrome under **both** Desktop (1280x800) and Mobile iPhone viewport emulation (393x852, touch events enabled, safe-area CSS inspection).
   * Verify main menu rendering (`zh-HK` and `en`), Level 1 (Sheung Wan) and a mid/late level gameplay loop (door boarding/alighting, shoving, skills/tech, VFX, audio unlock).
   * Confirm Web fallback behavior on Shop / Character Select / Leaderboard screens (zero crashes or dead buttons when native plugins are absent).
   * Confirm **zero uncaught exceptions or console errors** across both viewports.
3. **Commit & Open Pull Request:**
   * Commit changes in logical atomic commits per milestone, push `bot/dual-platform-audit` to origin, and open a Pull Request summarizing:
     * iOS-specific fixes (cold-start hydration, StoreKit/SaveBridge safety, Capacitor sync).
     * Web/PWA-specific fixes (native bridge fallbacks, subpath asset resolution, mobile viewport/safe-area checks).
     * Dead code removed, refactored module structure, and `simTest.ts` + Chrome QA verification results.