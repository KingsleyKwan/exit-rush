import { t, getLang, fmt } from '../i18n';
import type { Game } from '../game/Game';
import { pickCourtesy } from '../game/courtesy';
import { INTROS, type IntroKind } from '../game/intros';
import { playableLevels } from '../game/levels';
import { modifiersFromSkills } from '../game/SkillTree';
import { progressOf, sumStarsOfProgress } from '../game/storage';
import { formatClearTime, starSpMeter } from '../game/stars';
import { getLocalTop10 } from '../game/leaderboard';
import { gameCenterAvailable, showOnlineLeaderboard } from '../native/gameCenter';
import { CHARACTERS } from '../game/charactersDef';
import { spellById } from '../game/SpellTree';
import { itemDef, previewCoins } from '../game/techKit';
import { linesFor, lineColor } from '../game/lines';
import { icon, itemIcon, langIcon } from './icons';
import { el, iconBtn, langBtn, qualityLabel, stationName, loadoutStrip, wireLoadoutStrip } from './uiShared';
import { charPortraitUrl } from '../game/charPortraits';


const SPELL_HUD: Record<string, { el: string; ico: string }> = {
  w: { el: 'wind', ico: 'wind' },
  i: { el: 'ice', ico: 'ice' },
  g: { el: 'grav', ico: 'grav' },
  iw: { el: 'iw', ico: 'sp_iw' },
  ig: { el: 'ig', ico: 'sp_ig' },
  wg: { el: 'wg', ico: 'sp_wg' },
};

function mageActions(game: Game, _dict: ReturnType<typeof t>): string {
  const teach = game.teachTip === 'cast';
  const en = getLang() === 'en';
  return (game.runMods.spellBar ?? []).map((id) => {
    const n = spellById(id);
    const title = n ? `${n.nameZh} / ${n.nameEn}` : id;
    const hud = SPELL_HUD[n?.line ?? ''] ?? SPELL_HUD.w;
    const breeze = teach && id === 'w1';
    const label = breeze ? (en ? (n?.nameEn ?? 'Breeze') : (n?.nameZh ?? '微風')) : '';
    return `<button type="button" class="skill-use act-spell el-${hud.el}${breeze ? ' teach' : ''}" data-spell="${id}" title="${title}" aria-label="${breeze ? label : title}">${icon(hud.ico)}${label ? `<small class="spell-teach">${label}</small>` : ''}</button>`;
  }).join('');
}

function techActions(game: Game, dict: ReturnType<typeof t>): string {
  const mods = game.runMods;
  const en = getLang() === 'en';
  const piece = (id: string) => {
    const def = itemDef(id);
    const name = def ? (en ? def.nameEn : def.nameZh) : id;
    // Slot tint disappears on the coloured leap and core buttons, so these stay white.
    return { name, mark: icon(itemIcon(id)) };
  };
  const gadget = (mods.techActives ?? []).filter((id) => id !== 'S2').map((id) => {
    const { name, mark } = piece(id);
    return `<button type="button" class="skill-use act-gadget" data-gadget="${id}" title="${name}" aria-label="${name}">${mark}</button>`;
  });
  if (mods.hasLeap) {
    const { name, mark } = piece('S2');
    gadget.push(`<button type="button" class="skill-use act-leap" data-act-skill="leap" title="${name}" aria-label="${name}">${mark}</button>`);
  }
  if (mods.techCore) {
    const k = mods.techCore;
    const id = k === 'str' ? 'C1' : k === 'spd' ? 'C2' : 'C3';
    const { name, mark } = piece(id);
    gadget.push(`<button type="button" class="skill-use ult-${k}" data-ult="${k}" title="${name}" aria-label="${name}">${mark}</button>`);
  }
  const drinks = (mods.techConsumables ?? []).map((id) => {
    const { name, mark } = piece(id);
    return `<button type="button" class="skill-use act-cons" data-cons="${id}" title="${name}" aria-label="${name}">${mark}</button>`;
  }).join('');
  return `${drinks ? `<div class="cons-row">${drinks}</div>` : ''}${gadget.join('')}`;
}

/** Station name while the doors are still shut. The two lines are what the train says. */
export function renderArrival(game: Game): HTMLElement {
  const lv = game.level!;
  const name = stationName(lv);
  const zh = fmt(t().trainCallJa, { station: lv.stationZh });
  const en = fmt(t().trainCallEn, { station: lv.stationEn });
  return el(`
    <div class="arrival-banner" role="status">
      <b>${name}</b>
      <p lang="zh-HK">${zh}</p>
      <p class="arrival-en" lang="en">${en}</p>
    </div>
  `);
}

export function renderPlayHud(game: Game): HTMLElement {
  const dict = t();
  const lv = game.level!;
  const who = game.trial?.character ?? game.save.character;
  // Ults / actives available in this run = skills the run started with.
  const s = game.runSkills;
  const mods = modifiersFromSkills(s);
  const ult = (k: 'str' | 'spd' | 'sta', title: string, on: boolean) =>
    `<button type="button" class="skill-use ult-${k} ${on ? '' : 'dim'}" data-ult="${k}" title="${title}" aria-label="${title}" ${on ? '' : 'disabled'}>${icon(on ? k : 'lock')}</button>`;
  const act = (id: string, title: string, on: boolean, ico: string) =>
    `<button type="button" class="skill-use act-${id} ${on ? '' : 'dim'}" data-act-skill="${id}" title="${title}" aria-label="${title}" ${on ? '' : 'disabled'}>${icon(on ? ico : 'lock')}</button>`;

  const showShove = who === 'hero' || (who === 'tech' && game.runMods.techGloves === true);
  const doorBanner = game.doorBannerT > 0
    ? `<div class="door-banner" id="door-banner" role="status">
        <span class="door-banner-zh">${fmt(dict.doorBannerZh, { n: game.doorBannerOpen })}</span>
        <span class="door-banner-en">${game.doorBannerOpen === 1 ? dict.doorBannerEnOne : fmt(dict.doorBannerEn, { n: game.doorBannerOpen })}</span>
        <span class="door-icons" aria-hidden="true">${[0, 1, 2]
          .map(
            (i) =>
              `<span class="door-ico ${i < game.doorBannerOpen ? 'open' : 'shut'}" title="${i < game.doorBannerOpen ? dict.doorOpenIcon : dict.doorClosedIcon}">${icon('door', 'xs')}${i < game.doorBannerOpen ? '' : '<b>×</b>'}</span>`,
          )
          .join('')}</span>
      </div>`
    : '';

  const hud = el(`
    <div class="play-hud" data-ui="1">
      <div class="hud-stack">
        <div class="hud-top">
          <div class="hud-row">
            <div class="station-chip" style="--line:${lineColor(lv.stationEn)}"><span class="lv-badge sm">${lv.id}</span><span>${stationName(lv)}</span></div>
            <span class="noise-chip" id="m-noise" aria-live="polite">${icon('kind_loud', 'xs')}<b>${dict.loudHud}</b></span>
            <button type="button" class="icon-btn pause-btn" id="btn-pause" title="${dict.pause}" aria-label="${dict.pause}">${icon('pause')}</button>
          </div>
          <div class="meters">
            <div class="meter door-meter">
              <span class="meter-icon" title="${dict.door}">${icon('door')}</span>
              <small class="meter-label">${dict.hudDoor}</small>
              <div class="meter-bar"><i id="m-door"></i><b class="tick" style="left:25%"></b><b class="tick" style="left:50%"></b><b class="tick" style="left:75%"></b></div>
            </div>
            <div class="meter stam-meter">
              <span class="meter-icon" title="${dict.stamina}">${icon('stamina')}</span>
              <small class="meter-label">${dict.hudStamina}</small>
              <div class="meter-bar stamina"><i id="m-stam"></i></div>
            </div>
            ${who === 'mage' ? `<div class="meter mana-meter">
              <span class="meter-icon" title="${dict.mana}">${icon('mana')}</span>
              <small class="meter-label">${dict.hudMana}</small>
              <div class="meter-bar mana"><i id="m-mana"></i></div>
            </div>` : ''}
            ${who === 'tech' && game.level && !game.trial ? (() => {
              const prev = previewCoins(game.save, game.level.id);
              const bits = prev.first ? `+${prev.first}` : dict.coinStarsMaxed;
              return `<div class="coin-chip" id="m-coins">${icon('star', 'xs')}<b><span class="meter-label">${dict.hudCoins}</span> ${bits}</b><small>${dict.coinFromStars}</small></div>`;
            })() : ''}
            <div class="meter timer" id="m-timer">
              <span class="meter-icon" title="${dict.time}">${icon('timer')}</span>
              <span class="timer-val" id="m-time"></span>
            </div>
          </div>
        </div>
        ${doorBanner}
        ${game.trial ? `<div class="trial-banner" role="status">${dict.trialBanner}</div>` : ''}
        ${game.activeTip ? `<div class="tip-chip tip-under-meters" id="tip-chip">${icon(`kind_${game.activeTip}`, 'xs')}<span>${dict.tipChip}: ${getLang() === 'en' ? (INTROS[game.activeTip as IntroKind]?.tipEn ?? '') : (INTROS[game.activeTip as IntroKind]?.tipZh ?? '')}</span></div>` : ''}
        ${game.teachTip ? `<div class="tip-chip tip-under-meters teach-chip" id="teach-chip">${icon(teachIcon(game.teachTip), 'xs')}<span>${dict.tipChip}: ${teachCopy(game.teachTip, dict)}</span></div>` : ''}
      </div>
      <div class="skill-callout" id="m-callout" aria-live="polite"></div>
      <div class="drag-hint ${game.showFtueGhost ? 'ftue-ghost' : ''}" aria-hidden="true">
        ${game.showFtueGhost ? `<span class="ghost-hand"></span><span class="ghost-exit">${icon('door')}</span><span class="ghost-label" id="ghost-label">${dict.hintDragGreen}</span>` : icon('drag')}
      </div>
      <div class="hud-actions">
        <div class="ult-col ${who === 'mage' ? 'mage-cast' : ''}">
          ${who === 'mage' ? mageActions(game, dict) : who === 'tech' ? techActions(game, dict) : `
          ${s.ultStr ? ult('str', dict.ultStr, true) : ''}
          ${s.ultSpd ? ult('spd', dict.ultSpd, true) : ''}
          ${s.ultSta ? ult('sta', dict.ultSta, true) : ''}
          ${mods.hasLeap ? act('leap', `${dict.skillNodeActive}: ${dict.skLeap}`, true, 'kind_squat') : ''}
          ${mods.hasSecondWind ? act('wind', `${dict.skillNodeActive}: ${dict.skSecondWind}`, true, 'sta') : ''}
          `}
        </div>
        ${showShove ? `<button type="button" class="shove-btn" id="btn-shove" title="${dict.shove}" aria-label="${dict.shove}">${icon('shove')}</button>` : ''}
      </div>
    </div>
  `);

  hud.querySelectorAll('[data-ult]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const k = (b as HTMLElement).dataset.ult as 'str' | 'spd' | 'sta';
      game.tryUltimate(k);
    });
  });
  hud.querySelectorAll('[data-act-skill]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const id = (b as HTMLElement).dataset.actSkill;
      if (id === 'leap') game.tryLeap();
      if (id === 'wind') game.trySecondWind();
    });
  });
  const cast = (id: string | undefined) => {
    if (id) game.tryAbility(id);
  };
  hud.querySelectorAll('[data-spell]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      cast((b as HTMLElement).dataset.spell);
    });
  });
  hud.querySelectorAll('[data-gadget], [data-cons]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const el = b as HTMLElement;
      cast(el.dataset.gadget || el.dataset.cons);
    });
  });
  hud.querySelector('#btn-pause')?.addEventListener('click', () => {
    game.togglePause();
  });
  const shove = hud.querySelector('#btn-shove') as HTMLElement | null;
  if (shove) {
    const down = (e: PointerEvent) => {
      e.preventDefault();
      try {
        shove.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      game.audio.unlock();
      game.setShoveHeld(true);
    };
    const up = () => game.setShoveHeld(false);
    shove.addEventListener('pointerdown', down);
    shove.addEventListener('pointerup', up);
    shove.addEventListener('pointercancel', up);
    shove.addEventListener('lostpointercapture', up);
    shove.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  return hud;
}

/** Patch dynamic HUD values in place (cheap; no DOM rebuild). */
export function updatePlayHud(root: HTMLElement, game: Game): void {
  const q = (id: string) => root.querySelector<HTMLElement>(id);
  const progress = Math.round(game.doorProgress() * 100);
  const stam = Math.round(game.staminaFrac() * 100);
  const time = Math.max(0, game.timeLeft);
  const door = q('#m-door');
  if (door) door.style.width = `${progress}%`;
  const doorMeter = root.querySelector('.door-meter');
  doorMeter?.classList.toggle('pulse', game.clock - game.milestoneAt < 0.45);
  const st = q('#m-stam');
  if (st) st.style.width = `${stam}%`;
  root.querySelector('.stam-meter')?.classList.toggle('winded', game.isWinded());
  root.querySelector('.stam-meter')?.classList.toggle('low', stam < 25);
  const mn = q('#m-mana');
  if (mn) {
    const mf = Math.round(game.manaFrac() * 100);
    mn.style.width = `${mf}%`;
    root.querySelector('.mana-meter')?.classList.toggle('low', mf < 25);
    root.querySelector('.mana-meter')?.classList.toggle('denied', (game.sim?.player.manaDeniedT ?? 0) > 0);
  }
  // Spell CD rings — button stays fully visible; pie only.
  root.querySelectorAll<HTMLElement>('[data-gadget]').forEach((b) => {
    const id = b.dataset.gadget!;
    const cd = game.sim?.player.spellCd[id] ?? 0;
    b.classList.toggle('cooling', cd > 0);
    b.style.setProperty('--cd', String(Math.min(1, cd / 12)));
  });
  const left = game.sim?.player.consumables ?? [];
  const seen: Record<string, number> = {};
  root.querySelectorAll<HTMLElement>('[data-cons]').forEach((b) => {
    const id = b.dataset.cons!;
    const n = seen[id] ?? 0;
    seen[id] = n + 1;
    const alive = n < left.filter((x) => x === id).length;
    b.classList.toggle('dim', !alive);
    b.toggleAttribute('disabled', !alive);
  });
  root.querySelectorAll<HTMLElement>('[data-spell]').forEach((b) => {
    const id = b.dataset.spell!;
    const cd = game.sim?.player.spellCd[id] ?? 0;
    b.classList.toggle('cooling', cd > 0);
    // Typical mage CD 2–6 s; map remaining onto a full pie.
    b.style.setProperty('--cd', String(Math.min(1, cd / 6)));
    b.classList.toggle('teach', game.teachTip === 'cast' && game.teachTipT > 0 && b.dataset.spell === 'w1');
  });
  // 大聲公 noise zone: pulse the stamina bar + show the loudmouth chip.
  const noisy = game.noiseDrain() > 0;
  root.querySelector('.stam-meter')?.classList.toggle('noisy', noisy);
  root.querySelector('#m-noise')?.classList.toggle('on', noisy);
  const tv = q('#m-time');
  if (tv) tv.textContent = time.toFixed(1);
  q('#m-timer')?.classList.toggle('urgent', time < 10);
  q('#m-timer')?.classList.toggle('critical', time < 5);
  const shove = q('#btn-shove');
  if (shove) {
    shove.style.setProperty('--cd', game.shoveCooldown().toFixed(3));
    shove.style.setProperty('--charge', game.shoveCharge().toFixed(3));
    shove.classList.toggle('cooling', game.shoveCooldown() > 0);
    shove.classList.toggle('charging', game.shoveCharge() > 0);
    shove.classList.toggle('teach', (game.teachTip === 'shove' || game.teachTip === 'gear') && game.teachTipT > 0);
  }
  root.querySelector('#teach-chip')?.classList.toggle('gone', game.teachTipT <= 0);
  root.querySelectorAll<HTMLElement>('[data-act-skill]').forEach((b) => {
    const id = b.dataset.actSkill as 'leap' | 'wind';
    const cd = game.activeCooldown(id);
    b.style.setProperty('--cd', cd.toFixed(3));
    b.classList.toggle('cooling', cd > 0);
  });
  root.querySelectorAll<HTMLElement>('[data-ult]').forEach((b) => {
    const k = b.dataset.ult as 'str' | 'spd' | 'sta';
    b.style.setProperty('--cd', game.ultCooldown(k).toFixed(3));
    b.classList.toggle('active', game.ultActive(k));
    b.classList.toggle('cooling', game.ultCooldown(k) > 0);
  });
  root.querySelector('.drag-hint')?.classList.toggle('gone', !game.showFtueGhost && (game.doorProgress() > 0.05 || (game.sim?.time ?? 0) > 4));
  const call = q('#m-callout');
  if (call) {
    const active = game.skillCallout && game.clock < game.skillCallout.until ? game.skillCallout : null;
    if (active) {
      if (call.textContent !== active.text) call.textContent = active.text;
      call.style.setProperty('--callout-acc', active.color);
      call.classList.add('on');
    } else {
      call.classList.remove('on');
    }
  }
}

/** Round icon button with a tiny caption (pause / end overlays). */
const roundBtn = (attrs: string, name: string, label: string, cls = ''): string =>
  `<button type="button" class="round-btn ${cls}" ${attrs} aria-label="${label}">${icon(name)}<small>${label}</small></button>`;

/** Skills for the hero, the spell book for Katie, the workshop for Gear L. Never locked. */
function progressBtn(game: Game, dict: ReturnType<typeof t>): string {
  const who = game.save.character;
  if (who === 'tech') return roundBtn('data-act="skills"', itemIcon('G1'), dict.gear);
  if (who === 'mage') return roundBtn('data-act="skills"', 'skills', dict.spells);
  return roundBtn('data-act="skills"', 'skills', dict.skills);
}

function loseCopy(game: Game, dict: ReturnType<typeof t>): string {
  const who = game.save.character;
  if (who === 'mage') return dict.loseHintMage;
  if (who === 'tech') return dict.loseHintTech;
  return dict.loseHintHero;
}

export function renderPause(game: Game): HTMLElement {
  const dict = t();
  const p = el(`
    <div class="overlay" data-ui="1">
      <div class="panel end-panel">
        <div class="end-icon pause-ico">${icon('pause', 'xl')}</div>
        <h2>${dict.pause}</h2>
        ${game.autoPaused ? `<p class="howto">${dict.autoPaused}</p>` : ''}
        <button type="button" class="primary" id="btn-resume">${icon('play', 'sm')}<span>${dict.resume}</span></button>
        <div class="round-row">
          ${roundBtn('id="btn-restart"', 'restart', dict.retry)}
          ${progressBtn(game, dict)}
          <button type="button" class="round-btn" data-act="lang" aria-label="${dict.language}">${langIcon(getLang() === 'en' ? '粵' : 'EN')}<small>${dict.language}</small></button>
          ${roundBtn('data-act="mute"', game.save.muted ? 'mute' : 'volume', game.save.muted ? dict.unmute : dict.mute)}
          ${roundBtn('data-act="home"', 'home', dict.menu)}
        </div>
      </div>
    </div>
  `);
  p.querySelector('#btn-resume')?.addEventListener('click', () => game.resume());
  p.querySelector('#btn-restart')?.addEventListener('click', () => {
    if (game.level) game.transitionToLevel(game.level.id);
  });
  return p;
}

export function renderEnd(game: Game, win: boolean): HTMLElement {
  const dict = t();
  const lv = game.level;
  const hasNext = win && lv && lv.id !== 100;
  const p = el(`
    <div class="overlay" data-ui="1">
      <div class="panel end-panel ${win ? 'win' : 'lose'}">
        ${
          win
            ? `<div class="end-hero">${endPortrait(game)}<span class="burst" aria-hidden="true"></span></div>`
            : `<div class="end-icon lose-ico">${icon('door', 'xl')}<span class="x">${icon('close')}</span></div>`
        }
        <h2>${win ? dict.win : dict.lose}</h2>
        ${lv ? `<p class="end-station"><span class="lv-badge sm" style="--line:${lineColor(lv.stationEn)}">${lv.id}</span>${stationName(lv)}</p>` : ''}
        ${win ? endStarsTime(game) : ''}
        ${win ? endBonus(game) : `<p class="howto">${loseCopy(game, dict)}</p>`}
        ${win ? endCourtesy(game) : ''}
        ${game.save.character === 'tech' ? '' : loadoutStrip(game, { cls: 'on-end' })}
        ${
          hasNext
            ? `<button type="button" class="primary" id="btn-next">${icon('next', 'sm')}<span>${dict.next}</span></button>`
            : `<button type="button" class="primary" id="btn-retry">${icon('restart', 'sm')}<span>${dict.retry}</span></button>`
        }
        <div class="round-row">
          ${hasNext ? roundBtn('id="btn-retry"', 'restart', dict.retry) : ''}
          ${progressBtn(game, dict)}
          ${win && lv ? roundBtn('id="btn-lb"', 'levels', dict.lbOpen) : ''}
          ${roundBtn('data-act="home"', 'home', dict.menu)}
        </div>
        <div id="lb-host"></div>
      </div>
    </div>
  `);
  wireLoadoutStrip(p, game);
  p.querySelectorAll('#btn-retry').forEach((b) =>
    b.addEventListener('click', () => {
      if (game.level) game.transitionToLevel(game.level.id);
    }),
  );
  p.querySelector('#btn-next')?.addEventListener('click', () => {
    if (!game.level) return;
    const list = playableLevels();
    const idx = list.findIndex((l) => l.id === game.level!.id);
    const next = list[idx + 1];
    if (next) game.transitionToLevel(next.id);
  });
  p.querySelector('#btn-lb')?.addEventListener('click', () => {
    const host = p.querySelector('#lb-host');
    if (!host || !game.level) return;
    const lv = game.level;
    // Prefer native Game Center online board on iOS.
    if (gameCenterAvailable()) {
      void showOnlineLeaderboard(game.save.character, lv.id).then((ok) => {
        if (!ok) {
          if (host.querySelector('.lb-panel')) host.innerHTML = '';
          else host.appendChild(renderLocalLb(game));
        }
      });
      return;
    }
    if (host.querySelector('.lb-panel')) {
      host.innerHTML = '';
      return;
    }
    host.appendChild(renderLocalLb(game));
  });
  return p;
}

function endPortrait(game: Game): string {
  const id = game.trial?.character ?? game.save.character;
  const url = charPortraitUrl(id);
  if (!url) return '';
  return `<img class="end-portrait who-${id}" src="${url}" width="112" height="112" alt="" />`;
}

function teachIcon(tip: NonNullable<Game['teachTip']>): string {
  if (tip === 'cast') return 'wind';
  if (tip === 'boss') return 'crown';
  return 'shove';
}

function teachCopy(tip: NonNullable<Game['teachTip']>, dict: ReturnType<typeof t>): string {
  if (tip === 'cast') return dict.tipMageBreeze;
  if (tip === 'boss') return dict.tipBossWear;
  if (tip === 'gear') return dict.tipTechGloves;
  return dict.tipShoveHold;
}

/** Star-SP meter on the win card (tech hidden). */
function skillProgressLine(game: Game): string {
  if (game.save.character === 'tech') return '';
  const dict = t();
  const m = starSpMeter(sumStarsOfProgress(progressOf(game.save)));
  const pct = Math.min(100, Math.round((m.into / Math.max(1, m.step)) * 100));
  return `<div class="sp-meter-box" aria-live="polite">
    <div class="sp-meter-head"><span>${icon('star', 'xs')} ${fmt(dict.spNextMeter, { into: m.into, step: m.step, left: m.remaining })}</span><b>${pct}%</b></div>
    <div class="sp-meter-track"><i style="width:${pct}%"></i></div>
  </div>`;
}

function starGlyphs(n: number): string {
  const filled = Math.min(3, Math.max(0, Math.floor(n)));
  return '★'.repeat(filled) + '☆'.repeat(3 - filled);
}

function endStarsTime(game: Game): string {
  const dict = t();
  const c = game.lastClear;
  if (!c || c.elapsed == null || c.stars == null) return '';
  const stars = starGlyphs(c.stars);
  const line =
    c.stars >= 3 ? dict.starLine3 : c.stars === 2 ? dict.starLine2 : dict.starLine1;
  const best =
    c.bestTime != null
      ? `<span class="clear-best">${dict.clearBest} ${formatClearTime(c.bestTime)}</span>`
      : '';
  return `<div class="clear-stars-time" aria-live="polite">
    <div class="star-row" aria-label="${line}">${stars}</div>
    <p class="star-line">${line}</p>
    <p class="clear-time"><span class="clear-time-lbl">${dict.clearTime}</span>
      <span class="clear-time-val tabular">${formatClearTime(c.elapsed)}</span>
      ${best}
    </p>
  </div>`;
}

function renderLocalLb(game: Game): HTMLElement {
  const dict = t();
  const lv = game.level!;
  const ch = game.save.character;
  const charLabel = getLang() === 'en' ? CHARACTERS[ch].nameEn : CHARACTERS[ch].nameZh;
  const title = fmt(dict.lbTitle, { station: stationName(lv), character: charLabel });
  const top = getLocalTop10(ch, lv.id);
  const you = game.save.displayName.trim() || dict.renamePlaceholder;
  const rows = top.length
    ? top
        .map((e, i) => {
          const mine = e.name === you ? ' mine' : '';
          return `<li class="lb-row${mine}"><span class="lb-rank">${i + 1}</span><span class="lb-name">${e.name}${mine ? ` · ${dict.lbYou}` : ''}</span><span class="lb-stars">${starGlyphs(e.stars)}</span><span class="lb-time tabular">${formatClearTime(e.time)}</span></li>`;
        })
        .join('')
    : `<li class="lb-empty">${dict.lbEmpty}</li>`;
  const panel = el(`<div class="lb-panel panel" role="dialog" aria-label="${dict.lbLocal}">
    <h2>${title}</h2>
    <p class="howto">${dict.lbSub}</p>
    <ol class="lb-list">${rows}</ol>
    <button type="button" class="ghost" id="btn-lb-close">${dict.lbClose}</button>
  </div>`);
  panel.querySelector('#btn-lb-close')?.addEventListener('click', () => panel.remove());
  return panel;
}

/** Station courtesy line on a clear. Win path only — caller gates on `win`. */
function endCourtesy(game: Game): string {
  const dict = t();
  const s = pickCourtesy(game.level?.id);
  return `<div class="courtesy-chip" role="status">
  ${icon('crowd', 'xs')}
  <div class="courtesy-lines">
    <span class="courtesy-lbl">${dict.courtesyChip}</span>
    <span class="courtesy-zh">${s.zh}</span>
    <span class="courtesy-en">${s.en}</span>
  </div>
</div>`;
}

function endBonus(game: Game): string {
  const dict = t();
  const c = game.lastClear;
  const star = icon('star', 'sm');
  if (game.save.character === 'tech') {
    return `<p class="bonus">${star}${fmt(dict.coinGain, { n: c?.coins ?? 0 })}</p>`;
  }
  const progress = skillProgressLine(game);
  const n = c?.spGained ?? (c?.awarded ? 1 : 0);
  if (n > 0) return `<p class="bonus">${star}${fmt(dict.clearBonusStars, { n })}</p>${progress}`;
  if (c && (c.count > 1 || (c.stars != null && c.bestStars != null && c.stars <= c.bestStars))) {
    return `<p class="howto">${dict.clearNoStarBonus}</p>${progress}`;
  }
  if (progress) return progress;
  return `<p class="howto">${dict.clearNoStarBonus}</p>`;
}

