import { assertPluginId, clampDockWidth, NO_DRAG_STYLE_KEY, noDragStyle, defaultDockWidth, DOCK_STYLE_KEY, dockFrame, dockHostStyle, HEADBAR, WORKSPACE_FRAME, workspaceFrame } from "./sdk";
import { createViewStore } from "./storage";
import type { ViewConfig } from "./core/view-config";
import { createUiStore } from "./ui-state";
import { createBlocks, MACRO_TEXT, OPEN_VIEW, PICK_VIEW, QUICK_MACRO_TEXT, renameViewInPages } from "./ui/block";
import { serveBridge } from "./frame-bridge";
import { createFrames, frameHandlers } from "./frames";
import { blockStyle } from "./ui/block-style";
import { createPagePanels, PANEL_FOLD, PANEL_KEY, panelStyle } from "./ui/page-panel";
import { createChanges, shareFeed } from "./ui/changes";
import { installNeighbours, type Neighbours } from "./ui/dock-neighbours";
import { installDockResize } from "./ui/dock-resize";
import { borrowHostIconFont } from "./ui/host-icons";
import { installHostKeys } from "./ui/host-keys";
import type { AppDeps, ModelEvent, Surface } from "./types";
import { watchTheme } from "./ui/theme";
import { createWorkspace, type Timing } from "./ui/workspace";

const OPEN = "planner-open";
const OPEN_HANDLER = "openPlanner";
/** Planner's glyph: three staggered bars (a small Gantt), the same shape as icon.svg; the calendar icons are taken by other plugins. */
const TOOLBAR_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h8M9 12h11M6 18h7"/></svg>';
/**
 * Free in the host keymap (src/main/frontend/modules/shortcut/config.cljs on upstream master 2026-10-03 and on
 * d2ab7726ab; gotcha §33): the "g …" chords are navigation (g a/f/g/h/j/n/p/s/t, g shift+g) and nothing binds
 * "g shift+p"; mod+shift+p (command palette) is a different chord. Non-editing, so typing never triggers it.
 */
export const OPEN_KEYBINDING = { binding: "g shift+p", mode: "non-editing" } as const;
/** The host focuses the frame asynchronously after showing it (gotcha §32): pull focus in while it settles. */
const FOCUS_RETRIES_MS = [50, 300, 800];

/**
 * Click opens a node in the main area and hides Planner, unless `keepOpen()` (N43: Planner is docked beside the page,
 * so the page is already in view); Shift+click opens it in the right sidebar and keeps Planner open (REQUIREMENTS: Click).
 */
export const nodeOpener = (deps: AppDeps, keepOpen: () => boolean = () => false) => (uuid: string, opts: { sidebar: boolean }): void => {
  if (opts.sidebar) return deps.openInSidebar(uuid);
  deps.openPage(uuid);
  if (!keepOpen()) deps.hideMainUI();
};

/** The in-page block's slash command (N06b). */
export const SLASH_COMMAND = "Planner view";
/** N82: the slash command that inserts a quick view (`QUICK_MACRO_TEXT`). */
export const QUICK_SLASH_COMMAND = "Planner quick view";

/** A `data-*` value the clicked element must carry (camelCased dataset key); throws without it. */
function datasetValue(e: ModelEvent, key: string, what: string): string {
  const v = e.dataset?.[key];
  if (!v) throw new Error(`Planner: the clicked element carries no ${what} (data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)})`);
  return v;
}

/**
 * Renders the workspace into `root`, wires Escape (an open popover first, then Planner) and Close, and
 * defers the toolbar button and command palette entry that open it. `timing` is the dev-only recorder (src/dev-timings.ts).
 */
export function registerApp(deps: AppDeps, root: HTMLElement, timing?: Timing): void {
  const doc = root.ownerDocument;
  let changes: ReturnType<typeof createChanges> | null = null; // created with the deferred registrations
  let visible = false; // the frame is shown: set by open / close and by the host's visibility event
  const host = deps.hostDocument(); // null when cross-origin: no host keys, no sidebar surface
  /** Where Planner shows (N06a); the workspace restores the graph's last one through `setSurface` on its first load (N21). */
  let surface: Surface = "workspace";
  /**
   * The sidebar surface (N40): the frame on the window's right edge and its strip reserved in the host layout, so Logseq's
   * own right sidebar opens beside it and neither moves the other. `docked`: the strip is reserved now; `shownPx`: the
   * width applied now; `keptPx`: the width this session settled on (else the settings', else 40% of the window).
   */
  let docked = false;
  let shownPx = 0;
  let keptPx: number | null = null;
  const windowPx = () => host?.defaultView?.innerWidth ?? 0;
  /**
   * N49: docked, the host's header ends where the reserved strip starts, so on macOS (window buttons at the left) the strip
   * above Planner is empty: Planner starts at the window's top. Elsewhere the window controls sit at the right: stay under the header.
   */
  const isMac = () => /Mac/.test(host?.defaultView?.navigator.userAgent ?? "");
  const dockTop = () => (isMac() ? "0px" : HEADBAR);
  /**
   * N57: the workspace frame. On macOS it covers the host header too (its controls would act on the page behind Planner), and the
   * root says so (`data-window-controls`) so the top rows leave room for the window buttons; docked, they are far away.
   */
  const workspaceNow = () => {
    if (!isMac()) {
      root.removeAttribute("data-window-controls");
      return WORKSPACE_FRAME;
    }
    root.setAttribute("data-window-controls", "left");
    deps.provideStyle({ key: NO_DRAG_STYLE_KEY, style: noDragStyle(deps.pluginId()) }); // N59
    return workspaceFrame("0px");
  };
  /** N44: the room other plugins' docked frames take on the right edge; Planner docks to the left of it. */
  let offsetPx = 0;
  let rankN = 0;
  let neighbours: Neighbours | null = null;
  /** The window's width less what the neighbours hold: the range Planner's own width lives in. */
  const viewport = () => windowPx() - offsetPx;
  /** The width Planner wants: this session's, else the settings', else what it started at; a neighbour only squeezes it for a while. */
  let wantedPx: number | null = null;
  const dockWidth = () => clampDockWidth(keptPx ?? deps.dockWidth.read() ?? wantedPx ?? defaultDockWidth(viewport()), viewport());
  const applyDock = (px: number, animate: boolean) => {
    shownPx = px;
    deps.setFrame(dockFrame(px, dockTop(), offsetPx));
    deps.provideStyle({ key: DOCK_STYLE_KEY, style: dockHostStyle(deps.pluginId(), px, animate, offsetPx, rankN) });
  };
  const measure = () => {
    offsetPx = neighbours?.offset() ?? 0;
    rankN = neighbours?.rank() ?? 0;
  };
  const onHostResize = () => {
    measure();
    applyDock(dockWidth(), false); // a smaller window pulls a too wide Planner in
  };
  const onNeighbours = () => {
    if (!docked) return;
    const [was, wasRank] = [offsetPx, rankN];
    measure();
    if (offsetPx !== was || rankN !== wasRank) {
      applyDock(dockWidth(), true); // the wanted width comes back when the neighbour leaves
    }
  };
  const dock = () => {
    if (!docked) {
      host!.defaultView?.addEventListener("resize", onHostResize);
      neighbours = installNeighbours(host!, deps.pluginId(), windowPx, onNeighbours);
      neighbours.stamp();
    }
    measure();
    docked = true;
    root.removeAttribute("data-window-controls");
    if (isMac()) deps.provideStyle({ key: NO_DRAG_STYLE_KEY, style: "" }); // docked, no header is under Planner
    wantedPx ??= dockWidth();
    applyDock(dockWidth(), true);
  };
  /** Gives the reserved strip back (the host layout returns to normal); the mode is kept by the caller. */
  const stopDock = () => {
    if (!docked) return;
    docked = false;
    host!.defaultView?.removeEventListener("resize", onHostResize);
    neighbours?.unstamp();
    neighbours?.stop();
    neighbours = null;
    offsetPx = 0;
    rankN = 0;
    wantedPx = null;
    deps.provideStyle({ key: DOCK_STYLE_KEY, style: "" });
  };
  const stopResize = installDockResize(root, {
    width: () => shownPx,
    viewport,
    host: host?.defaultView ?? undefined,
    frameLeft: () => host?.querySelector(`.lsp-iframe-sandbox-container[data-pid="${assertPluginId(deps.pluginId())}"]`)?.getBoundingClientRect().left ?? null,
    apply: (px, animate) => docked && applyDock(px, animate),
    commit: (px) => {
      if (!docked) return;
      keptPx = px;
      deps.dockWidth.write(px);
      applyDock(px, true);
    },
  });
  /** Hides Planner; in the sidebar mode the host's sidebar stays as it is (its own content shows again). The mode is kept. */
  const close = () => {
    visible = false;
    stopDock();
    deps.hideMainUI();
    changes?.setVisible(false);
  };
  const setSurface = (next: Surface) => {
    if (next === surface) return;
    surface = next;
    if (next === "sidebar") return dock();
    stopDock();
    deps.setFrame(workspaceNow()); // the host's sidebar is left as it is
  };
  const views = createViewStore(deps.storage); // one store for the workspace and the in-page blocks
  const openNode = nodeOpener({ ...deps, hideMainUI: close }, () => surface === "sidebar");
  const workspace = createWorkspace(root, { dq: deps.dq, views, onClose: close, openNode, weekStart: deps.weekStart, kanban: deps.kanban, dates: deps.dates, timing, setSurface: host ? setSurface : undefined, prefs: createUiStore(deps.prefs, deps.graphState),
    savedFromBlock: (block, name) => blocks.useView(block, name),
    renameInPages: (before, id, name) => renameViewInPages({ dq: deps.dq, macro: deps.blockText }, before, id, name) });
  // N87: every view on a page is a Planner frame (src/frame.ts) talking to this frame over a BroadcastChannel.
  const channel = deps.frameChannel();
  const frames = createFrames({ ...channel, store: deps.keptState, provideStyle: deps.provideStyle, capPx: () => Math.round((host?.defaultView?.innerHeight || 900) * 0.7) });
  // N06b: views in pages, drawn into host slots; a slot is drawn again when what it shows changed.
  const blocks = createBlocks({ dq: deps.dq, views, provideUI: deps.provideUI, host, frames, macro: deps.blockText });
  // N83: the panel on pages of a tag; drawn into the page itself, redrawn on route and graph changes.
  const panels = createPagePanels({ dq: deps.dq, views, provideUI: deps.providePageUI, folds: deps.panelFolds, frames });
  // The first show loads the workspace; every later refresh is the quiet reload (src/ui/changes.ts decides when).
  let loaded = false;
  const refresh = () => (loaded ? workspace.refresh() : ((loaded = true), workspace.open()));

  const focusIn = () => {
    if (root.contains(doc.activeElement)) return;
    doc.defaultView?.focus();
    root.querySelector<HTMLElement>("[data-view-kind][aria-pressed=true], [data-action=close]")?.focus();
  };
  const open = () => {
    visible = true;
    if (surface === "sidebar") dock();
    else deps.setFrame(workspaceNow());
    deps.showMainUI();
    const shownBefore = loaded;
    changes?.setVisible(true);
    if (shownBefore) void workspace.showViews(); // the first show lists them as part of the load
    for (const ms of FOCUS_RETRIES_MS) deps.later(focusIn, ms);
  };

  /** "Open in Planner" on an in-page block (N06b): Planner in the workspace mode, on that saved view. */
  const openView = (id: string) => {
    if (surface === "sidebar") {
      surface = "workspace";
      stopDock();
    }
    open();
    void workspace.openView(id);
  };

  /** N87: Open in Planner in a frame on a page: the saved view it shows, else (a quick view) the config it shows now. */
  const openFromFrame = ({ viewId, config, block }: { viewId: string | null; config: ViewConfig; block?: string | null }) => {
    if (viewId) return openView(viewId);
    if (surface === "sidebar") {
      surface = "workspace";
      stopDock();
    }
    open();
    void workspace.openConfig(config, block ?? undefined);
  };

  /** The toolbar button: hides Planner while it is shown (the host header stays usable under it), else opens it. The palette command only opens. */
  const toggle = () => (visible ? close() : open());

  // Escape is always Planner's (a popover, then the panel drawer at narrow widths, else the workspace), so it never reaches the host. Registered before the
  // host-key forwarder so `defaultPrevented` is set when that one looks.
  doc.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (!workspace.escape()) close();
  });
  // N80: docked, the page beside Planner is live, so focus that falls to the host body stays there (leaving a block with
  // Shift+Up to select blocks does that); only the workspace, which covers the page, takes it back.
  const offHostKeys = installHostKeys(doc, host, { isVisible: () => visible && surface === "workspace", focusFrame: () => doc.defaultView?.focus() });

  // N55: the host's icon font for tabler-icons characters in titles and values (desktop app only: the host document is reachable).
  const hostWin = host?.defaultView as (Window & typeof globalThis) | null | undefined;
  if (hostWin && doc.defaultView) {
    void borrowHostIconFont(host as never, { fetch: (u) => hostWin.fetch(u), FontFace: doc.defaultView.FontFace as never, fonts: doc.fonts });
  }

  deps.defer(() => {
    const feed = shareFeed(deps.changes.subscribe); // one DB.onChanged for the workspace and the blocks
    changes = createChanges({ subscribe: feed, later: deps.changes.later, refresh });
    // The blocks are always "visible": a pass with no block on screen reads nothing.
    const bridge = serveBridge(channel.port, channel.token, frameHandlers(frames, {
      dq: deps.dq, weekStart: deps.weekStart, views: () => views.list(), kanban: deps.kanban, dates: deps.dates, theme: deps.theme,
      openNode: (uuid, opts) => openNode(uuid, opts), openInPlanner: openFromFrame,
    }));
    // Every frame reloads its own data on a graph change; the blocks and panels are drawn again only where that changed.
    const blockChanges = createChanges({ subscribe: feed, later: deps.changes.later, refresh: () => {
      bridge.broadcast("changed");
      return Promise.all([blocks.refresh(), panels.refresh()]);
    } });
    const offFrameTheme = [
      deps.theme.onThemeModeChanged((e) => bridge.broadcast("themeMode", { mode: e.mode })),
      deps.theme.onThemeChanged(() => bridge.broadcast("theme")),
    ];
    blockChanges.setVisible(true);
    const offVisible = deps.changes.onVisibleChanged((shown) => ((visible = shown), changes?.setVisible(shown)));
    // N04: nothing of the old graph survives a switch: the workspace state, the views cache, the in-page slots. Shown, Planner
    // loads the new graph at once; hidden, the next show does (`invalidate` marks the data stale, `loaded` makes it a first load).
    const offGraph = deps.changes.onGraphChanged(() => {
      loaded = false;
      views.invalidate();
      blocks.reset();
      panels.reset();
      frames.reset();
      void workspace.reset();
      changes?.invalidate();
    });
    const offTheme = watchTheme(deps.theme, doc);
    const offRoute = deps.onRouteChanged((path) => void panels.route(path));
    void deps.currentPagePath().then((path) => { if (path) void panels.route(path); }, () => {});
    deps.changes.onUnload(() => {
      bridge.stop();
      offFrameTheme.forEach((off) => off());
      frames.reset();
      changes?.stop();
      blockChanges.stop();
      offRoute();
      panels.reset();
      stopDock();
      stopResize();
      workspace.stop();
      offVisible();
      offGraph();
      offHostKeys();
      void offTheme.then((off) => off());
    });
    deps.provideModel({
      [OPEN_HANDLER]: toggle,
      [OPEN_VIEW]: (e) => openView(datasetValue(e, "viewId", "saved view id")),
      [PANEL_FOLD]: (e) => void panels.fold(datasetValue(e, "viewId", "saved view id")),
      [PICK_VIEW]: (e) => void blocks.useView(datasetValue(e, "block", "block uuid"), datasetValue(e, "viewName", "view name"))
        .catch((err: unknown) => deps.showMsg(`Planner: ${err instanceof Error ? err.message : String(err)}`)),
    });
    deps.provideStyle({ key: "planner-block", style: blockStyle() });
    deps.provideStyle({ key: PANEL_KEY, style: panelStyle() });
    deps.onMacroRendererSlotted((e) => void blocks.slotted(e));
    deps.registerSlashCommand(SLASH_COMMAND, () => void deps.insertAtCursor(MACRO_TEXT));
    deps.registerSlashCommand(QUICK_SLASH_COMMAND, () => void deps.insertAtCursor(QUICK_MACRO_TEXT));
    deps.registerUIItem("toolbar", {
      key: OPEN,
      template: `<a class="button" data-on-click="${OPEN_HANDLER}" title="Planner">${TOOLBAR_ICON}</a>`,
    });
    deps.registerCommandPalette({ key: OPEN, label: "Planner: open", keybinding: OPEN_KEYBINDING }, open);
  });
}
