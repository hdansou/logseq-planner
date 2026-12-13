// N83: a Planner panel on every page of a tag. A saved view lists tags in `showOn`; a page carrying one of them shows the
// view above its blocks, cut to that page as In context (N81), open and foldable. The panel is drawn into the page itself
// (`provideUI` with a `path`: the page's top grid, which the host empties on every route change), and `panelStyle` orders
// it between the title and the blocks. The fold and Open in Planner in its header go through `data-on-click` model
// handlers; N87: its body is a Planner frame (src/frame.ts), editable as in Planner, which reloads its own data, so a
// graph change redraws the panels only when which views show, or how, changed.
import { loadTagInfos, tagsTitle, type Dq } from "../core/schema";
import { validateViewConfig, withKnownTags } from "../core/view-config";
import type { Frames } from "../frames";
import type { SavedView, ViewStore } from "../storage";
import type { TagInfo } from "../types";
import { findView, macroViewName, OPEN_VIEW } from "./block";
import { BLOCK_CLASS } from "./block-style";
import { errorText, esc } from "./html";

/** The `provideUI` key: the host wraps the template in `div#<plugin id>--planner-page-panel[data-injected-ui]`. */
export const PANEL_KEY = "planner-page-panel";
/** The page's top grid in the main area (title row, then `.ls-page-blocks`): the panel is appended to it. */
export const PANEL_PATH = "#main-content-container .page > div.relative.grid";
/** Panels on one page at most; the rest are named in one line (a graph with many views on one tag stays cheap). */
export const MAX_PANELS = 5;

/** Model handler: fold or open a panel; the summary carries the saved view id (`data-view-id`). */
export const PANEL_FOLD = "plannerPanelFold";

/** Host CSS (`provideStyle`): the panel's wrapper between the page title and the blocks of the grid it is appended to. */
export const panelStyle = (): string =>
  `${PANEL_PATH} > [data-injected-ui$="--${PANEL_KEY}"] { order: 1; }\n${PANEL_PATH} > .ls-page-blocks { order: 2; }\n`
  + `${PANEL_PATH} > [data-injected-ui$="--${PANEL_KEY}"]:empty { display: none; }\n`;

/** A route path → the page it shows: by name (decoded, lower-case: `:block/name`) or by uuid; null for other routes. */
export function routePage(path: string): { name: string } | { uuid: string } | null {
  const m = /^\/page\/([^?#]+)/.exec(path);
  if (!m) return null;
  let id = m[1];
  try {
    id = decodeURIComponent(id);
  } catch {
    // a malformed escape ("100% done" unencoded): the name as written
  }
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? { uuid: id.toLowerCase() } : { name: id.toLowerCase() };
}

const PAGE_PULL = "(pull ?p [:db/id :block/uuid :block/title {:block/tags [:db/ident]}])";
/** A page by `:block/name`: names as one collection input of strings (a top-level string input is EDN-read by the host). */
export const PAGE_BY_NAME_QUERY = `[:find ${PAGE_PULL}
          :in $ [?n ...]
          :where [?p :block/name ?n]]`;
/** A page by uuid (`#uuid` input); a block's uuid (a zoomed block) is not a page. */
export const PAGE_BY_UUID_QUERY = `[:find ${PAGE_PULL}
          :in $ ?u
          :where [?p :block/uuid ?u] [?p :block/name]]`;

/** N86: the titles of the blocks on a page holding a Planner macro (page id as a number input). */
export const PAGE_MACROS_QUERY = `[:find ?t
          :in $ ?p
          :where [?b :block/page ?p] [?b :block/title ?t] [(clojure.string/includes? ?t "{{renderer :planner")]]`;

/** Every `{{renderer :planner, …}}` macro's arguments in a block title (`[":planner", …]`, as the host splits them). */
export function plannerMacros(title: string): string[][] {
  const out: string[][] = [];
  let from = 0;
  for (;;) {
    const open = title.indexOf("{{renderer :planner", from);
    if (open < 0) return out;
    const close = title.indexOf("}}", open);
    if (close < 0) return out;
    out.push(title.slice(open + "{{renderer ".length, close).split(",").map((a) => a.trim()));
    from = close + 2;
  }
}

interface PageRow { id: number; uuid?: string; title: string; tags?: { ident?: string }[] }

/** The SDK and graph access the panels need; `src/app.ts` wires the real ones. */
export interface PanelDeps {
  dq: Dq;
  views: ViewStore;
  /** `logseq.provideUI` with a host selector; an empty template removes what it showed. */
  provideUI(ui: { key: string; path: string; template: string }): void;
  /** N87: the Planner frames (src/frames.ts): each panel's body is one. */
  frames: Pick<Frames, "html" | "forget">;
  /** Folded panels by saved view id, on this device (plugin settings). */
  folds: { get(): Record<string, true>; set(next: Record<string, true>): void };
}

export interface PagePanels {
  /** The host showed another route: draws the panels of that page, or clears them. */
  route(path: string): Promise<void>;
  /** The graph changed: draws the current page's panels again. */
  refresh(): Promise<void>;
  /** The fold handler: keeps that view's panel folded or open; the details toggled itself, the next draw follows. */
  fold(viewId: string): Promise<void>;
  /** Another graph: forgets the route and clears the panel. */
  reset(): void;
}

/** One panel: a `details` (open unless folded) whose summary names the view and opens it; the body is the frame (or a message). */
function panelHtml(saved: SavedView, body: string, open: boolean, tags: string): string {
  return `<details class="${BLOCK_CLASS} planner-panel" data-planner-block data-planner-panel="${esc(saved.id)}" data-view-kind="${saved.config.kind}"${open ? " open" : ""}>`
    + `<summary class="pl-block-head" data-on-click="${PANEL_FOLD}" data-view-id="${esc(saved.id)}"><b class="pl-block-name" title="${esc(saved.name)}">${esc(saved.name)}</b>`
    + `<span class="pl-block-tags">${esc(tags)}</span>`
    + `<button type="button" class="pl-btn" data-on-click="${OPEN_VIEW}" data-view-id="${esc(saved.id)}">Open in Planner</button></summary>`
    + `<div class="pl-block-view">${body}</div></details>`;
}

export function createPagePanels(deps: PanelDeps): PagePanels {
  let current: string | null = null;
  /** Draws are chained; a draw for a route that is no longer current shows nothing. */
  let chain: Promise<void> = Promise.resolve();
  /** What the panel shows now: the same template is not drawn again (its frames would reload). */
  let shown: string | null = null;
  /** The frame keys drawn now (forgotten when no longer shown). */
  let keys: string[] = [];
  /** `sig`: the template without the fold state (a fold toggles the details itself; drawing again would reload the frames). */
  const show = (template: string, next: string[] = [], sig = template) => {
    for (const k of keys) if (!next.includes(k)) deps.frames.forget(k);
    keys = next;
    if (sig === shown) return;
    shown = sig;
    deps.provideUI({ key: PANEL_KEY, path: PANEL_PATH, template });
  };

  async function findPage(path: string): Promise<PageRow | null> {
    const target = routePage(path);
    if (!target) return null;
    const rows = "name" in target
      ? ((await deps.dq(PAGE_BY_NAME_QUERY, [target.name])) as [PageRow][])
      : ((await deps.dq(PAGE_BY_UUID_QUERY, `#uuid "${target.uuid}"`)) as [PageRow][]);
    return rows[0]?.[0] ?? null;
  }

  /** One view's panel: its frame, cut to the page; a view that does not validate is its message. */
  function panelOf(saved: SavedView, tags: TagInfo[], page: PageRow, key: string, unfolded = false): string {
    const open = unfolded || !deps.folds.get()[saved.id];
    try {
      const config = withKnownTags(saved.config, tags);
      const view = validateViewConfig(config, tags);
      const spec = { config, name: saved.name, viewId: saved.id, quick: false, scope: { page: page.id, uuid: String(page.uuid ?? ""), title: page.title }, panel: true, keep: key };
      return panelHtml(saved, deps.frames.html(key, spec, saved.name), open, tagsTitle(view.tags));
    } catch (e) {
      return panelHtml(saved, `<p class="pl-block-message" data-planner-message>“${esc(saved.name)}” cannot be shown: ${esc(errorText(e))}</p>`, open, "");
    }
  }

  async function draw(path: string) {
    const clear = () => (current === path ? show("") : undefined); // a newer route draws its own
    try {
      const page = await findPage(path);
      if (!page) return clear();
      const pageTags = new Set((page.tags ?? []).map((t) => t.ident).filter(Boolean));
      if (!pageTags.size) return clear();
      deps.views.invalidate();
      const matching = (await deps.views.list()).filter((v): v is SavedView => "config" in v && (v.config.showOn ?? []).some((i) => pageTags.has(i)));
      if (!matching.length) return clear();
      // N86: a view the page already shows in a block (by name, as the block finds it) gets no panel.
      const macros = ((await deps.dq(PAGE_MACROS_QUERY, page.id)) as [string][]).flatMap(([t]) => plannerMacros(t));
      const listed = await deps.views.list();
      const inBlocks = new Set(macros.flatMap((args) => {
        const name = macroViewName(args);
        const v = name ? findView(listed, name) : null;
        return v ? [v.id] : [];
      }));
      const views = matching.filter((v) => !inBlocks.has(v.id)).slice(0, MAX_PANELS);
      if (!views.length) return clear();
      const rest = matching.filter((v) => !inBlocks.has(v.id)).length - views.length;
      const more = rest ? `<div class="${BLOCK_CLASS}"><p class="pl-block-message" data-planner-panels-more>${rest} more saved view${rest === 1 ? " shows" : "s show"} on this page's tags. Open them from Planner's Saved views.</p></div>` : "";
      const tags = await loadTagInfos(deps.dq);
      if (current !== path) return;
      const frameKeys = views.map((v) => `panel:${page.id}:${v.id}`);
      const html = views.map((v, i) => panelOf(v, tags, page, frameKeys[i])).join("");
      const sig = views.map((v, i) => panelOf(v, tags, page, frameKeys[i], true)).join("");
      show(`<div class="planner-panels">${html}${more}</div>`, frameKeys, `${sig}${more}`);
    } catch (e) {
      console.error("Planner page panel:", e);
    }
  }

  const queue = (path: string | null) => (chain = chain.then(() => (path === null || path !== current ? undefined : draw(path))));

  return {
    route(path) {
      current = routePage(path) ? path : null; // routePage never throws (a malformed escape keeps the raw name)
      shown = null; // the host emptied the page's grid: whatever the new route shows is drawn
      if (!current) {
        show("");
        return chain;
      }
      return queue(current);
    },
    refresh: () => queue(current),
    fold(viewId) {
      const folds = { ...deps.folds.get() };
      if (folds[viewId]) delete folds[viewId];
      else folds[viewId] = true;
      deps.folds.set(folds);
      // No redraw: the click already toggled the details, and a redraw would drop the keyboard focus (Space on the header).
      return Promise.resolve();
    },
    reset() {
      current = null;
      show("");
    },
  };
}
