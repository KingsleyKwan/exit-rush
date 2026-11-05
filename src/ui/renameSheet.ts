import { t } from '../i18n';
import type { Game } from '../game/Game';
import { el } from './uiShared';

/** First-run / settings rename sheet. */
export function renderRenameSheet(game: Game, opts: { mandatory?: boolean } = {}): HTMLElement {
  const dict = t();
  const mandatory = opts.mandatory !== false && !game.save.renameSeen;
  const current = game.save.displayName;
  const sheet = el(`
    <div class="rename-sheet overlay" data-ui="1" role="dialog" aria-labelledby="rename-title">
      <div class="panel rename-panel">
        <h2 id="rename-title">${dict.renameTitle}</h2>
        <p class="howto">${dict.renameHint}</p>
        <label class="rename-label" for="rename-input">${dict.renameEdit}</label>
        <input id="rename-input" class="rename-input" type="text" maxlength="16"
          placeholder="${dict.renamePlaceholder}" value="${escapeAttr(current)}" autocomplete="nickname" />
        <p class="rename-err" id="rename-err" hidden>${dict.renameEmpty}</p>
        <button type="button" class="primary" id="btn-rename-ok">${dict.renameConfirm}</button>
        ${mandatory ? `<button type="button" class="ghost" id="btn-rename-skip">${dict.renameSkip}</button>` : `<button type="button" class="ghost" id="btn-rename-cancel">${dict.lbClose}</button>`}
      </div>
    </div>
  `);
  const input = sheet.querySelector('#rename-input') as HTMLInputElement;
  const err = sheet.querySelector('#rename-err') as HTMLElement;
  sheet.querySelector('#btn-rename-ok')?.addEventListener('click', () => {
    const v = input.value.trim();
    if (!v) {
      err.hidden = false;
      input.focus();
      return;
    }
    err.hidden = true;
    game.setDisplayName(v);
  });
  sheet.querySelector('#btn-rename-skip')?.addEventListener('click', () => game.skipRename());
  sheet.querySelector('#btn-rename-cancel')?.addEventListener('click', () => sheet.remove());
  requestAnimationFrame(() => input.focus());
  return sheet;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
