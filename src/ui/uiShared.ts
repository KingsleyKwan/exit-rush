import { t, getLang } from '../i18n';
import { publicUrl } from '../game/publicUrl';
import type { Game } from '../game/Game';
import { isLevelUnlocked, playableLevels, type LevelDef } from '../game/levels';
import { progressOf } from '../game/storage';
import type { QualitySetting } from '../game/storage';
import type { PassengerKind } from '../game/PassengerTypes';
import { bookMarks } from '../game/SpellTree';
import { icon, langIcon } from './icons';

export function el(html: string): HTMLElement {
  const d = document.createElement('div');
  d.innerHTML = html.trim();
  return d.firstElementChild as HTMLElement;
}

/**
 * URL for a file in /public. Uses Vite's base so GitHub Pages (`/exit-rush/`)
 * and `capacitor://localhost/` both resolve. A page URL without a trailing
 * slash must not drop the subpath.
 */
export const asset = (f: string): string => publicUrl(f);

export type PortraitKind = 'hero' | PassengerKind;
export const PORTRAITS: PortraitKind[] = ['hero', 'normal', 'rusher', 'stench', 'family', 'brat', 'couple', 'angry', 'luggage', 'squat', 'loud'];

const RUSHER_PORTRAIT_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
    <defs>
      <radialGradient id="bg" cx="50%" cy="45%" r="60%">
        <stop offset="0%" stop-color="#2c4a7c"/>
        <stop offset="100%" stop-color="#111a2b"/>
      </radialGradient>
    </defs>
    <rect width="120" height="120" rx="14" fill="url(#bg)"/>
    <g stroke="#ef5350" stroke-width="3" stroke-linecap="round" opacity=".55">
      <line x1="8" y1="26" x2="28" y2="26"/><line x1="4" y1="42" x2="22" y2="42"/><line x1="10" y1="82" x2="26" y2="82"/>
      <line x1="94" y1="22" x2="112" y2="22"/><line x1="98" y1="38" x2="115" y2="38"/>
    </g>
    <path d="M24 120v-18c0-18 14-28 36-28s36 10 36 28v18z" fill="#1b2b4a"/>
    <polygon points="48,74 60,104 72,74" fill="#ffffff"/>
    <polygon points="56,76 64,76 66,112 60,118 54,112" fill="#d32f2f"/>
    <circle cx="60" cy="48" r="24" fill="#f2c6a0"/>
    <path d="M35 44c2-18 14-26 26-26 14 0 24 8 25 26-5-7-12-10-25-10-12 0-20 3-26 10z" fill="#1c1c22"/>
    <rect x="42" y="42" width="14" height="10" rx="2.5" fill="#d8f1ff" stroke="#16181e" stroke-width="2.6"/>
    <rect x="64" y="42" width="14" height="10" rx="2.5" fill="#d8f1ff" stroke="#16181e" stroke-width="2.6"/>
    <line x1="56" y1="46" x2="64" y2="46" stroke="#16181e" stroke-width="2.6"/>
    <circle cx="49" cy="47" r="2.2" fill="#16181e"/><circle cx="71" cy="47" r="2.2" fill="#16181e"/>
    <path d="M43 38l11 3M77 38l-11 3" stroke="#1c1c22" stroke-width="2.8" stroke-linecap="round"/>
    <ellipse cx="60" cy="60" rx="6" ry="4.5" fill="#b71c1c"/>
    <rect x="78" y="88" width="28" height="20" rx="3.5" fill="#4e342e" stroke="#2c1d18" stroke-width="2"/>
    <rect x="88" y="83" width="8" height="5" rx="1.5" fill="none" stroke="#2c1d18" stroke-width="2.2"/>
    <rect x="90" y="96" width="4" height="4" rx="1" fill="#ffd54f"/>
  </svg>`,
)}`;

/** Character portrait cropped from the concept sheet (public/art/portraits.webp). */
export function portrait(kind: PortraitKind, cls = ''): string {
  if (kind === 'rusher') {
    return `<span class="portrait portrait-one ${cls}" aria-hidden="true" style="background-image:url('${RUSHER_PORTRAIT_SVG}')"></span>`;
  }
  // Squat and loud were never on the 8-frame strip. Their busts are separate files
  // so the strip's 800% crop math stays put.
  if (kind === 'squat' || kind === 'loud') {
    return `<span class="portrait portrait-one ${cls}" aria-hidden="true" style="background-image:url('${asset(`art/portrait-${kind}.webp`)}')"></span>`;
  }
  const sheet: PortraitKind[] = ['hero', 'normal', 'stench', 'family', 'brat', 'couple', 'angry', 'luggage'];
  const i = Math.max(0, sheet.indexOf(kind));
  return `<span class="portrait ${cls}" aria-hidden="true" style="background-image:url('${asset('art/portraits.webp')}');background-position:${(i / (sheet.length - 1)) * 100}% 0"></span>`;
}

export const backdrop = (): string => `<div class="backdrop" aria-hidden="true" style="background-image:url('${asset('art/key-art.webp')}')"></div>`;

/** Language toggle shows the language you'd switch TO. */
export const langBtn = (cls = 'icon-btn'): string => {
  const dict = t();
  return `<button type="button" class="${cls}" data-act="lang" title="${dict.language}" aria-label="${dict.language}">${langIcon(getLang() === 'en' ? '粵' : 'EN')}</button>`;
};

export const iconBtn = (act: string, name: string, label: string, extra = ''): string =>
  `<button type="button" class="icon-btn" data-act="${act}" title="${label}" aria-label="${label}" ${extra}>${icon(name)}</button>`;

export function screenBar(title: string, iconName: string, right = ''): string {
  const dict = t();
  return `
    <div class="top-bar" data-ui="1">
      ${iconBtn('menu-back', 'back', dict.back)}
      <div class="bar-title">${icon(iconName, 'sm')}<span>${title}</span></div>
      <div class="bar-right">${right}</div>
    </div>`;
}

export const pointsChip = (game: Game): string => {
  const pts = game.save.character === 'mage'
    ? (game.save.mage.loadouts[game.save.mage.active]?.points ?? 0)
    : game.save.skills.points;
  return `<span class="chip points-chip" title="${t().skillPoints}" aria-label="${t().skillPoints}: ${pts}">${icon('star', 'sm')}<b>${pts}</b></span>`;
};

export const QUALITY_CYCLE: QualitySetting[] = ['auto', 'low', 'high'];

export function qualityLabel(game: Game): string {
  const dict = t();
  const name = (q: 'low' | 'high') => (q === 'low' ? dict.qualityLow : dict.qualityHigh);
  const setting = game.save.quality;
  return setting === 'auto' ? `${dict.qualityAuto} · ${name(game.quality)}` : name(setting);
}

export const stationName = (lv: Pick<LevelDef, 'stationEn' | 'stationZh'>): string =>
  getLang() === 'en' ? lv.stationEn : lv.stationZh;

export const stationAlt = (lv: Pick<LevelDef, 'stationEn' | 'stationZh'>): string =>
  getLang() === 'en' ? lv.stationZh : lv.stationEn;

/** First unlocked station that is still uncleared. Never skips ahead of that frontier. */
export function nextLevel(game: Game): LevelDef {
  const list = playableLevels();
  const cleared = new Set(progressOf(game.save).cleared);
  const nxt = list.find((l) => isLevelUnlocked(game.save, l.id) && !cleared.has(l.id));
  if (nxt) return nxt;
  const unlocked = list.filter((l) => isLevelUnlocked(game.save, l.id));
  return unlocked[unlocked.length - 1] ?? list[0];
}

/**
 * v0.7: skill loadout strip (配點1/2/3). Tap a slot to make it active — applies from the next run.
 * `edit` adds the 改技能 shortcut (data-act="skills"), `reset` the 重置配點 button (skill tree only).
 */
export function loadoutStrip(game: Game, opts: { edit?: boolean; reset?: boolean; cls?: string } = {}): string {
  const dict = t();
  const isMage = game.save.character === 'mage';
  const loadouts = isMage ? game.save.mage.loadouts : game.save.loadouts;
  const active = isMage ? game.save.mage.active : game.save.activeLoadout;
  const live = isMage ? loadouts[active] : game.save.skills;
  const slots = loadouts
    .map((s, i) => {
      const on = i === active;
      const sk = on ? (live ?? s) : s;
      const name = dict.loadoutN.replace('{n}', String(i + 1));
      const u = (sk.ultStr ? 1 : 0) + (sk.ultSpd ? 1 : 0) + (sk.ultSta ? 1 : 0);
      const marks = isMage ? bookMarks(sk.known) : null;
      const counts = marks ? [marks.w, marks.i, marks.g] : [sk.str, sk.spd, sk.sta];
      const stars = marks ? marks.caps : u;
      const mix = marks && marks.mixes ? `+${marks.mixes}` : '';
      const l1 = isMage ? dict.wind : dict.strength;
      const l2 = isMage ? dict.ice : dict.speed;
      const l3 = isMage ? dict.grav : dict.staminaBranch;
      return `<button type="button" class="lo-slot ${on ? 'on' : ''}" data-slot="${i}" aria-pressed="${on}" aria-label="${name}: ${l1} ${counts[0]}, ${l2} ${counts[1]}, ${l3} ${counts[2]}${mix}">
        <b>${name}</b><small>${counts[0]}·${counts[1]}·${counts[2]}${mix}${stars ? `<i class="lo-ult">${'★'.repeat(stars)}</i>` : ''}</small>
      </button>`;
    })
    .join('');
  return `<div class="loadout-strip ${opts.cls ?? ''}" role="group" aria-label="${dict.loadoutLbl}">
    <span class="lo-lbl" aria-hidden="true">${icon('skills', 'xs')}</span>
    <div class="lo-slots">${slots}</div>
    ${opts.edit ? `<button type="button" class="lo-btn lo-edit" data-act="skills" title="${dict.editSkills}" aria-label="${dict.editSkills}">${icon('skills', 'xs')}<span>${dict.editSkills}</span></button>` : ''}
    ${opts.reset ? `<button type="button" class="lo-btn lo-reset" data-lo-reset="1" title="${dict.resetSkills}" aria-label="${dict.resetSkills}">${icon('restart', 'xs')}<span>${dict.resetSkills}</span></button>` : ''}
  </div>`;
}

/** Wire slot taps inside `scope` (rerender happens through Game hooks). */
export function wireLoadoutStrip(scope: ParentNode, game: Game): void {
  scope.querySelectorAll<HTMLElement>('.lo-slot[data-slot]').forEach((b) =>
    b.addEventListener('click', () => {
      game.audio.ui();
      game.setLoadout(Number(b.dataset.slot));
    }),
  );
}
