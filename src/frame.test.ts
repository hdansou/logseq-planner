// @vitest-environment happy-dom
// N87: a Planner frame end to end against a main frame served over an in-memory channel: it asks for its spec, draws the
// view through the main frame's graph, writes through it, reloads on its events, follows its theme and reports its height.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "./core/schema";
import { defaultViewConfig } from "./core/view-config";
import { serveBridge, type Port } from "./frame-bridge";
import { startFrame } from "./frame";
import { fakeGraph, memoryChannel } from "./ui/test-fakes";
import type { FrameSpec } from "./ui/frame-view";

const channel = memoryChannel;
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

let stop: (() => void) | null = null;
afterEach(() => stop?.());

describe("a Planner frame (N87)", () => {
  let graph: ReturnType<typeof fakeGraph>;
  let spec: FrameSpec;
  let host: ReturnType<typeof serveBridge>;
  let calls: Record<"resized" | "openInPlanner" | "openNode" | "config", ReturnType<typeof vi.fn<(...a: unknown[]) => void>>>;
  let root: HTMLElement;
  let open: () => Port;

  beforeEach(async () => {
    graph = fakeGraph();
    const tags = await loadTagInfos(graph.dq);
    spec = { config: defaultViewConfig(tags.find((t) => t.title === "Project")!, "kanban"), name: "Board", viewId: "v-1", quick: false, scope: null, panel: false, keep: "block:b-1" };
    calls = { resized: vi.fn<(...a: unknown[]) => void>(), openInPlanner: vi.fn<(...a: unknown[]) => void>(), openNode: vi.fn<(...a: unknown[]) => void>(), config: vi.fn<(...a: unknown[]) => void>() };
    open = channel();
    host = serveBridge(open(), "tok", {
      spec: async (id: string) => (id === "f1" ? spec : Promise.reject(new Error("gone"))),
      dq: (q: string, ...i: unknown[]) => graph.dq(q, ...i),
      weekStart: async () => 0,
      views: async () => [],
      resized: async (id: string, px: number) => calls.resized(id, px),
      config: async (id: string, c: unknown) => calls.config(id, c),
      openInPlanner: async (w: unknown) => calls.openInPlanner(w),
      openNode: async (u: string, o: unknown) => calls.openNode(u, o),
      kanbanUpsert: (u: string, k: string, v: number) => graph.writes.upsertBlockProperty(u, k, v),
      kanbanRemove: (u: string, k: string) => graph.writes.removeBlockProperty(u, k),
      readChoice: (u: string, i: string) => graph.writes.readChoice(u, i),
      userConfigs: async () => ({ preferredThemeMode: "dark" }),
      themeVals: async () => ({}),
    });
    document.body.innerHTML = "";
    document.documentElement.className = "";
    root = document.createElement("div");
    document.body.append(root);
  });

  const start = async (search = "?frame=f1&t=tok&ch=ch") => {
    const f = await startFrame({ port: open(), search, root, doc: document });
    stop = f.stop;
    await f.workspace.idle();
    return f;
  };

  it("draws its view from the main frame's graph, in the embedded workspace, and follows the host's dark mode", async () => {
    await start();
    expect(root.querySelector(".pl-ws[data-embed]")).not.toBeNull();
    expect(root.querySelector(".pl-block-name")!.textContent).toBe("Board");
    expect(root.querySelectorAll("[data-kb-card]").length).toBeGreaterThan(0);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("reports its height after drawing", async () => {
    await start();
    await settle();
    expect(calls.resized).toHaveBeenCalled();
    expect(calls.resized.mock.calls[0][0]).toBe("f1");
  });

  it("grows to hold an open popover, which a short frame would cut off, and shrinks back when it closes", async () => {
    const f = await start();
    await settle();
    const box = (top: number, height: number) => () => ({ top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    root.getBoundingClientRect = box(0, 300);
    root.querySelector<HTMLElement>("[data-control=kb-show]")!.click();
    await f.workspace.idle();
    // Every popover drawn sits at 75 px, 290 px tall (bottom 365, below the 300 px of the view); a redraw replaces it.
    const own = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-popover") ? box(75, 290)() : own.call(this);
    });
    root.querySelector<HTMLElement>("[data-popover=kb-show] input")!.click(); // a change: drawn again, reported
    await f.workspace.idle();
    await settle();
    const last = () => calls.resized.mock.calls[calls.resized.mock.calls.length - 1][1];
    expect(last()).toBeGreaterThanOrEqual(365);
    f.workspace.escape();
    await f.workspace.idle();
    await settle();
    expect(last()).toBe(300);
    vi.restoreAllMocks();
  });

  it("tells the main frame each toolbar change, so the block keeps it when the page is visited again; not the config it started with", async () => {
    const f = await start();
    await settle();
    expect(calls.config).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>('[data-kb-sort="title"]')!.click();
    await f.workspace.idle();
    await settle();
    expect(calls.config).toHaveBeenLastCalledWith("f1", expect.objectContaining({ sort: "title" }));
  });

  it("Open in Planner and opening a card go to the main frame", async () => {
    const f = await start();
    root.querySelector<HTMLElement>("[data-action=open-in-planner]")!.click();
    root.querySelector<HTMLElement>("[data-kb-open]")!.click();
    await f.workspace.idle();
    await settle();
    expect(calls.openInPlanner).toHaveBeenCalledWith({ viewId: "v-1", config: spec.config, block: null });
    expect(calls.openNode).toHaveBeenCalledWith(expect.any(String), { sidebar: false });
  });

  it("a quick view's Open in Planner names its block, so a Save there can put the saved view in it", async () => {
    spec = { ...spec, name: "", viewId: null, quick: true, scope: { block: "blk-q" } };
    const f = await start();
    root.querySelector<HTMLElement>("[data-action=open-in-planner]")!.click();
    await f.workspace.idle();
    await settle();
    expect(calls.openInPlanner).toHaveBeenCalledWith(expect.objectContaining({ viewId: null, block: "blk-q" }));
  });

  it("a Move menu writes through the main frame and reads it back", async () => {
    const f = await start();
    const card = root.querySelector<HTMLElement>("[data-kb-card]")!.dataset.kbCard!;
    root.querySelector<HTMLElement>(`[data-kb-move="${card}"]`)!.click();
    await f.workspace.idle();
    const to = root.querySelector<HTMLElement>("[data-kb-to-col][aria-selected=false]")!;
    to.click();
    await f.workspace.idle();
    await settle();
    expect(graph.calls.some((c) => c[0] === "upsertBlockProperty" || c[0] === "removeBlockProperty")).toBe(true);
    expect(graph.calls.some((c) => c[0] === "readChoice")).toBe(true);
  });

  it("reloads when the main frame says the graph changed", async () => {
    const f = await start();
    const refresh = vi.spyOn(f.workspace, "refresh");
    host.broadcast("changed");
    await settle();
    expect(refresh).toHaveBeenCalled();
  });

  it("a frame the main frame no longer knows says so", async () => {
    await expect(start("?frame=f9&t=tok&ch=ch")).rejects.toThrow("gone");
    expect(root.textContent).toContain("gone");
  });
});
