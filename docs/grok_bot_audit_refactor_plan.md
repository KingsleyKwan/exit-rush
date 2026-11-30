# Exit Rush — Automated Code Audit, Bug Hunt & Refactor Plan

> **Target Orchestrator:** Grok Bot (Cloud VM + Chrome Browser Verification)  
> **Target Code Engine:** `grok-build` (Non-interactive / Headless execution)  
> **Repository:** `kingsleykwan/exit-rush`

---

## 0. Operational Rules & Guardrails (CRITICAL)

1. **Branch Isolation:** Never commit or push directly to `main`. Create and work exclusively on `git checkout -b bot/audit-and-refactor`.
2. **Strict Role Separation:**
   - Delegate all TypeScript/CSS refactoring, dead-code removal, and bug fixes to `grok-build` (run in non-interactive mode so it never hangs on TUI prompts).
   - Grok Bot handles `git` operations, running build/test commands, spinning up the local Vite server, and performing visual/console QA in Chrome.
3. **Preserve Existing Conventions:** Read `AGENTS.md`, `docs/HANDOFF.md`, and `docs/BALANCE.md` first. Do not break deterministic RNG (`src/game/sim/rng.ts`) or existing simulation invariants tested by `scripts/simTest.ts`.
4. **3-Strike Circuit Breaker:** If any milestone fails verification (`tsc`, `npm run build`, `simTest.ts`, or browser console check) after **3 retry attempts** via `grok-build`, STOP immediately, commit work-in-progress to the feature branch, and report the exact failure logs and screenshots.

---

## Milestone 1: Baseline Verification & Repo Grounding

**Goal:** Establish a verified green baseline before modifying any source files.

1. Read `AGENTS.md` and `docs/HANDOFF.md` to confirm current version state (v0.83+) and build scripts in `package.json`.
2. Run baseline checks:
   - Typecheck: `npx tsc --noEmit`
   - Production bundle: `npm run build`
   - Headless simulation suite: run `scripts/simTest.ts` (check `package.json` for exact script command, e.g., `npx tsx scripts/simTest.ts` or `npm test`).
3. Record baseline metrics (build time, simulation pass rate, any existing warnings).

---

## Milestone 2: Legacy Skill/Spell Tree Dead-Code & Save Compatibility Audit

**Context:** The codebase currently contains both older skill modules (`src/game/SkillTree.ts`, `src/game/SpellTree.ts`) alongside newer progression systems (`src/ui/constellationSkills.ts`, `src/game/techKit.ts`, `src/ui/techShop.ts`).

**Instructions for `grok-build`:**
1. Trace all imports and references to `SkillTree.ts` and `SpellTree.ts` across `src/` and `scripts/`.
2. Check how `src/game/storage.ts` serializes, migrates, and loads player skill/spell/tech state.
3. **Fix & Clean Up:**
   - If `SkillTree.ts` or `SpellTree.ts` are unused dead code, remove them cleanly and strip orphaned types/UI styles.
   - If legacy save keys are still needed for backwards compatibility with existing players, isolate a minimal, explicit migration adapter inside `src/game/storage.ts` and ensure stats cannot double-stack between old and new trees.
4. Verify with `npx tsc --noEmit` and `scripts/simTest.ts`.

---

## Milestone 3: iOS Cold-Start Save & StoreKit Entitlement Race Condition Audit

**Context:** On iOS (Capacitor), cold startup coordinates local storage (`src/game/storage.ts`), native persistence (`src/native/saveBridge.ts`), and IAP entitlements (`src/game/entitlements.ts`, `src/native/purchases.ts`, `ios/App/ExitRush.storekit`).

**Instructions for `grok-build`:**
1. Inspect the initialization sequence in `src/main.ts`, `src/game/Game.ts`, `src/game/storage.ts`, `src/native/saveBridge.ts`, `src/game/entitlements.ts`, and `src/native/purchases.ts`.
2. Audit for the following critical bugs:
   - **Overwrite Race:** Default state in `storage.ts` writing synchronously before `saveBridge.ts` finishes hydrating native saved data on iOS cold boot.
   - **Entitlement Flicker / Wipe:** Ads (`src/native/ads.ts`) or locked characters initializing before StoreKit receipt verification completes, or `Restore Purchases` accidentally resetting level stars/currency progress.
   - **Offline Resilience:** Ensure verified non-consumable entitlements remain cached safely when the device launches in Airplane Mode / underground MTR tunnels.
3. Implement defensive async hydration locks and idempotent state merging.
4. Verify with `npx tsc --noEmit` and `npm run build`.

---

## Milestone 4: Modularize God Files (`CrowdSim.ts` & `Game.ts`)

**Context:** `src/game/sim/CrowdSim.ts` (~71 KB) and `src/game/Game.ts` (~66 KB) are oversized single files, increasing regression risk during future AI iterations.

**Instructions for `grok-build`:**
1. **Refactor `src/game/sim/CrowdSim.ts`:**
   - Split cohesive responsibilities into focused modules inside `src/game/sim/crowd/` (e.g., `crowdPathing.ts`, `doorFlow.ts`, `specialPassengers.ts`, `crowdForces.ts`).
   - Keep `CrowdSim.ts` as the clean orchestrator preserving its existing public API so `Sim.ts` and `scripts/simTest.ts` require zero breaking changes.
   - Ensure all random calls continue routing through the injected `rng.ts` instance.
2. **Refactor `src/game/Game.ts`:**
   - Extract UI/HUD bridge bindings, modal/screen transitions, and audio/haptics triggers into dedicated helper modules without altering gameplay frame timing.
3. Run `scripts/simTest.ts` after each file split to guarantee 100% behavioral parity.

---

## Milestone 5: End-to-End Browser QA & Pull Request Delivery

**Instructions for Grok Bot:**
1. Run full verification suite:
   - `npx tsc --noEmit`
   - `npm run build`
   - `scripts/simTest.ts`
2. Start the Vite dev/preview server locally on the cloud VM and open it in Chrome.
3. Execute a live playthrough smoke test:
   - Verify main menu rendering (both `zh-HK` and `en` locales).
   - Enter Level 1 (Sheung Wan) and a mid/late level; verify train door boarding/alighting physics, shoving mechanics, skill/tech triggers, and VFX.
   - Confirm **zero uncaught exceptions or runtime errors** in Chrome DevTools Console.
   - Optionally run existing visual check scripts (`scripts/capture-doors.mjs` / `scripts/capture-review.mjs`) if compatible with the current version.
4. Commit changes in logical atomic commits per milestone, push `bot/audit-and-refactor` to origin, and open a Pull Request detailing:
   - Bugs found and fixed (with root cause explanation).
   - Dead code removed and new module layout.
   - `simTest.ts` and browser QA verification summary.