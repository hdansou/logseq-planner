// @vitest-environment happy-dom
// N87: what a Planner frame on a page draws around the workspace: its header (by kind of frame) and its cut to the page.
import { beforeEach, describe, expect, it } from "vitest";
import { loadTagInfos, type Dq } from "../core/schema";
import { defaultViewConfig, validateViewConfig as validateViewConfigTags } from "../core/view-config";
import type { TagInfo } from "../types";
import { PAGE_OF_QUERY, SCOPE_QUERY } from "./block";
import { frameEmpty, frameHead, frameScope, type FrameSpec } from "./frame-view";
import { fixtureDq } from "./test-fakes";

const BLOCK = "6a000000-0000-4000-8000-0000000000aa";
const PAGE = "6a000000-0000-4000-8000-0000000000dd";
/** fixtureDq plus the scope queries: the block sits on page 900 "Project Atlas", which `refs` refer to. */
const scopedDq = (refs: number[]): Dq => async (q, ...inputs) => {
  if (q === PAGE_OF_QUERY) return inputs[0] === `#uuid "${BLOCK}"` ? [[900, "Project Atlas", PAGE]] : [];
  if (q === SCOPE_QUERY) return inputs[0] === 900 ? [[900], ...refs.map((id) => [id])] : [];
  return fixtureDq()(q, ...inputs);
};

let tags: TagInfo[];
const tag = (title: string) => tags.find((t) => t.title === title)!;
beforeEach(async () => {
  tags = await loadTagInfos(fixtureDq());
});
const html = (s: string) => {
  const d = document.createElement("div");
  d.innerHTML = s;
  return d;
};

describe("frameScope", () => {
  it("no scope: the data as read, no counts", async () => {
    const f = frameScope(scopedDq([]), null);
    const data = { nodes: [{ id: 1 }], tasks: [], titles: new Map() } as never;
    expect(await f.scope(data)).toBe(data);
    expect(f.counts()).toBeNull();
  });

  it("a block in context: cut to the block's page, read again on every load; counts name the page", async () => {
    let refs = [195];
    const dq: Dq = (q, ...i) => scopedDq(refs)(q, ...i);
    const f = frameScope(dq, { block: BLOCK });
    const data = { nodes: [{ id: 195, links: [], title: "N195" }, { id: 200, links: [], title: "N200" }, { id: 300, links: [], title: "N300" }], tasks: [], titles: new Map() } as never;
    expect((await f.scope(data)).nodes.map((n) => n.id)).toEqual([195]);
    expect(f.counts()).toEqual({ title: "Project Atlas", shown: 1, total: 3 });
    refs = [195, 200]; // a node linked the page meanwhile
    expect((await f.scope(data)).nodes.map((n) => n.id)).toEqual([195, 200]);
    expect(f.counts()).toEqual({ title: "Project Atlas", shown: 2, total: 3 });
  });

  it("a block whose page is gone says so", async () => {
    await expect(frameScope(scopedDq([]), { block: "6a000000-0000-4000-8000-0000000000bb" }).scope({ nodes: [], tasks: [], titles: new Map() })).rejects.toThrow("the page this block is on was not found");
  });

  it("a panel: cut to its page by id", async () => {
    const f = frameScope(scopedDq([200]), { page: 900, uuid: PAGE, title: "Project Atlas" });
    const data = { nodes: [{ id: 195, links: [], title: "N195" }, { id: 200, links: [], title: "N200" }], tasks: [], titles: new Map() } as never;
    expect((await f.scope(data)).nodes.map((n) => n.id)).toEqual([200]);
    expect(f.counts()).toEqual({ title: "Project Atlas", shown: 1, total: 2 });
  });
});

const spec = (over: Partial<FrameSpec>): FrameSpec => ({ config: defaultViewConfig(tag("Project"), "kanban"), name: "Board <all>", viewId: "v-1", quick: false, scope: null, panel: false, keep: "block:b", ...over });

describe("frameHead", () => {
  it("a saved view: name (full on hover), tags, Open in Planner; a chip when cut", () => {
    const s = spec({});
    const view = validateViewConfigTags(s.config, tags);
    const h = html(frameHead(s, s.config, view, null));
    expect(h.querySelector(".pl-block-name")!.textContent).toBe("Board <all>");
    expect(h.querySelector(".pl-block-name")!.getAttribute("title")).toBe("Board <all>");
    expect(h.querySelector(".pl-block-tags")!.textContent).toBe("#Project");
    expect(h.querySelector("[data-action=open-in-planner]")!.textContent).toBe("Open in Planner");
    expect(h.querySelector("[data-planner-scope]")).toBeNull();
    const cut = html(frameHead(s, s.config, view, { title: "Atlas", shown: 2, total: 5 }));
    expect(cut.querySelector("[data-planner-scope]")!.textContent).toBe("Only Atlas · 2 of 5 nodes");
  });

  it("a quick view: named by its tags, a tab per kind (the shown one pressed)", () => {
    const s = spec({ name: "", viewId: null, quick: true });
    const view = validateViewConfigTags(s.config, tags);
    const h = html(frameHead(s, { ...s.config, kind: "agenda" } as never, view, null));
    expect(h.querySelector(".pl-block-name")!.textContent).toBe("#Project");
    expect([...h.querySelectorAll("[data-view-kind]")].map((b) => [b.getAttribute("data-view-kind"), b.getAttribute("aria-pressed")]))
      .toEqual([["timeline", "false"], ["calendar", "false"], ["agenda", "true"], ["kanban", "false"], ["matrix", "false"]]);
  });

  it("a panel: the page's header names it, so only the chip", () => {
    const s = spec({ panel: true });
    const view = validateViewConfigTags(s.config, tags);
    const h = html(frameHead(s, s.config, view, { title: "Atlas", shown: 1, total: 4 }));
    expect(h.querySelector(".pl-block-name, [data-action=open-in-planner]")).toBeNull();
    expect(h.querySelector("[data-planner-scope]")!.textContent).toBe("Only Atlas · 1 of 4 nodes");
    expect(frameHead(s, s.config, view, null)).toBe("");
  });
});

describe("frameEmpty", () => {
  it("cut to nothing while the tag has nodes: says what would show; otherwise the view's own empty state", () => {
    const view = validateViewConfigTags(defaultViewConfig(tag("Project"), "kanban"), tags);
    expect(frameEmpty(view, { title: "Atlas", shown: 0, total: 4 })).toContain("No #Project nodes link “Atlas” yet.");
    expect(frameEmpty(view, { title: "Atlas", shown: 0, total: 0 })).toBeNull();
    expect(frameEmpty(view, { title: "Atlas", shown: 2, total: 4 })).toBeNull();
    expect(frameEmpty(view, null)).toBeNull();
  });
});
