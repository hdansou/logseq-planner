// @vitest-environment happy-dom
// N81: a saved view is in context (a Planner view block shows only what links the page it is on) or independent (the
// whole view, as before). One setting in the settings bar, saved with the view. Its own file: workspace.test.ts is near
// a worker's heap limit (N24).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "../core/schema";
import { createViewStore, type ViewStore } from "../storage";
import type { TagInfo } from "../types";
import { createWorkspace, type Workspace } from "./workspace";
import { fakeGraph, fakeStorage } from "./test-fakes";

let tags: TagInfo[];
let root: HTMLElement;
let ws: Workspace;
let views: ViewStore;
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
  views = createViewStore(fakeStorage());
  ws = createWorkspace(root, {
    dq: graph.dq, views, onClose: vi.fn(), openNode: vi.fn(), zone: () => -300, today: () => "2026-10-03", weekStart: async () => 0,
    kanban: graph.writes, dates: graph.dates,
  });
  await ws.open();
  await click(`[data-tag-id="${tags.find((t) => t.title === "Project")!.id}"]`);
  await click("[data-action=toggle-settings]");
});
afterEach(() => ws.stop());

describe("In a page: in context or independent (N81)", () => {
  it("the settings bar names the setting; a view starts independent", () => {
    expect(text("#pl-context-label")).toBe("In a page");
    expect(text("[data-control=context]")).toBe("Independent▾");
    expect("context" in ws.config()!).toBe(false);
  });

  it("In context is picked from the menu, which says what it does; Independent takes the key away", async () => {
    await click("[data-control=context]");
    const pop = $("[data-popover=context]")!;
    expect([...pop.querySelectorAll("[data-option]")].map((o) => [o.getAttribute("data-option"), o.textContent, o.getAttribute("aria-selected")]))
      .toEqual([["", "Independent", "true"], ["page", "In context", "false"]]);
    expect(pop.querySelector(".pl-hint")!.textContent).toBe("In context: a Planner view block in a page shows only what links that page, sits on it, or is it.");
    await click('[data-popover=context] [data-option="page"]');
    expect(ws.config()!.context).toBe("page");
    expect(text("[data-control=context]")).toBe("In context▾");
    expect(document.activeElement).toBe($("[data-control=context]"));
    await click("[data-control=context]");
    await click('[data-popover=context] [data-option=""]');
    expect("context" in ws.config()!).toBe(false);
  });

  it("is kept when the view kind changes, and saved with the view", async () => {
    await click("[data-control=context]");
    await click('[data-popover=context] [data-option="page"]');
    await click("[data-view-kind=kanban]");
    expect(ws.config()!.context).toBe("page");
    await click("[data-control=saved-views]");
    await click("[data-action=save-view]");
    const [saved] = await views.list();
    expect("config" in saved && saved.config.context).toBe("page");
  });
});
