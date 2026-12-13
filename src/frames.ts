// N87: the main frame's side of the Planner frames on pages. Each in-page block and page panel shows an `<iframe>` of the
// plugin's own page (`index.html?frame=<id>&t=<token>&ch=<channel>`, src/frame.ts), which runs the workspace in its
// embedded mode. The registry here keeps what each frame shows (`FrameSpec`, asked for by id), sizes the frames (one host
// style, from the heights they report) and lists the requests a frame may make (`frameHandlers`: graph reads and writes,
// opening a node, the theme), each one SDK call made here.
import { parseViewConfig, serializeViewConfig, type ViewConfig } from "./core/view-config";
import type { ListedView } from "./storage";
import type { DateWriteDeps, KanbanWriteDeps } from "./types";
import type { FrameSpec } from "./ui/frame-view";

/** The host style key of the frames' heights. */
export const FRAME_STYLE_KEY = "planner-frames";
/** The lowest a frame gets (its header and a line), and its height before it reports one. */
export const FRAME_MIN_PX = 120;
/** The most blocks and panels whose toolbar choices the graph keeps; the least recently changed go first. */
export const MAX_KEPT = 200;

/** Where the kept toolbar choices live: a hidden property on the plugin's state page (`createStateStore`, src/sdk.ts). */
export interface KeptStore {
  read(): Promise<string | null>;
  /** Stores the text and reads it back; rejects when it differs. */
  write(text: string): Promise<void>;
}

export interface FramesDeps {
  /** The plugin page's URL without its query (`location` of the main frame). */
  base: string;
  /** This load's token: frames left from an earlier load get no answer. */
  token: string;
  /** The `BroadcastChannel` name. */
  channel: string;
  provideStyle(style: { key: string; style: string }): void;
  /** The tallest a frame grows (70% of the host window); past it, the frame scrolls. */
  capPx(): number;
  /** Keeps the toolbar choices across restarts; without it they last until Logseq restarts. */
  store?: KeptStore;
}

type Kept = Map<string, { from: string; config: ViewConfig }>;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Stored text → the kept choices; unreadable text or entries are left out. Never throws. */
function parseKept(text: string | null): Kept {
  const kept: Kept = new Map();
  let raw: unknown;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    return kept;
  }
  if (!isObject(raw) || raw.v !== 1 || !isObject(raw.kept)) return kept;
  for (const [key, e] of Object.entries(raw.kept)) {
    if (!isObject(e) || typeof e.from !== "string" || typeof e.config !== "string") continue;
    try {
      kept.set(key, { from: e.from, config: parseViewConfig(e.config) });
    } catch {
      // a config this version cannot read: the saved view
    }
  }
  return kept;
}

const keptText = (kept: Kept): string =>
  JSON.stringify({ v: 1, kept: Object.fromEntries([...kept].map(([k, e]) => [k, { from: e.from, config: serializeViewConfig(e.config) }])) });

/** A short stable hash (FNV-1a) of what a frame shows: its src changes when the spec does, so the host reloads it. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function createFrames(deps: FramesDeps) {
  const ids = new Map<string, string>(); // key (a slot, a panel) → frame id
  const specs = new Map<string, FrameSpec>(); // frame id → spec
  const heights = new Map<string, number>();
  // FrameSpec.keep → the config the frame's toolbar made, and the spec config it was made from (a changed saved view drops it).
  // `from` is a hash of the spec's config, so a changed saved view drops it, here and in the graph.
  let kept: Kept = new Map();
  let loading: Promise<void> | null = null;
  let generation = 0; // a graph change: writes queued for the old graph are dropped
  let storedText = keptText(kept);
  let waiting: string | null = null;
  let flushing: Promise<void> = Promise.resolve();
  const store = deps.store;
  const fromOf = (config: ViewConfig) => hash(JSON.stringify(config));

  const loaded = (): Promise<void> => {
    if (!store) return Promise.resolve();
    const gen = generation;
    return (loading ??= store.read().then(
      (text) => {
        if (gen !== generation) return;
        const stored = parseKept(text);
        for (const [k, e] of kept) stored.delete(k), stored.set(k, e); // a choice made meanwhile wins
        kept = stored;
        storedText = text ?? keptText(new Map());
      },
      () => {},
    ));
  };

  const save = () => {
    if (!store) return;
    const text = keptText(kept);
    if (text === storedText) return;
    storedText = text;
    waiting = text;
    const gen = generation;
    flushing = flushing.then(async () => {
      await loaded();
      if (gen !== generation || waiting === null) return;
      const next = waiting;
      waiting = null;
      try {
        await store.write(next);
      } catch {
        // best effort: this session still has them
      }
    });
  };

  let shownStyle = "";
  let next = 0;

  const restyle = () => {
    const style = [...heights].filter(([id]) => specs.has(id)).map(([id, px]) => `iframe[data-planner-frame="${id}"] { height: ${px}px; }`).join("\n");
    if (style === shownStyle) return;
    shownStyle = style;
    deps.provideStyle({ key: FRAME_STYLE_KEY, style });
  };

  return {
    /** The frame for `key` showing `spec`, as HTML for the host: the same key keeps its id, a changed spec its src. */
    html(key: string, spec: FrameSpec, title: string): string {
      const id = ids.get(key) ?? ids.set(key, `f${++next}`).get(key)!;
      specs.set(id, spec);
      const src = `${deps.base}?frame=${id}&t=${encodeURIComponent(deps.token)}&ch=${encodeURIComponent(deps.channel)}&v=${hash(JSON.stringify(spec))}`;
      return `<iframe class="planner-frame" data-planner-frame="${id}" src="${attr(src)}" title="${attr(`Planner view: ${title}`)}" scrolling="auto"></iframe>`;
    },
    /** What frame `id` shows: its spec, with the toolbar choices kept for its block or panel this session. */
    spec(id: string): FrameSpec | null {
      const s = specs.get(id);
      if (!s) return null;
      const k = kept.get(s.keep);
      return k && k.from === fromOf(s.config) ? { ...s, config: k.config } : s;
    },
    /** Resolves once the graph's kept choices are read (at once without a store); never rejects. Ask before `spec`. */
    loaded,
    /** Resolves when the writes asked so far are done (tests). */
    idle: () => flushing,
    /** Frame `id`'s toolbar changed its config: kept for its block or panel, in the graph when there is a store. */
    keepConfig(id: string, config: ViewConfig) {
      const s = specs.get(id);
      if (!s) return;
      kept.delete(s.keep); // the most recently changed last
      if (JSON.stringify(config) !== JSON.stringify(s.config)) kept.set(s.keep, { from: fromOf(s.config), config });
      while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
      save();
    },
    /** A frame reported its content's height. */
    resized(id: string, px: number) {
      if (!specs.has(id)) return;
      heights.set(id, Math.round(Math.max(FRAME_MIN_PX, Math.min(deps.capPx(), px))));
      restyle();
    },
    /** The slot or panel is gone. */
    forget(key: string) {
      const id = ids.get(key);
      if (!id) return;
      ids.delete(key);
      specs.delete(id);
      heights.delete(id);
      restyle();
    },
    reset() {
      generation++;
      kept = new Map();
      loading = null;
      waiting = null;
      storedText = keptText(kept);
      ids.clear();
      specs.clear();
      heights.clear();
      restyle();
    },
  };
}

export type Frames = ReturnType<typeof createFrames>;

/** What the handlers call: the main frame's SDK pieces. */
export interface FrameHandlerDeps {
  dq(query: string, ...inputs: unknown[]): Promise<unknown[]>;
  weekStart(): Promise<number>;
  views(): Promise<ListedView[]>;
  openNode(uuid: string, opts: { sidebar: boolean }): void;
  openInPlanner(what: { viewId: string | null; config: ViewConfig; block?: string | null }): void;
  kanban: KanbanWriteDeps;
  dates: DateWriteDeps;
  theme: { getUserConfigs(): Promise<unknown>; resolveThemeCssPropsVals(names: string[]): Promise<unknown> };
}

/** The requests a frame may make (src/frame-bridge.ts serves them). A write answers nothing: the frame reads it back. */
export function frameHandlers(frames: Frames, d: FrameHandlerDeps) {
  return {
    spec: async (id: string) => {
      await frames.loaded();
      const s = frames.spec(id);
      if (!s) throw new Error("This Planner frame is no longer on the page. Reload the page.");
      return s;
    },
    resized: async (id: string, px: number) => frames.resized(id, Number(px)),
    config: async (id: string, config: ViewConfig) => frames.keepConfig(id, config),
    dq: (query: string, ...inputs: unknown[]) => d.dq(query, ...inputs),
    weekStart: () => d.weekStart(),
    views: () => d.views(),
    openNode: async (uuid: string, opts: { sidebar: boolean }) => d.openNode(uuid, { sidebar: !!opts?.sidebar }),
    openInPlanner: async (what: { viewId: string | null; config: ViewConfig; block?: string | null }) => d.openInPlanner(what),
    kanbanUpsert: async (uuid: string, key: string, valueId: number) => void (await d.kanban.upsertBlockProperty(uuid, key, valueId)),
    kanbanRemove: async (uuid: string, key: string) => void (await d.kanban.removeBlockProperty(uuid, key)),
    readChoice: (uuid: string, ident: string) => d.kanban.readChoice(uuid, ident),
    dateUpsert: async (uuid: string, key: string, value: number) => void (await d.dates.upsertBlockProperty(uuid, key, value)),
    dateRemove: async (uuid: string, key: string) => void (await d.dates.removeBlockProperty(uuid, key)),
    createJournalPage: (date: string) => d.dates.createJournalPage(date),
    readDate: (uuid: string, ident: string, type: "date" | "datetime") => d.dates.readDate(uuid, ident, type),
    userConfigs: () => d.theme.getUserConfigs(),
    themeVals: (names: string[]) => d.theme.resolveThemeCssPropsVals(names),
  };
}
