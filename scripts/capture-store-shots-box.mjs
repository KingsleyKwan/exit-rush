// Box Chrome capture for App Store raw iPhone 6.9 sources (after cam-side bench fade).
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const URL = process.env.URL ?? 'http://127.0.0.1:4175/?debug=1';
const OUT = process.env.OUT ?? '/workspace/exit-rush/store/screenshots/_raw-box';
const PORT = Number(process.env.CDP_PORT ?? 9460);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

function richSave({
  lang = 'zh-HK',
  character = 'hero',
  clearedN = 99,
  ownMage = true,
  ownTech = true,
} = {}) {
  const cleared = range(clearedN);
  const sk = { str: 6, spd: 5, sta: 5, ultStr: true, ultSpd: false, ultSta: false, points: 2 };
  const clears = Object.fromEntries(cleared.map((i) => [String(i), 1]));
  const prog = { cleared, clears, highestCleared: clearedN, seenBosses: [20, 30, 40, 50, 60, 70, 80, 90] };
  const ms = {
    str: 0, spd: 0, sta: 0, ultStr: false, ultSpd: false, ultSta: false, points: 0,
    known: ['w1', 'w2', 'w3', 'i1', 'i2', 'i3', 'g1', 'g2', 'g3', 'iw1', 'iw2', 'ig1', 'wg1'],
  };
  return {
    version: 1, lang, ftueDone: true, character,
    skills: sk,
    loadouts: [sk, { ...sk, points: 4 }, { ...sk, points: 4 }],
    activeLoadout: 0,
    highestCleared: clearedN,
    cleared, clears,
    quality: 'high', autoQuality: 'high', typeIcons: true,
    masterVol: 0, musicVol: 0, sfxVol: 0, muted: true,
    seenIntros: ['luggage', 'stench', 'family', 'brat', 'couple', 'angry', 'squat', 'loud'],
    seenBosses: prog.seenBosses, respecNotice: false,
    entitlementCache: { mage: ownMage, tech: ownTech, noAds: true, at: Date.now() },
    mage: {
      loadouts: [ms, { ...ms }, { ...ms }],
      active: 0,
      spellBars: [['w2', 'i2', 'g2', 'iw1', 'ig1', 'wg1'], [], []],
    },
    // Empty kit + starterGranted avoids reconcileTech wipe → coinNotice toast
    tech: {
      items: { G1: 1 },
      gridTier: 0,
      sets: [{ placements: [{ id: 'G1', tier: 1, x: 1, y: 1, rot: 0 }] }, { placements: [] }, { placements: [] }],
      activeSet: 0,
      stock: {},
      ledger: {},
      consumableSpend: 0,
      retroGranted: true,
      coinNotice: false,
      starterGranted: true,
    },
    clearedWith: {},
    trialsPlayed: {},
    progress: { hero: prog, mage: { ...prog }, tech: { ...prog } },
    progressSplitNotice: false,
  };
}

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  '--headless=new',
  '--disable-gpu',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--no-first-run',
  '--no-default-browser-check',
  '--user-data-dir=/tmp/chrome-store-cap-box2',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

let ws;
try {
  let ver;
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    try {
      ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      if (ver?.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!ver) throw new Error('Chrome DevTools did not come up');
  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let seq = 0;
  const waiters = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiters.has(msg.id)) {
      const { resolve, reject } = waiters.get(msg.id);
      waiters.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiters.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
  }, sessionId);

  async function boot(data) {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('exit-rush-v1', ${JSON.stringify(JSON.stringify(data))});`,
    }, sessionId);
    await send('Page.navigate', { url: URL }, sessionId);
    await send('Runtime.evaluate', {
      expression: `new Promise((res, rej) => { const t0 = Date.now(); const tick = () => (window.__game && typeof window.__game.startLevel === 'function') ? res(true) : (Date.now()-t0>45000 ? rej('no game') : setTimeout(tick, 50)); tick(); })`,
      awaitPromise: true,
    }, sessionId);
    await sleep(700);
    // Dismiss any boot toasts
    await evalJs(`document.querySelectorAll('.toast').forEach((e) => e.remove()); 'ok'`);
  }
  async function shot(name) {
    const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true }, sessionId);
    writeFileSync(join(OUT, name), Buffer.from(data, 'base64'));
    console.log('saved', name);
  }
  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }

  async function enterPlay(levelId) {
    await evalJs(`window.__game.startLevel(${levelId})`);
    await sleep(200);
    const st = await evalJs(`(() => {
      const g = window.__game;
      g.arrival = null;
      g.pendingIntro = null;
      g.bossCut = null;
      g.doorBannerT = 0;
      g.showFtueGhost = false;
      g.teachTip = null;
      g.teachTipT = 0;
      if (g.sim) {
        g.sim.doorOpen = 1;
        g.sim.result = null;
        g.sim.ambient = false;
      }
      try { g.train.setDoorOpenValue(1); } catch {}
      g.screen = 'playing';
      g.lastT = performance.now();
      g.acc = 0;
      g.hooks.onState();
      document.querySelectorAll('.toast,.arrival-banner').forEach((e) => e.remove());
      return { screen: g.screen, t: g.sim?.timeLeft, door: g.sim?.doorOpen };
    })()`);
    console.log('enterPlay', levelId, st);
    // Let a few frames render in playing + clear 3D announce flash (~3.2s) partially
    await sleep(1200);
    await evalJs(`document.querySelectorAll('.toast,.arrival-banner,.door-banner').forEach((e) => e.remove()); 'ok'`);
  }

  async function poseShove({ x, z, timeLeft = 8.5, shove = true }) {
    return evalJs(`(() => {
      const g = window.__game; const s = g?.sim; if (!s) return 'no';
      const b = s.player.body;
      b.x = b.px = ${x}; b.z = b.pz = ${z};
      b.vx = 0; b.vz = 0;
      s.timeLeft = ${timeLeft};
      s.doorOpen = 1;
      s.result = null;
      s.holdDoorTimer = true;
      g.setShoveHeld(${shove ? 'true' : 'false'});
      s.player.pushing = ${shove ? 'true' : 'false'};
      // Nudge crowd near player so shove reads
      let n = 0;
      for (const a of s.crowd.agents) {
        if (n >= 8) break;
        const dx = a.body.x - b.x, dz = a.body.z - b.z;
        if (Math.hypot(dx, dz) > 2.2) {
          a.body.x = a.body.px = b.x - 0.35 - (n % 3) * 0.25;
          a.body.z = a.body.pz = b.z + ((n % 5) - 2) * 0.35;
          n++;
        }
      }
      g.train.follow({ x: b.x, z: b.z }, 1);
      // Advance a few sim steps with shove so pose settles
      for (let i = 0; i < 18; i++) {
        s.step(1/60, { x: -0.6, z: 0, mag: 0.7, shoveHeld: ${shove ? 'true' : 'false'} });
        // Keep player roughly in place for the still
        b.x = b.px = ${x}; b.z = b.pz = ${z};
        s.timeLeft = ${timeLeft};
        s.doorOpen = 1;
        s.result = null;
      }
      g.train.follow({ x: b.x, z: b.z }, 1);
      g.hooks.onState();
      document.querySelectorAll('.toast').forEach((e) => e.remove());
      const timeEl = document.querySelector('#m-time');
      return { t: s.timeLeft, hud: timeEl?.textContent || null, door: s.doorOpen, screen: g.screen };
    })()`);
  }

  // --- 01 hook: mid-shove toward open door (ACTION) ---
  await boot(richSave());
  await enterPlay(12);
  console.log('01 pose', await poseShove({ x: -0.4, z: -2.5, timeLeft: 8.2 }));
  await sleep(350);
  await shot('01-hook.png');

  // --- 02 core: packed aisle center, timer ≤10 ---
  await boot(richSave());
  await enterPlay(24);
  console.log('02 pose', await poseShove({ x: 0.15, z: 0.1, timeLeft: 9.0 }));
  await sleep(350);
  await shot('02-core.png');

  // --- 03 shove: different moment, closer to door push ---
  await boot(richSave());
  await enterPlay(18);
  console.log('03 pose', await poseShove({ x: -0.9, z: 0.15, timeLeft: 6.8 }));
  await sleep(350);
  await shot('03-shove.png');

  // --- 04 skills ---
  await boot(richSave({ character: 'hero' }));
  await evalJs(`window.__game.selectCharacter('hero'); window.__game.openSkills();`);
  await sleep(700);
  await evalJs(`document.querySelectorAll('.toast').forEach((e) => e.remove()); 'ok'`);
  await shot('04-skills.png');

  // --- 05 chars: owned casts, no 購買 ---
  await boot(richSave({ character: 'mage', ownMage: true, ownTech: true }));
  await evalJs(`window.__game.selectCharacter('mage'); window.__game.openCharacters();`);
  await sleep(600);
  await evalJs(`(() => {
    document.querySelectorAll('.char-buy, [data-buy], [data-buy-product], .char-footer, .toast').forEach((el) => el.remove());
    return [...document.querySelectorAll('.char-actions button')].map((b) => b.textContent.trim());
  })()`).then((v) => console.log('05 buttons', v));
  await sleep(200);
  await shot('05-chars.png');

  // --- 06 finale: player stepping onto platform (pre-win-UI) ---
  await boot(richSave());
  await enterPlay(100);
  const fin = await evalJs(`(() => {
    const g = window.__game; const s = g?.sim; if (!s) return 'no';
    const b = s.player.body;
    const wall = s.doors?.[0] ? null : null;
    // door wall is −X; place just onto platform past win line
    const bay = (s.openBays && s.openBays[0] != null) ? s.openBays[0] : 0;
    // Temporarily hold so we can frame without auto-win UI
    s.holdDoorTimer = true;
    s.doorOpen = 1;
    s.timeLeft = 5.5;
    s.result = null;
    b.x = b.px = -3.0; b.z = b.pz = bay;
    b.vx = b.vz = 0;
    try { g.train.setDoorOpenValue(1); } catch {}
    g.train.follow({ x: b.x, z: b.z }, 1);
    // Freeze win check by marking ambient walk-out look without switching screen
    s.ambient = false;
    // If reachedDoor would fire next step, keep result null by nudging just inside winDepth
    // win: x <= wall - winDepth. Stay slightly past for platform read, then block onWin:
    g.resultDelay = 99;
    for (let i = 0; i < 10; i++) {
      s.step(1/60, { x: -1, z: 0, mag: 0.5, shoveHeld: false });
      s.result = null; // keep playing camera on platform
      s.doorOpen = 1;
      s.timeLeft = 5.5;
    }
    b.x = b.px = -3.0; b.z = b.pz = bay;
    g.train.follow({ x: b.x, z: b.z }, 1);
    g.hooks.onState();
    document.querySelectorAll('.toast,.arrival-banner').forEach((e) => e.remove());
    return { screen: g.screen, x: b.x, bay, t: s.timeLeft, door: s.doorOpen };
  })()`);
  console.log('06 pose', fin);
  await sleep(500);
  await shot('06-finale.png');

  // Door-bay readability alt (bench fade)
  await boot(richSave());
  await enterPlay(24);
  await poseShove({ x: 0.45, z: -2.6, timeLeft: 8.0, shove: false });
  await sleep(400);
  await shot('06-door-bay-alt.png');

  console.log('done', OUT);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill('SIGKILL');
}
