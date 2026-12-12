// In-page block (N06b): `{{renderer :planner, <saved view name>}}` in a page shows a read-only picture of that saved
// view, drawn by the same `renderViewArea` as the workspace's view area. The slot is ordinary host DOM: no script and no
// listener of ours runs there, so the markup is made read-only here and every click goes through `data-on-click` to a
// model handler (`OPEN_NODE`, `OPEN_VIEW`). `createBlocks` keeps the live slots and redraws them on graph changes.
import { withoutRef } from "../core/display-title";
import { loadTagInfos, tagsTitle, type Dq, type ViewTags } from "../core/schema";
import type { ZoneOffset } from "../core/normalize";
import { defaultViewConfig, serializeViewConfig, validateViewConfig, VIEW_KINDS, withKnownTags, type ViewConfig, type ViewKind } from "../core/view-config";
import type { ListedView, SavedView, ViewStore } from "../storage";
import type { MacroSlotEvent, TagInfo } from "../types";
import { BLOCK_CLASS } from "./block-style";
import type { HostDocument } from "./host-keys";
import { esc, errorText } from "./html";
import { blockSession, readViewData, renderViewArea, type Now, type ViewData } from "./view-area";
import { localTime, localToday } from "./workspace";

/** The renderer macro's first argument. */
export const MACRO = ":planner";
/** What the slash command inserts; the user types the view's name after the comma. */
export const MACRO_TEXT = `{{renderer ${MACRO}, }}`;
/** Model handler: open the node whose uuid the clicked element carries (`data-uuid`). */
export const OPEN_NODE = "plannerOpenNode";
/** Model handler: open Planner on the saved view the clicked element carries (`data-view-id`). */
export const OPEN_VIEW = "plannerOpenView";
/** Model handler (N82): a quick view's kind tab; the element carries the block uuid (`data-uuid`) and the kind (`data-kind`). */
export const QUICK_KIND = "plannerQuickKind";
/** Model handler (N82): Open in Planner on a quick view; the element carries the block uuid (`data-uuid`). */
export const OPEN_QUICK = "plannerOpenQuick";
/** What the slash command "Planner quick view" inserts (N82): the user changes the kind and the tag. */
export const QUICK_MACRO_TEXT = `{{renderer ${MACRO}, kanban, Task}}`;
/** Without the host document (cross-origin) gone slots cannot be seen: at most this many are kept, the oldest dropped. */
export const MAX_BLIND_SLOTS = 20;

/**
 * The view name a renderer macro asks for: null when the macro is not Planner's (`arguments[0]` is not `:planner`),
 * else the other arguments joined with ", " (the host splits the macro at commas, and a name may contain them), trimmed.
 */
export function macroViewName(args: readonly string[]): string | null {
  if (args[0]?.trim() !== MACRO) return null;
  return args.slice(1).join(", ").trim();
}

/** A quick view's macro (N82): a view kind, then the view's tags by name. */
export interface QuickArgs {
  kind: ViewKind;
  /** Tag titles as written; empty when none follows the kind. */
  tags: string[];
}

/**
 * N82: `{{renderer :planner, kanban, Task}}` → `{kind, tags}` when the first argument is a view kind (any case); the tags
 * are the other arguments, each also split at "+", with a typed "#" or "[[ ]]" dropped. Written without "#": picking a
 * tag from Logseq's # menu tags the macro block itself and leaves nothing in the macro (seen live). Null otherwise.
 */
export function quickArgs(args: readonly string[]): QuickArgs | null {
  if (args[0]?.trim() !== MACRO) return null;
  const kind = args[1]?.trim().toLowerCase();
  if (!VIEW_KINDS.includes(kind as ViewKind)) return null;
  const tags = args.slice(2).flatMap((a) => a.split("+"))
    .map((t) => t.trim().replace(/^#/, "").replace(/^\[\[(.*)\]\]$/, "$1").trim()).filter(Boolean);
  return { kind: kind as ViewKind, tags };
}

/** N81: the page a block is on: `[id title]`, by a `#uuid` input. */
export const PAGE_OF_QUERY = `[:find ?p ?title ?pu
          :in $ ?u
          :where [?blk :block/uuid ?u] [?blk :block/page ?p] [?p :block/title ?title] [?p :block/uuid ?uu] [(str ?uu) ?pu]]`;

/**
 * N81 in context: what a view block keeps: blocks that reference the page (inline link, tag or node property), blocks on the page, and
 * the page itself (a page that is a node of the view, e.g. a #Project page). The page's id as a number input.
 */
export const SCOPE_QUERY = `[:find ?b
          :in $ ?p
          :where (or [?b :block/refs ?p] [?b :block/page ?p] [(identity ?p) ?b])]`;

export interface PageScope {
  title: string;
  /** The page's uuid: its refs leave the titles in context (N84). */
  uuid: string;
  ids: ReadonlySet<number>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** N81: what the page the block `uuid` is on keeps in context; null when the block or its page is not found. */
export async function loadPageScope(dq: Dq, uuid: string): Promise<PageScope | null> {
  if (!UUID_RE.test(uuid)) return null;
  const page = (await dq(PAGE_OF_QUERY, `#uuid "${uuid}"`)) as [number, string, string][];
  if (!page.length) return null;
  const [id, title, pageUuid] = page[0];
  return { title, uuid: pageUuid, ids: await scopeIds(dq, id) };
}

/**
 * N81: the view's data in context: the nodes in it, their links to other kept nodes, and the tasks linked to a kept
 * node (their node ids cut to the kept ones). With the page's uuid, titles lose their refs to the page (N84: every card
 * there links it).
 */
export function scopeData(data: ViewData, ids: ReadonlySet<number>, pageUuid?: string): ViewData {
  const title = (t: string) => (pageUuid ? withoutRef(t, pageUuid) : t);
  const nodes = data.nodes.filter((n) => ids.has(n.id));
  const kept = new Set(nodes.map((n) => n.id));
  const tasks = data.tasks
    .map((t) => ({ ...t, title: title(t.title), nodeIds: t.nodeIds.filter((id) => kept.has(id)) }))
    .filter((t) => t.nodeIds.length > 0);
  return { ...data, nodes: nodes.map((n) => ({ ...n, title: title(n.title), links: n.links.filter((id) => kept.has(id)) })), tasks };
}

/** The saved view named `name`: the exact name first, then ignoring case; null when none matches. */
export function findView(views: readonly ListedView[], name: string): ListedView | null {
  const lower = name.toLowerCase();
  return views.find((v) => v.name === name) ?? views.find((v) => v.name.toLowerCase() === lower) ?? null;
}

const root = (attrs: string, body: string) => `<div class="${BLOCK_CLASS}" data-planner-block${attrs}>${body}</div>`;
const quoted = (name: string) => `“${esc(name)}”`;

/** A block that shows a message instead of a view. `html` is already escaped. */
export const messageBlock = (html: string): string => root(" data-planner-message", `<p class="pl-block-message">${html}</p>`);

/** No saved view by that name: the message names the views that exist, or says to save one. */
export function unknownViewBlock(name: string, views: readonly ListedView[]): string {
  const names = [...new Set(views.map((v) => v.name))].map(quoted).join(", ");
  // "kanbn, Task": a quick view whose kind is misspelled reads as a view name with a comma.
  const kinds = name.includes(",") ? " For a quick view, start with a kind: timeline, calendar, agenda, kanban or matrix." : "";
  return messageBlock(`No saved Planner view named ${quoted(name)}. ${names ? `Saved views: ${names}.` : "Save a view in Planner first."}${kinds}`);
}

/** A saved view that cannot be shown: its config does not parse, a tag or property is gone, or loading failed. */
export const failedViewBlock = (name: string, reason: string): string =>
  messageBlock(`<b>${quoted(name)}</b> cannot be shown: ${esc(reason)}`);

/** Elements that open a node in the workspace, by the attribute that carries the uuid. */
const OPEN_ATTRS = ["data-tl-open", "data-cal-open", "data-ag-open", "data-kb-open", "data-mx-open"];

/**
 * The view's HTML made read-only for the host page (no script runs there): connectors, the Kanban Move menus, drag,
 * workspace actions, Timeline toggles, the empty Kanban cell's "Drop here" and the Matrix's drag hint are taken out (a toggle leaves the empty placeholder a row without one has);
 * the Timeline's earlier / later jumps and the Calendar's "+N more" become text; Agenda and Kanban "Show more" become
 * "N more"; folded Agenda buckets are closed (their entries are rendered, so the browser's own toggle shows them);
 * every element that opens a node gets `data-on-click` → `OPEN_NODE` with its uuid in `data-uuid`. `doc` parses it.
 */
export function readOnly(html: string, doc: Document): string {
  const t = doc.createElement("template");
  t.innerHTML = html;
  const all = (sel: string) => [...t.content.querySelectorAll<HTMLElement>(sel)];
  const el = (tag: string, attrs: Record<string, string>, text: string) => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    e.textContent = text;
    return e;
  };
  all("[data-tl-links], .pl-kb-move-anchor, .pl-mx-move-anchor, [data-mx-drag-hint], [data-cal-drag-hint], [data-cal-tray][data-empty], [data-ag-dropbar], [data-action]").forEach((e) => e.remove());
  all("[draggable]").forEach((e) => e.removeAttribute("draggable"));
  all(".pl-kb-drop").forEach((e) => (e.textContent = "")); // "Drop here": nothing can be dropped in a block
  all("details[open]").forEach((e) => e.removeAttribute("open"));
  all("[data-tl-resize]").forEach((e) => e.remove());
  all("[data-tl-toggle]").forEach((e) => e.replaceWith(el("span", { class: "pl-tl-toggle", "aria-hidden": "true" }, "")));
  all("[data-tl-jump], [data-cal-more]").forEach((e) =>
    e.replaceWith(el("span", { class: e.className, style: e.getAttribute("style") ?? "", "data-planner-text": "" }, e.textContent ?? "")));
  all("[data-ag-more], [data-kb-more], [data-mx-more], [data-cal-tray-more]").forEach((e) =>
    e.replaceWith(el("p", { class: "pl-block-more", "data-planner-text": "" }, `${Number(e.dataset.rest).toLocaleString("en-US")} more`)));
  for (const attr of OPEN_ATTRS) {
    all(`[${attr}]`).forEach((e) => {
      e.setAttribute("data-on-click", OPEN_NODE);
      e.setAttribute("data-uuid", e.getAttribute(attr)!);
    });
  }
  return t.innerHTML;
}

/** A saved view's block: the header (name, tags, Open in Planner) and the read-only view. */
export function viewBlock(saved: SavedView, view: ViewTags, viewHtml: string, doc: Document, scope?: { title: string; shown: number; total: number }, quick?: { uuid: string }): string {
  const chip = scope ? `<span class="pl-block-scope" data-planner-scope>Only ${esc(scope.title)} · ${scope.shown} of ${scope.total} nodes</span>` : "";
  const head = quick
    // N82: a quick view is named by its tags; its kind tabs and Open in Planner carry the block's uuid.
    ? `<div class="pl-block-head"><b class="pl-block-name" title="${esc(tagsTitle(view.tags))}">${esc(tagsTitle(view.tags))}</b>`
      + `<span class="pl-seg pl-block-kinds" role="group" aria-label="View">${VIEW_KINDS.map((k) => `<button type="button" class="pl-seg-btn" data-on-click="${QUICK_KIND}" data-uuid="${esc(quick.uuid)}" data-kind="${k}" aria-pressed="${k === saved.config.kind}">${KIND_TITLES[k]}</button>`).join("")}</span>`
      + `${chip}<button type="button" class="pl-btn" data-on-click="${OPEN_QUICK}" data-uuid="${esc(quick.uuid)}">Open in Planner</button></div>`
    : `<div class="pl-block-head"><b class="pl-block-name" title="${esc(saved.name)}">${esc(saved.name)}</b><span class="pl-block-tags">${esc(tagsTitle(view.tags))}</span>${chip}`
      + `<button type="button" class="pl-btn" data-on-click="${OPEN_VIEW}" data-view-id="${esc(saved.id)}">Open in Planner</button></div>`;
  return root(` data-view-kind="${saved.config.kind}"`, head + `<div class="pl-block-view">${readOnly(viewHtml, doc)}</div>`);
}

const KIND_TITLES: Record<ViewKind, string> = { timeline: "Timeline", calendar: "Calendar", agenda: "Agenda", kanban: "Kanban", matrix: "Matrix" };

/** N81: what a view in context shows on a page nothing about it links yet (the view's own empty state would be wrong). */
export const emptyInContext = (view: ViewTags, page: string): string =>
  `<p class="pl-block-message" data-planner-message>No ${esc(tagsTitle(view.tags))} nodes link “${esc(page)}” yet. Link the page from one, or write one on it.</p>`;

/** N81 / N83: the ids a page keeps in context, by the page's entity id. */
export async function scopeIds(dq: Dq, pageId: number): Promise<Set<number>> {
  const rows = (await dq(SCOPE_QUERY, pageId)) as [number][];
  return new Set(rows.map((r) => r[0]));
}

/** The SDK and graph access the blocks need; `src/app.ts` wires the real ones. */
export interface BlockDeps {
  dq: Dq;
  views: ViewStore;
  /** The host's first day of the week, 0 = Sunday; read on every pass. */
  weekStart(): Promise<number>;
  zone?: ZoneOffset;
  /** Today as a local `YYYY-MM-DD`; defaults to the machine's clock. */
  today?: () => string;
  /** The local time as `HH:MM`; defaults to the machine's clock. */
  time?: () => string;
  /** `logseq.provideUI`: draws `template` into the host slot. */
  provideUI(ui: { key: string; slot: string; reset: true; template: string }): void;
  /** The host document when it is reachable (desktop app), else null: then gone slots cannot be told apart. */
  host: HostDocument | null;
  /** The plugin frame's document (parses the view HTML for `readOnly`). */
  doc: Document;
}

export interface Blocks {
  /** A renderer macro was drawn: when it is Planner's, its slot is kept and drawn (with any other slot waiting). */
  slotted(e: MacroSlotEvent): Promise<void>;
  /** The graph changed: every kept slot is drawn again. Never rejects. */
  refresh(): Promise<void>;
  /** Another graph was opened: forgets every slot (they belong to the old graph's pages) and the draws still owed. */
  reset(): void;
  /** Resolves when no draw is running or owed (tests). */
  idle(): Promise<void>;
  /** The kept slots, oldest first (tests). */
  slots(): string[];
  /** N82: a quick view's kind tab: that block shows `kind` for this session; its slots are drawn again. */
  quickKind(uuid: string, kind: ViewKind): Promise<void>;
  /** N82: the config a quick view block shows now (Open in Planner), null when the block is not a quick view. */
  quickConfig(uuid: string): ViewConfig | null;
}

/**
 * The live in-page blocks. A registry of slots (slot id → view name and block uuid, oldest first); a pass draws the
 * slots asked for: it reads the week start, the tags and the saved views once, loads each saved view once however many
 * blocks show it, and draws every slot. One pass at a time; slots asked for meanwhile are drawn together by the next.
 * Before each pass, slots whose element is gone from the host document are dropped; cross-origin they cannot be seen,
 * so the registry keeps the newest `MAX_BLIND_SLOTS`.
 */
export function createBlocks(deps: BlockDeps): Blocks {
  const registry = new Map<string, { args: readonly string[]; uuid: string }>();
  /** N82: a quick view's kind picked by its tabs, by block uuid; this session only (the macro's kind is the lasting one). */
  const kinds = new Map<string, ViewKind>();
  /** N82: the config each quick view block showed last, by block uuid (Open in Planner). */
  const quickConfigs = new Map<string, ViewConfig>();
  let owed: Set<string> | null = null;
  let running: Promise<void> | null = null;

  const show = (slot: string, template: string) => deps.provideUI({ key: `planner-block-${slot}`, slot, reset: true, template });
  const message = errorText;

  const prune = () => {
    const host = deps.host;
    if (!host) return;
    for (const slot of [...registry.keys()]) if (!host.querySelector(`#${CSS.escape(slot)}`)) registry.delete(slot);
  };

  type Loaded = { config: ViewConfig; view: ViewTags; data: ViewData } | { error: string };

  /** One saved view's data, loaded once per pass however many blocks show it; a failure becomes its message. */
  async function load(saved: SavedView, tags: TagInfo[]): Promise<Loaded> {
    try {
      const config = withKnownTags(saved.config, tags);
      const view = validateViewConfig(config, tags);
      return { config, view, data: await readViewData(deps.dq, config, tags, deps.zone) };
    } catch (e) {
      return { error: message(e) };
    }
  }

  /** One block's HTML: the loaded view, cut to the block's page when the view is in context (N81). */
  async function draw(saved: SavedView, loaded: Loaded, tags: TagInfo[], now: Now, slot: { uuid: string }, quick = false): Promise<string> {
    if ("error" in loaded) return failedViewBlock(saved.name, loaded.error);
    try {
      const { config, view } = loaded;
      let data = loaded.data;
      let scope: { title: string; shown: number; total: number } | undefined;
      if (config.context === "page") {
        const page = await loadPageScope(deps.dq, slot.uuid);
        if (!page) return failedViewBlock(saved.name, "the page this block is on was not found");
        data = scopeData(loaded.data, page.ids, page.uuid);
        scope = { title: page.title, shown: data.nodes.length, total: loaded.data.nodes.length };
      }
      // N81: in context with nothing about this page, the view's own empty state ("No #Task nodes yet") would be wrong.
      // A tag with no nodes at all keeps the view's own empty state ("No #Task nodes yet").
      if (scope && !data.nodes.length && loaded.data.nodes.length) {
        return viewBlock(saved, view, emptyInContext(view, scope.title), deps.doc, scope, quick ? slot : undefined);
      }
      const area = renderViewArea({ tags, config, view, ...data, session: blockSession() }, () => now);
      return viewBlock(saved, view, area.view, deps.doc, scope, quick ? slot : undefined);
    } catch (e) {
      return failedViewBlock(saved.name, message(e));
    }
  }

  async function pass(asked: Set<string>) {
    prune();
    const targets = [...asked].filter((s) => registry.has(s));
    if (!targets.length) return;
    let tags: TagInfo[];
    let views: ListedView[];
    let now: Now;
    try {
      deps.views.invalidate(); // views saved or deleted since the last pass (another device, the workspace)
      const [weekStart, t, v] = await Promise.all([deps.weekStart(), loadTagInfos(deps.dq), deps.views.list()]);
      [tags, views, now] = [t, v, { today: (deps.today ?? localToday)(), time: (deps.time ?? localTime)(), weekStart }];
    } catch (e) {
      const html = messageBlock(`Planner could not load: ${esc(message(e))}`);
      return targets.forEach((s) => show(s, html));
    }
    const loads = new Map<string, Promise<Loaded>>(); // by saved view id (a quick view: its config): one load per view per pass
    const loaded = (v: SavedView) => loads.get(v.id) ?? loads.set(v.id, load(v, tags)).get(v.id)!;
    await Promise.all(targets.map(async (slot) => {
      const entry = registry.get(slot)!;
      const name = macroViewName(entry.args)!;
      const found = findView(views, name);
      const quick = found ? null : quickArgs(entry.args);
      const html = quick ? await drawQuick(quick, entry, tags, now, loaded)
        : !found ? unknownViewBlock(name, views)
        : "invalid" in found ? failedViewBlock(found.name, found.invalid)
        : await draw(found, await loaded(found), tags, now, entry);
      if (registry.has(slot)) show(slot, html);
    }));
  }

  /**
   * N82: a quick view: the named tags (exact title, then any case), the tab's kind or the macro's, the kind's defaults,
   * always in context. A missing or unknown tag is a message that says how to write the macro.
   */
  async function drawQuick(quick: QuickArgs, entry: { uuid: string }, tags: TagInfo[], now: Now, loaded: (v: SavedView) => Promise<Loaded>): Promise<string> {
    const kind = kinds.get(entry.uuid) ?? quick.kind;
    if (!quick.tags.length) {
      return messageBlock(`Name a tag after the kind, without #: ${esc(`{{renderer ${MACRO}, ${kind}, Task}}`)}. Picking a tag from Logseq's # menu tags this block instead.`);
    }
    const named: TagInfo[] = [];
    for (const title of quick.tags) {
      const lower = title.toLowerCase();
      const t = tags.find((x) => x.title === title) ?? tags.find((x) => x.title.toLowerCase() === lower);
      if (!t) return messageBlock(`No tag named “${esc(title)}”. Write the tag's name after the kind, without #: ${esc(`{{renderer ${MACRO}, ${kind}, Task}}`)}.`);
      if (!named.includes(t)) named.push(t);
    }
    const config: ViewConfig = { ...defaultViewConfig(named, kind), context: "page" };
    quickConfigs.set(entry.uuid, config);
    const view: SavedView = { id: `quick:${serializeViewConfig(config)}`, name: tagsTitle(named), config };
    return draw(view, await loaded(view), tags, now, entry, true);
  }

  /** Starts the next pass when none runs and slots are owed; the promise ends when nothing is owed any more. */
  const kick = (): Promise<void> => {
    if (running) return running;
    if (!owed) return Promise.resolve();
    const asked = owed;
    owed = null;
    running = pass(asked).catch((e: unknown) => console.error("Planner in-page block:", e)).finally(() => (running = null)).then(kick);
    return running;
  };
  const request = (slots: Iterable<string>) => {
    owed ??= new Set();
    for (const s of slots) owed.add(s);
    return kick();
  };

  return {
    slotted({ slot, payload }) {
      if (macroViewName(payload.arguments) === null) return Promise.resolve();
      registry.delete(slot); // re-inserted as the newest
      registry.set(slot, { args: payload.arguments, uuid: payload.uuid });
      if (!deps.host) while (registry.size > MAX_BLIND_SLOTS) registry.delete(registry.keys().next().value!);
      return request([slot]);
    },
    refresh: () => request(registry.keys()),
    reset() {
      registry.clear();
      kinds.clear();
      quickConfigs.clear();
      owed = null;
    },
    async idle() {
      while (running) await running;
    },
    slots: () => [...registry.keys()],
    quickKind(uuid, kind) {
      kinds.set(uuid, kind);
      return request([...registry].filter(([, e]) => e.uuid === uuid).map(([slot]) => slot));
    },
    quickConfig: (uuid) => quickConfigs.get(uuid) ?? null,
  };
}
