// @vitest-environment happy-dom
// N91: rename a saved view from the Saved views menu; the page blocks that name it are renamed too. Its own file:
// workspace.test.ts is near a worker's heap limit (N24).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "../core/schema";
import { defaultViewConfig, serializeViewConfig } from "../core/view-config";
import { createViewStore, type ListedView, type ViewStore } from "../storage";
import type { TagInfo } from "../types";
import { createWorkspace, type Workspace } from "./workspace";
import { fakeGraph, fakeStorage } from "./test-fakes";

let tags: TagInfo[];
let root: HTMLElement;
let ws: Workspace;
let views: ViewStore;
let renameInPages: ReturnType<typeof vi.fn<(before: readonly ListedView[], id: string, name: string) => Promise<{ renamed: number; failed: string[] }>>>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const text = (sel: string) => $(sel)?.textContent?.replace(/\s+/g, " ").trim() ?? null;

async function click(sel: string) {
  const el = $(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await ws.idle();
}

beforeEach(async () => {
  tags = await loadTagInfos(fakeGraph().dq);
  document.body.innerHTML = "";
  root = document.createElement("div");
  document.body.append(root);
  const graph = fakeGraph();
  const config = serializeViewConfig(defaultViewConfig(tags.find((t) => t.title === "Project")!, "kanban"));
  views = createViewStore(fakeStorage({ blocks: [{ uuid: "v-1", name: "Board", config }, { uuid: "v-2", name: "Roadmap", config }] }));
  renameInPages = vi.fn(async () => ({ renamed: 2, failed: [] as string[] }));
  ws = createWorkspace(root, {
    dq: graph.dq, views, onClose: vi.fn(), openNode: vi.fn(), zone: () => -300, today: () => "2026-10-03", weekStart: async () => 0,
    kanban: graph.writes, dates: graph.dates, renameInPages,
  });
  await ws.open();
  await click("[data-control=saved-views]");
});
afterEach(() => ws.stop());

describe("Rename a saved view (N91)", () => {
  it("each row has a rename button; it turns the row into the name field, focused, with Cancel and Rename", async () => {
    expect($('[data-view-rename="v-1"]')!.getAttribute("aria-label")).toBe("Rename saved view Board");
    await click('[data-view-rename="v-1"]');
    const field = $<HTMLInputElement>("[data-field=view-rename]")!;
    expect(field.value).toBe("Board");
    expect(document.activeElement).toBe(field);
    expect(text("[data-view-renaming] .pl-hint")).toBe("Page blocks that show it get the new name too.");
    await click("[data-view-rename-cancel]");
    expect($("[data-field=view-rename]")).toBeNull();
    expect(document.activeElement).toBe($('[data-view-rename="v-1"]'));
  });

  it("Rename stores the new name, then renames it in the page blocks (given the list before), focus on its row", async () => {
    await click('[data-view-rename="v-1"]');
    $<HTMLInputElement>("[data-field=view-rename]")!.value = "Team board";
    await click("[data-view-rename-confirm]");
    expect((await views.list()).map((v) => v.name)).toEqual(["Team board", "Roadmap"]);
    expect(renameInPages).toHaveBeenCalledWith([expect.objectContaining({ id: "v-1", name: "Board" }), expect.objectContaining({ name: "Roadmap" })], "v-1", "Team board");
    expect(text('[data-view-open="v-1"]')).toBe("Team board");
    expect(document.activeElement).toBe($('[data-view-open="v-1"]'));
    expect(text("[data-region=error]")).toBeFalsy();
  });

  it("Enter in the field renames", async () => {
    await click('[data-view-rename="v-2"]');
    const field = $<HTMLInputElement>("[data-field=view-rename]")!;
    field.value = "Plan";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await ws.idle();
    expect((await views.list()).map((v) => v.name)).toEqual(["Board", "Plan"]);
  });

  it("a name another view has: the error, nothing renamed anywhere, the field stays", async () => {
    await click('[data-view-rename="v-1"]');
    $<HTMLInputElement>("[data-field=view-rename]")!.value = "roadmap";
    await click("[data-view-rename-confirm]");
    expect(text("[data-region=error]")).toContain("A saved view named “Roadmap” already exists.");
    expect(renameInPages).not.toHaveBeenCalled();
    expect($("[data-field=view-rename]")).not.toBeNull();
  });

  it("page blocks that could not be renamed: the view is renamed, the error says how many still name the old one", async () => {
    renameInPages.mockResolvedValueOnce({ renamed: 1, failed: ["b-9"] });
    await click('[data-view-rename="v-1"]');
    $<HTMLInputElement>("[data-field=view-rename]")!.value = "Team board";
    await click("[data-view-rename-confirm]");
    expect((await views.list()).map((v) => v.name)[0]).toBe("Team board");
    expect(text("[data-region=error]")).toContain("1 page block still names “Board”: change it to {{renderer :planner, Team board}}.");
  });
});
