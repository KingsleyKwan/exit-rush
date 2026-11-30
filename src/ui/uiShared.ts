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
export const PORTRAITS: PortraitKind[] = ['hero', 'normal', 'stench', 'family', 'brat', 'couple', 'angry', 'luggage', 'squat', 'loud'];

/** Character portrait cropped from the concept sheet (public/art/portraits.webp). */
export function portrait(kind: PortraitKind, cls = ''): string {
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
