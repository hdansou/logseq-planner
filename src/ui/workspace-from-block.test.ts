// @vitest-environment happy-dom
// A quick view's Open in Planner, then Save current view: the page's block becomes that saved view (its macro names it),
// so the block shows the view's name. Its own file: workspace.test.ts is near a worker's heap limit (N24).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "../core/schema";
import { defaultViewConfig } from "../core/view-config";
import { createViewStore, type ViewStore } from "../storage";
import type { TagInfo } from "../types";
import { createWorkspace, type Workspace } from "./workspace";
import { fakeGraph, fakeStorage } from "./test-fakes";

let tags: TagInfo[];
let root: HTMLElement;
let ws: Workspace;
let views: ViewStore;
let savedFromBlock: ReturnType<typeof vi.fn<(block: string, name: string) => Promise<void>>>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);

async function click(sel: string) {
  const el = $(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await ws.idle();
}
const quick = () => ({ ...defaultViewConfig(tags.find((t) => t.title === "Project")!, "kanban"), context: "page" as const });

beforeEach(async () => {
  tags = await loadTagInfos(fakeGraph().dq);
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
  const graph = fakeGraph();
  views = createViewStore(fakeStorage());
  savedFromBlock = vi.fn(async (_block: string, _name: string) => {});
  ws = createWorkspace(root, {
    dq: graph.dq, views, onClose: vi.fn(), openNode: vi.fn(), zone: () => -300, today: () => "2026-10-03", weekStart: async () => 0,
    kanban: graph.writes, dates: graph.dates, savedFromBlock,
  });
  await ws.open();
});
afterEach(() => ws.stop());

describe("Save from a quick view's Open in Planner", () => {
  it("the Saved views menu says the block will show the view; saving names it in that block", async () => {
    await ws.openConfig(quick(), "blk-1");
    await click("[data-control=saved-views]");
    expect($("[data-popover=views] [data-from-block]")!.textContent).toBe("Saving also puts this view in the page's block, by its name.");
    $<HTMLInputElement>("[data-field=view-name]")!.value = "Atlas board";
    await click("[data-action=save-view]");
    expect(savedFromBlock).toHaveBeenCalledWith("blk-1", "Atlas board");
    // once: a second save is a view of its own
    await click("[data-control=saved-views]");
    expect($("[data-popover=views] [data-from-block]")).toBeNull();
    $<HTMLInputElement>("[data-field=view-name]")!.value = "Second";
    await click("[data-action=save-view]");
    expect(savedFromBlock).toHaveBeenCalledTimes(1);
  });

  it("opening a saved view or another config forgets the block", async () => {
    await ws.openConfig(quick(), "blk-1");
    await ws.openConfig(quick());
    await click("[data-control=saved-views]");
    expect($("[data-popover=views] [data-from-block]")).toBeNull();
    $<HTMLInputElement>("[data-field=view-name]")!.value = "Other";
    await click("[data-action=save-view]");
    expect(savedFromBlock).not.toHaveBeenCalled();
  });

  it("a failed block write shows in the error bar; the view stays saved", async () => {
    savedFromBlock.mockRejectedValueOnce(new Error("Block not found"));
    await ws.openConfig(quick(), "blk-1");
    await click("[data-control=saved-views]");
    $<HTMLInputElement>("[data-field=view-name]")!.value = "Atlas board";
    await click("[data-action=save-view]");
    expect((await views.list()).map((v) => v.name)).toEqual(["Atlas board"]);
    expect($("[data-region=error]")!.textContent).toContain("Block not found");
  });
});
