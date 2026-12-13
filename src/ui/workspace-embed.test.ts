// @vitest-environment happy-dom
// N87: the workspace in a Planner frame on a page: a header, the view's toolbar and the view, nothing else; the data cut
// by the frame (in context), Open in Planner handed to the frame. Its own file: workspace.test.ts is near a worker's heap
// limit (N24).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "../core/schema";
import { defaultViewConfig, type ViewConfig } from "../core/view-config";
import { createViewStore } from "../storage";
import type { TagInfo } from "../types";
import type { ViewData } from "./view-area";
import { createWorkspace, type EmbedDeps, type Workspace } from "./workspace";
import { fakeGraph, fakeStorage } from "./test-fakes";

let tags: TagInfo[];
let root: HTMLElement;
let ws: Workspace;
let embed: EmbedDeps & { openInPlanner: ReturnType<typeof vi.fn<(c: ViewConfig) => void>>; drawn: ReturnType<typeof vi.fn<() => void>> };
let keep: ((data: ViewData) => ViewData) | null;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const $$ = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];

async function click(sel: string) {
  const el = $(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await ws.idle();
}

let project: TagInfo;
let kanban: ViewConfig;
const graph = fakeGraph();

beforeEach(async () => {
  tags = await loadTagInfos(graph.dq);
  project = tags.find((t) => t.title === "Project")!;
  kanban = defaultViewConfig(project, "kanban");
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
  keep = null;
  embed = {
    config: kanban,
    head: (c, _view) => `<div class="pl-block-head" data-test-head>${c.kind}<button type="button" data-view-kind="agenda">Agenda</button>`
      + `<button type="button" data-action="open-in-planner">Open in Planner</button></div>`,
    scope: async (d) => (keep ? keep(d) : d),
    openInPlanner: vi.fn<(c: ViewConfig) => void>(),
    drawn: vi.fn<() => void>(),
  };
  ws = createWorkspace(root, {
    dq: graph.dq, views: createViewStore(fakeStorage()), onClose: vi.fn(), openNode: vi.fn(), zone: () => -300, today: () => "2026-10-03",
    weekStart: async () => 0, kanban: graph.writes, dates: graph.dates, embed,
  });
  await ws.open();
});
afterEach(() => ws.stop());

describe("the workspace in a Planner frame (N87)", () => {
  it("draws the frame's header, the view's toolbar and the view; no top bar, settings or panel", () => {
    expect($("[data-test-head]")?.textContent).toContain("kanban");
    expect($("[data-region=view-toolbar]")?.innerHTML).not.toBe("");
    expect($("[data-kanban]")).not.toBeNull();
    for (const sel of ["[data-region=topbar]", "[data-region=settings]", "[data-region=panel]", "[data-region=focus-strip]"]) expect($(sel)).toBeNull();
    expect($(".pl-ws")?.hasAttribute("data-embed")).toBe(true);
  });

  it("shows only what the frame keeps (in context), on the first load and on a live refresh", async () => {
    const all = $$("[data-kb-card]").length;
    expect(all).toBeGreaterThan(1);
    const first = $$("[data-kb-card]")[0].dataset.kbCard!;
    keep = (d) => ({ ...d, nodes: d.nodes.filter((n) => n.uuid === first) });
    await ws.refresh();
    expect($$("[data-kb-card]").map((c) => c.dataset.kbCard)).toEqual([first]);
    await ws.openConfig(kanban);
    expect($$("[data-kb-card]").map((c) => c.dataset.kbCard)).toEqual([first]);
  });

  it("the Show menu hides the unticked columns and their cards, as in Planner", async () => {
    const heads = () => $$("[data-kb-column]").map((h) => h.querySelector(".pl-kb-head-title")!.textContent);
    const all = heads();
    expect(all.length).toBeGreaterThan(3);
    await click("[data-control=kb-show]");
    const keys = $$("[data-popover=kb-show] input[data-kb-show-value]").map((b) => b.dataset.kbShowValue!);
    for (const k of keys.slice(3)) await click(`[data-popover=kb-show] input[data-kb-show-value="${k}"]`);
    expect(heads()).toEqual(all.slice(0, 3));
    expect($("[data-control=kb-show]")!.textContent).toContain(`3 of ${all.length}`);
    await ws.refresh(); // a graph edit on the page reloads the frame's data: the choice stays
    expect(heads()).toEqual(all.slice(0, 3));
  });

  it("its menus say a choice is kept in the block, not that it is saved with the view", async () => {
    await click("[data-control=kb-show]");
    const hint = $("[data-popover=kb-show] .pl-hint")!.textContent!;
    expect(hint).not.toContain("Saved with the view");
    expect(hint).toBe("Kept in this block, also after a restart. To save it to the view: Open in Planner, then Update.");
  });

  it("Open in Planner hands the config shown now to the frame", async () => {
    await click("[data-action=open-in-planner]");
    expect(embed.openInPlanner).toHaveBeenCalledWith(kanban);
  });

  it("a kind button in the header switches the view for this session", async () => {
    await click("[data-test-head] [data-view-kind=agenda]");
    expect(ws.config()!.kind).toBe("agenda");
    expect($("[data-agenda]")).not.toBeNull();
    expect($("[data-test-head]")?.textContent).toContain("agenda");
  });

  it("tells the frame after every draw (it sizes itself)", async () => {
    embed.drawn.mockClear();
    await click("[data-test-head] [data-view-kind=agenda]");
    expect(embed.drawn).toHaveBeenCalled();
  });

  it("the frame's own empty state replaces the view's when it has one", async () => {
    embed.empty = (view) => `<p data-test-empty>${view.tags[0].title}</p>`;
    keep = (d) => ({ ...d, nodes: [] });
    await ws.refresh();
    expect($("[data-test-empty]")?.textContent).toBe("Project");
    expect($("[data-kanban]")).toBeNull();
  });

  it("a card can still be dragged and moved (the Move menu is there)", () => {
    expect($$("[data-kb-card][draggable=true]").length).toBeGreaterThan(0);
    expect($$("[data-kb-move]").length).toBeGreaterThan(0);
  });
});
