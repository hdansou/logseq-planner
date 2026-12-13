// Small HTML helpers shared by the view renderers (pure strings, no DOM).

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** ` name` when `on`, else "": a boolean attribute. */
/** What a toolbar menu says of its choices in Planner (N87: a view in a page says `PAGE_NOTE` instead). */
export const SAVED_NOTE = "Saved with the view.";
/** The same note in a Planner frame on a page: the toolbar there changes that block's view only, kept in the graph (src/frames.ts). */
export const PAGE_NOTE = "Kept in this block, also after a restart. To save it to the view: Open in Planner, then Update.";

export const flag = (name: string, on: boolean): string => (on ? ` ${name}` : "");

/**
 * Prev / range label / next / Today for a view toolbar. Hooks: `data-<prefix>-nav="prev|next|today"` and
 * `data-<prefix>-range` (e.g. `tl`, `cal`).
 */
export function viewNav(prefix: string, label: string): string {
  return `<div class="pl-nav">`
    + `<button type="button" class="pl-btn pl-nav-step" data-${prefix}-nav="prev" aria-label="Previous">‹</button>`
    + `<b class="pl-nav-range" data-${prefix}-range aria-live="polite">${esc(label)}</b>`
    + `<button type="button" class="pl-btn pl-nav-step" data-${prefix}-nav="next" aria-label="Next">›</button>`
    + `<button type="button" class="pl-btn" data-${prefix}-nav="today">Today</button></div>`;
}

/** A segmented control of `[value, text]` buttons carrying `data-<attr>="value"`, the current one pressed. */
export function segmented(label: string, attr: string, items: [string, string][], current: string): string {
  return `<div class="pl-seg" role="group" aria-label="${esc(label)}">${items
    .map(([value, text]) => `<button type="button" data-${attr}="${value}" aria-pressed="${value === current}">${esc(text)}</button>`).join("")}</div>`;
}

/** A pill button that is on or off (`aria-pressed`), carrying the boolean attribute `data-<attr>`. */
export function toggleButton(label: string, attr: string, pressed: boolean): string {
  return `<button type="button" class="pl-btn pl-toggle" data-${attr} aria-pressed="${pressed}">${esc(label)}</button>`;
}

/**
 * A menu trigger plus, when `open`, its popover; both inside one positioned anchor. `buttonText` is HTML (escape it).
 * Hooks: the trigger carries `data-control="<control>"`, the popover `data-popover="<id>"`.
 */
export function menu(id: string, open: boolean, label: string, buttonText: string, popover: () => string, control: string = id): string {
  const el = `pl-${id}`;
  return `<span class="pl-anchor"><span class="pl-field-label" id="${el}-label">${esc(label)}</span>`
    + `<button type="button" class="pl-menu-btn" id="${el}-btn" data-control="${control}" aria-haspopup="true" aria-expanded="${open}" aria-labelledby="${el}-label ${el}-btn">${buttonText}<span class="pl-caret" aria-hidden="true">▾</span></button>`
    + (open ? `<div class="pl-popover" data-popover="${id}">${popover()}</div>` : "")
    + `</span>`;
}

/**
 * A fieldset of checkbox rows (the "Done when" and Kanban "Show" popovers). `attrs` is each input's `data-*` attributes
 * as HTML (escape the values); `disabled` boxes cannot be changed.
 */
export function checkList(legend: string, items: { attrs: string; text: string; checked: boolean; disabled?: boolean }[]): string {
  return `<fieldset><legend>${esc(legend)}</legend>${items.map((i) =>
    `<label class="pl-row"><input type="checkbox" ${i.attrs}${flag("checked", i.checked)}${flag("disabled", !!i.disabled)}> ${esc(i.text)}</label>`).join("")}</fieldset>`;
}

/** A single-choice listbox of buttons carrying `data-option`; `value` "" stands for none. */
export function options(label: string, items: { value: string; text: string }[], current: string): string {
  return `<div role="listbox" aria-label="${esc(label)}">${items
    .map((o) => `<button type="button" role="option" class="pl-row" data-option="${esc(o.value)}" aria-selected="${o.value === current}">${esc(o.text)}</button>`)
    .join("")}</div>`;
}

/**
 * An error as text for the error bar. The host rejects SDK calls with plain objects (`{message, data, …}`), not Errors
 * (seen on the desktop app, N19), so `String(e)` would show "[object Object]".
 */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  if (typeof e === "object" && e !== null && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return "Unknown error";
  }
}
