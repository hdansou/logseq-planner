// In-page block (N06b): `{{renderer :planner, <saved view name>}}` in a page shows that saved view. N87: the block is a
// Planner frame (src/frame.ts) running the workspace's embedded mode, so the view is editable as in Planner (Logseq
// passes a page no drag events: the frame is Planner's own page). `createBlocks` keeps the live slots, gives each its
// frame (src/frames.ts) and draws a message where there is no view to show.
import { withoutRef } from "../core/display-title";
import { loadTagInfos, tagsTitle, type Dq, type ViewTags } from "../core/schema";
import { defaultViewConfig, validateViewConfig, VIEW_KINDS, withKnownTags, type ViewConfig, type ViewKind } from "../core/view-config";
import type { Frames } from "../frames";
import type { ListedView, SavedView, ViewStore } from "../storage";
import type { MacroSlotEvent, TagInfo } from "../types";
import { BLOCK_CLASS } from "./block-style";
import type { FrameSpec } from "./frame-view";
import type { HostDocument } from "./host-keys";
import { esc, errorText } from "./html";
import type { ViewData } from "./view-area";

/** The renderer macro's first argument. */
export const MACRO = ":planner";
/**
 * What the slash command inserts: the block lists the saved views to pick from (`pickViewBlock`). Not `{{renderer
 * :planner, }}`: Logseq draws no macro that ends in a comma (seen live, nightly 2026-12-13), so nothing said what was missing.
 */
export const MACRO_TEXT = `{{renderer ${MACRO}}}`;
/** Model handler: put the saved view the clicked button names (`data-view-name`) into its block's macro (`data-block`). */
export const PICK_VIEW = "plannerPickView";
/** Model handler: open Planner on the saved view the clicked element carries (`data-view-id`). */
export const OPEN_VIEW = "plannerOpenView";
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

/** A name a macro can hold and give back as written: no braces, and commas the host's split and join keep. */
const macroSafe = (name: string) => name.trim() !== "" && !/[{}]/.test(name) && name.split(",").map((a) => a.trim()).join(", ") === name;

const QUICK_HINT = `write a quick view: ${esc(QUICK_MACRO_TEXT)}.`;

/** `{{renderer :planner}}` without a name: the saved views as buttons that write one into the macro (`PICK_VIEW`). */
export function pickViewBlock(uuid: string, views: readonly ListedView[]): string {
  const names = [...new Set(views.map((v) => v.name))].filter(macroSafe);
  if (!names.length) return messageBlock(`Save a view in Planner first, or ${QUICK_HINT}`);
  const buttons = names.map((n) => `<button type="button" class="pl-btn" data-planner-pick data-on-click="${PICK_VIEW}" data-block="${esc(uuid)}" data-view-name="${esc(n)}">${esc(n)}</button>`).join("");
  return root(" data-planner-message", `<p class="pl-block-message">Pick a saved view for this block, or ${QUICK_HINT}</p><div class="pl-block-picks">${buttons}</div>`);
}

const macroArgs = (args: readonly string[]) => {
  const a = args.map((x) => x.trim());
  while (a.length > 1 && a[a.length - 1] === "") a.pop();
  return a.join("\u0000");
};

/**
 * `content` with the first Planner macro whose arguments are `args` naming the saved view `name` instead; null when no
 * macro has them or the name cannot be written in one.
 */
export function rewriteMacro(content: string, args: readonly string[], name: string): string | null {
  if (!macroSafe(name.trim())) return null;
  const want = macroArgs(args);
  let done = false;
  const next = content.replace(/\{\{renderer\s+([^}]*)\}\}/g, (whole, inner: string) => {
    if (done || macroArgs(inner.split(",")) !== want) return whole;
    done = true;
    return `{{renderer ${MACRO}, ${name.trim()}}}`;
  });
  return done ? next : null;
}

/** Every block with a Planner macro in its text: uuid (as a string) and text. Run only on a rename. */
export const MACROS_QUERY = `[:find ?s ?t
          :where [?b :block/title ?t] [(clojure.string/includes? ?t "{{renderer :planner")] [?b :block/uuid ?u] [(str ?u) ?s]]`;

/**
 * `content` with every Planner macro that finds the saved view `id` among `views` (as a page block does: `findView`)
 * naming `name` instead; null when none does.
 */
export function renameMacros(content: string, views: readonly ListedView[], id: string, name: string): string | null {
  let done = false;
  const next = content.replace(/\{\{renderer\s+([^}]*)\}\}/g, (whole, inner: string) => {
    const asked = macroViewName(inner.split(",").map((a) => a.trim()));
    if (!asked || findView(views, asked)?.id !== id) return whole;
    done = true;
    return `{{renderer ${MACRO}, ${name}}}`;
  });
  return done ? next : null;
}

/**
 * Renames the saved view `id` in every page block that names it (`views` = the list before the rename): each changed
 * block written, then read back. `failed` = the uuids whose text did not change or whose write threw.
 */
export async function renameViewInPages(deps: { dq: Dq; macro: BlockDeps["macro"] }, views: readonly ListedView[], id: string, name: string) {
  const rows = (await deps.dq(MACROS_QUERY)) as [string, string][];
  let renamed = 0;
  const failed: string[] = [];
  for (const [uuid, text] of rows) {
    const next = renameMacros(text, views, id, name);
    if (next === null) continue;
    try {
      await deps.macro.write(uuid, next);
      if ((await deps.macro.read(uuid)) !== next) throw new Error("read back differs");
      renamed++;
    } catch {
      failed.push(uuid);
    }
  }
  return { renamed, failed };
}

/** A saved view that cannot be shown: its config does not parse, a tag or property is gone, or loading failed. */
export const failedViewBlock = (name: string, reason: string): string =>
  messageBlock(`<b>${quoted(name)}</b> cannot be shown: ${esc(reason)}`);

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
  /** `logseq.provideUI`: draws `template` into the host slot. */
  provideUI(ui: { key: string; slot: string; reset: true; template: string }): void;
  /** The host document when it is reachable (desktop app), else null: then gone slots cannot be told apart. */
  host: HostDocument | null;
  /** N87: the Planner frames (src/frames.ts): each block shows one. */
  frames: Pick<Frames, "html" | "forget">;
  /** A block's text (`getBlock`) and its update (`updateBlock`): `useView` writes a view's name into its macro. */
  macro: { read(uuid: string): Promise<string | null>; write(uuid: string, content: string): Promise<void> };
}

export interface Blocks {
  /** A renderer macro was drawn: when it is Planner's, its slot is kept and drawn (with any other slot waiting). */
  slotted(e: MacroSlotEvent): Promise<void>;
  /** The graph changed: every kept slot is drawn again where what it shows changed (its frame reloads itself). Never rejects. */
  refresh(): Promise<void>;
  /** Another graph was opened: forgets every slot (they belong to the old graph's pages) and the draws still owed. */
  reset(): void;
  /** Resolves when no draw is running or owed (tests). */
  idle(): Promise<void>;
  /** The kept slots, oldest first (tests). */
  slots(): string[];
  /**
   * The block `uuid` (on screen) shows the saved view `name`: its Planner macro is rewritten to name it, then read back.
   * Rejects when the block is not on screen, has no such macro, or the text did not change.
   */
  useView(uuid: string, name: string): Promise<void>;
}

/** N87: a view's block: a Planner frame (the frame draws the header, the toolbar and the view). */
const frameBlock = (kind: ViewKind, frame: string) => root(` data-view-kind="${kind}" data-planner-framed`, frame);

/**
 * The live in-page blocks. A registry of slots (slot id → macro arguments and block uuid, oldest first); a pass reads the
 * tags and the saved views once and draws every slot asked for: a Planner frame for a view (N87), else a message. A slot
 * is drawn again only when what it shows changed: a frame keeps its state and reloads its own data. One pass at a time;
 * slots asked for meanwhile are drawn together by the next. Before each pass, slots whose element is gone from the host
 * document are dropped; cross-origin they cannot be seen, so the registry keeps the newest `MAX_BLIND_SLOTS`.
 */
export function createBlocks(deps: BlockDeps): Blocks {
  const registry = new Map<string, { args: readonly string[]; uuid: string }>();
  /** What each slot shows now: the same template is not drawn again (a frame would reload). */
  const shown = new Map<string, string>();
  let owed: Set<string> | null = null;
  let running: Promise<void> | null = null;

  const show = (slot: string, template: string) => {
    if (shown.get(slot) === template) return;
    shown.set(slot, template);
    deps.provideUI({ key: `planner-block-${slot}`, slot, reset: true, template });
  };
  const drop = (slot: string) => {
    registry.delete(slot);
    shown.delete(slot);
    deps.frames.forget(slot);
  };

  const prune = () => {
    const host = deps.host;
    if (!host) return;
    for (const slot of [...registry.keys()]) if (!host.querySelector(`#${CSS.escape(slot)}`)) drop(slot);
  };

  /** A saved view's block: its frame, in context when the view is (N81); a view that does not validate is its message. */
  function savedBlock(slot: string, saved: SavedView, tags: TagInfo[], uuid: string): string {
    try {
      const config = withKnownTags(saved.config, tags);
      validateViewConfig(config, tags);
      const spec: FrameSpec = { config, name: saved.name, viewId: saved.id, quick: false, scope: config.context === "page" ? { block: uuid } : null, panel: false, keep: `block:${uuid}` };
      return frameBlock(config.kind, deps.frames.html(slot, spec, saved.name));
    } catch (e) {
      return failedViewBlock(saved.name, errorText(e));
    }
  }

  /**
   * N82: a quick view: the named tags (exact title, then any case), the macro's kind with the kind's defaults, always in
   * context. A missing or unknown tag is a message that says how to write the macro.
   */
  function quickBlock(slot: string, quick: QuickArgs, tags: TagInfo[], uuid: string): string {
    if (!quick.tags.length) {
      return messageBlock(`Name a tag after the kind, without #: ${esc(`{{renderer ${MACRO}, ${quick.kind}, Task}}`)}. Picking a tag from Logseq's # menu tags this block instead.`);
    }
    const named: TagInfo[] = [];
    for (const title of quick.tags) {
      const lower = title.toLowerCase();
      const t = tags.find((x) => x.title === title) ?? tags.find((x) => x.title.toLowerCase() === lower);
      if (!t) return messageBlock(`No tag named “${esc(title)}”. Write the tag's name after the kind, without #: ${esc(`{{renderer ${MACRO}, ${quick.kind}, Task}}`)}.`);
      if (!named.includes(t)) named.push(t);
    }
    try {
      const config: ViewConfig = { ...defaultViewConfig(named, quick.kind), context: "page" };
      const spec: FrameSpec = { config, name: "", viewId: null, quick: true, scope: { block: uuid }, panel: false, keep: `block:${uuid}` };
      return frameBlock(config.kind, deps.frames.html(slot, spec, tagsTitle(named)));
    } catch (e) {
      return failedViewBlock(tagsTitle(named), errorText(e));
    }
  }

  async function pass(asked: Set<string>) {
    prune();
    const targets = [...asked].filter((s) => registry.has(s));
    if (!targets.length) return;
    let tags: TagInfo[];
    let views: ListedView[];
    try {
      deps.views.invalidate(); // views saved or deleted since the last pass (another device, the workspace)
      [tags, views] = await Promise.all([loadTagInfos(deps.dq), deps.views.list()]);
    } catch (e) {
      const html = messageBlock(`Planner could not load: ${esc(errorText(e))}`);
      return targets.forEach((s) => show(s, html));
    }
    for (const slot of targets) {
      const entry = registry.get(slot)!;
      const name = macroViewName(entry.args)!;
      if (!name) {
        show(slot, pickViewBlock(entry.uuid, views));
        continue;
      }
      const found = findView(views, name);
      const quick = found ? null : quickArgs(entry.args);
      const html = quick ? quickBlock(slot, quick, tags, entry.uuid)
        : !found ? unknownViewBlock(name, views)
        : "invalid" in found ? failedViewBlock(found.name, found.invalid)
        : savedBlock(slot, found, tags, entry.uuid);
      if (registry.has(slot)) show(slot, html);
    }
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
      shown.delete(slot); // the host drew the slot afresh: draw into it again
      registry.set(slot, { args: payload.arguments, uuid: payload.uuid });
      if (!deps.host) while (registry.size > MAX_BLIND_SLOTS) drop(registry.keys().next().value!);
      return request([slot]);
    },
    refresh: () => request(registry.keys()),
    reset() {
      for (const slot of [...registry.keys()]) drop(slot);
      owed = null;
    },
    async idle() {
      while (running) await running;
    },
    slots: () => [...registry.keys()],
    async useView(uuid, name) {
      const entry = [...registry.values()].reverse().find((e) => e.uuid === uuid);
      if (!entry) throw new Error("That block is not on this page any more.");
      const content = await deps.macro.read(uuid);
      const next = content === null ? null : rewriteMacro(content, entry.args, name);
      if (next === null) throw new Error(`The block has no Planner macro to put “${name}” in.`);
      await deps.macro.write(uuid, next);
      if ((await deps.macro.read(uuid)) !== next) throw new Error(`The block was not written: it does not name “${name}”.`);
    },
  };
}
