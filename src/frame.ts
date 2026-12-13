// N87: a Planner frame on a page (`index.html?frame=<id>&t=<token>&ch=<channel>`). It has no SDK: it asks the main frame
// for what it shows (`spec`), for every graph read and write, to open a node and for the theme, over the bridge
// (src/frame-bridge.ts). It runs the workspace in its embedded mode, so the view is the one in Planner: drag, menus,
// Edit dates, the toolbar (changes last for the session). It reloads when the main frame says the graph changed, and
// reports its height so the main frame sizes it.
import type { Dq } from "./core/schema";
import { bridgeClient, type Port } from "./frame-bridge";
import type { ListedView, ViewStore } from "./storage";
import type { DateWriteDeps, KanbanWriteDeps, ThemeDeps } from "./types";
import { frameEmpty, frameHead, frameScope, type FrameSpec } from "./ui/frame-view";
import { esc, errorText } from "./ui/html";
import { watchTheme } from "./ui/theme";
import { createWorkspace, type Workspace } from "./ui/workspace";

/** Room under an open popover, for its shadow. */
const POPOVER_GAP_PX = 12;

export interface FrameEnv {
  port: Port;
  /** The frame's `location.search`. */
  search: string;
  root: HTMLElement;
  doc: Document;
}

/** The frame's URL names it: the frame id, the main frame's token and the channel; null when it is not a frame. */
export function frameParams(search: string): { id: string; token: string; channel: string } | null {
  const p = new URLSearchParams(search);
  const [id, token, channel] = [p.get("frame"), p.get("t"), p.get("ch")];
  return id && token && channel ? { id, token, channel } : null;
}

const readOnlyStore = (list: () => Promise<ListedView[]>): ViewStore => {
  const refuse = async () => {
    throw new Error("Save views in Planner: Open in Planner, then Saved views.");
  };
  return { list, invalidate: () => {}, cached: () => [], create: refuse, update: refuse, remove: refuse } as unknown as ViewStore;
};

export async function startFrame(env: FrameEnv): Promise<{ workspace: Workspace; stop(): void }> {
  const params = frameParams(env.search);
  if (!params) throw new Error("Planner frame: the address names no frame");
  const client = bridgeClient(env.port, params.token);
  const call = client.call.bind(client);
  let spec: FrameSpec;
  try {
    spec = await call<FrameSpec>("spec", params.id);
  } catch (e) {
    env.root.innerHTML = `<p class="pl-block-message" data-planner-message>${esc(errorText(e))}</p>`;
    client.stop();
    throw e;
  }

  const dq: Dq = (query, ...inputs) => call<unknown[]>("dq", query, ...inputs);
  const kanban: KanbanWriteDeps = {
    upsertBlockProperty: (uuid, key, valueId) => call("kanbanUpsert", uuid, key, valueId),
    removeBlockProperty: (uuid, key) => call("kanbanRemove", uuid, key),
    readChoice: (uuid, ident) => call("readChoice", uuid, ident),
  };
  const dates: DateWriteDeps = {
    upsertBlockProperty: (uuid, key, value) => call("dateUpsert", uuid, key, value),
    removeBlockProperty: (uuid, key) => call("dateRemove", uuid, key),
    createJournalPage: (date) => call("createJournalPage", date),
    readDate: (uuid, ident, type) => call("readDate", uuid, ident, type),
  };
  const theme: ThemeDeps = {
    later: (fn, ms) => void setTimeout(fn, ms),
    getUserConfigs: () => call("userConfigs"),
    resolveThemeCssPropsVals: (names) => call("themeVals", names),
    onThemeModeChanged: (cb) => client.on("themeMode", (p) => cb(p as { mode: string })),
    onThemeChanged: (cb) => client.on("theme", () => cb()),
  };

  const cut = frameScope(dq, spec.scope);
  let lastHeight = -1;
  /** The view's height, or more while an open popover reaches below it (a short frame would cut the popover off). */
  const report = () => {
    const box = env.root.getBoundingClientRect();
    const popovers = [...env.root.querySelectorAll<HTMLElement>("[data-popover]")].map((p) => p.getBoundingClientRect().bottom - box.top + POPOVER_GAP_PX);
    const px = Math.ceil(Math.max(box.height, ...popovers));
    if (px === lastHeight) return;
    lastHeight = px;
    void call("resized", params.id, px).catch(() => {});
  };
  const workspace = createWorkspace(env.root, {
    dq, kanban, dates,
    views: readOnlyStore(() => call<ListedView[]>("views")),
    onClose: () => {},
    openNode: (uuid, opts) => void call("openNode", uuid, opts).catch(() => {}),
    weekStart: () => call<number>("weekStart"),
    embed: {
      config: spec.config,
      head: (config, view) => frameHead(spec, config, view, cut.counts()),
      empty: (view) => frameEmpty(view, cut.counts()),
      scope: (data) => cut.scope(data),
      openInPlanner: (config) => void call("openInPlanner", { viewId: spec.viewId, config, block: spec.quick && spec.scope && "block" in spec.scope ? spec.scope.block : null }).catch(() => {}),
      drawn: report,
      changed: (config) => void call("config", params.id, config).catch(() => {}),
    },
  });

  const offTheme = watchTheme(theme, env.doc).catch(() => () => {});
  const offChanged = client.on("changed", () => void workspace.refresh());
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && workspace.escape()) e.preventDefault(); // an open popover first, as in Planner
  };
  env.doc.addEventListener("keydown", onKey);
  const Observer = env.doc.defaultView?.ResizeObserver;
  const observer = Observer ? new Observer(report) : null;
  observer?.observe(env.root);

  await workspace.open();
  return {
    workspace,
    stop() {
      offChanged();
      void offTheme.then((off) => off());
      env.doc.removeEventListener("keydown", onKey);
      observer?.disconnect();
      workspace.stop();
      client.stop();
    },
  };
}
