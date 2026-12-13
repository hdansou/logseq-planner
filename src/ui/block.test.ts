// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos, TAG_PROPERTIES_QUERY, TAGS_QUERY, type Dq } from "../core/schema";
import { defaultViewConfig, serializeViewConfig, type ViewConfig, type ViewKind } from "../core/view-config";
import { createViewStore, type ListedView } from "../storage";
import type { TagInfo, ViewBlock } from "../types";
import { createFrames } from "../frames";
import {
  createBlocks, failedViewBlock, findView, loadPageScope, macroViewName, PAGE_OF_QUERY, SCOPE_QUERY, scopeData, MAX_BLIND_SLOTS, unknownViewBlock, type BlockDeps, PICK_VIEW, pickViewBlock, rewriteMacro, MACRO_TEXT, renameMacros, renameViewInPages, MACROS_QUERY,
} from "./block";
import { fakeStorage, fixtureDq } from "./test-fakes";

let tags: TagInfo[];
const tag = (title: string) => tags.find((t) => t.title === title)!;
const choiceIdent = (t: TagInfo, title: string) => t.choiceProps.find((p) => p.title === title)!.ident;

beforeEach(async () => {
  tags = await loadTagInfos(fixtureDq());
  document.body.innerHTML = "";
});

describe("macroViewName", () => {
  it("is Planner's macro only when the first argument is :planner", () => {
    expect(macroViewName([":h1", "hello"])).toBeNull();
    expect(macroViewName(["planner", "x"])).toBeNull();
    expect(macroViewName([])).toBeNull();
  });

  it("joins the rest with \", \" (names may contain commas) and trims", () => {
    expect(macroViewName([":planner", "Milestones with tasks"])).toBe("Milestones with tasks");
    expect(macroViewName([":planner", "Q1", "Q2 plan "])).toBe("Q1, Q2 plan");
    expect(macroViewName([":planner", "  Roadmap  "])).toBe("Roadmap");
    expect(macroViewName([":planner"])).toBe("");
    expect(macroViewName([":planner", ""])).toBe("");
  });
});

describe("findView", () => {
  const config = defaultViewConfig({ id: 1, uuid: "u", ident: ":user.class/A", title: "A", builtIn: false, parentIds: [], childIds: [], dateProps: [], choiceProps: [], nodeProps: [], fieldProps: [] });
  const views: ListedView[] = [
    { id: "1", name: "roadmap", config },
    { id: "2", name: "Roadmap", config },
    { id: "3", name: "Broken", invalid: "Unsupported view config version" },
  ];
  it("takes the exact name first, then ignores case", () => {
    expect(findView(views, "Roadmap")?.id).toBe("2");
    expect(findView(views, "roadmap")?.id).toBe("1");
    expect(findView(views, "ROADMAP")?.id).toBe("1");
    expect(findView(views, "broken")?.id).toBe("3");
    expect(findView(views, "Nope")).toBeNull();
  });
});

describe("message blocks", () => {
  it("unknown name: the message, then the names that exist", () => {
    const html = unknownViewBlock("Mileston<es>", [{ id: "1", name: "A & B", invalid: "x" }, { id: "2", name: "C", invalid: "y" }]);
    expect(html).toContain('class="planner-block"');
    expect(html).toContain("data-planner-message");
    expect(html).toContain("No saved Planner view named “Mileston&lt;es&gt;”. Saved views: “A &amp; B”, “C”.");
  });

  it("unknown name without any saved view: says to save one", () => {
    expect(unknownViewBlock("X", [])).toContain("No saved Planner view named “X”. Save a view in Planner first.");
    // the same name twice is listed once; a name with a comma may be a quick view with a misspelled kind
    expect(unknownViewBlock("kanbn, Task", [{ id: "1", name: "Dup", invalid: "x" }, { id: "2", name: "Dup", invalid: "y" }]))
      .toContain("No saved Planner view named “kanbn, Task”. Saved views: “Dup”. For a quick view, start with a kind: timeline, calendar, agenda, kanban or matrix.");
  });

  it("a view that cannot be shown: its name and the reason, escaped", () => {
    expect(failedViewBlock("A<b>", "Unknown <tag>")).toContain("<b>“A&lt;b&gt;”</b> cannot be shown: Unknown &lt;tag&gt;");
  });
});


const saved = (uuid: string, name: string, config: ViewConfig): ViewBlock => ({ uuid, name, config: serializeViewConfig(config) });

function setup(opts: { blocks?: ViewBlock[]; dq?: Dq; host?: boolean; content?: Record<string, string> } = {}) {
  const dq = vi.fn(opts.dq ?? fixtureDq());
  const provideUI = vi.fn((ui: { slot: string; template: string }) => {
    const el = document.getElementById(ui.slot);
    if (el) el.innerHTML = ui.template;
  });
  const frames = createFrames({ base: "about:blank", token: "tok", channel: "ch", provideStyle: vi.fn(), capPx: () => 600 });
  // The frame's markup as an <i> (happy-dom would try to load an <iframe>).
  const shownFrames = { ...frames, html: (...a: Parameters<typeof frames.html>) => frames.html(...a).replace(/^<iframe/, "<i").replace(/<\/iframe>$/, "</i>") };
  const content = new Map<string, string>(Object.entries(opts.content ?? {}));
  const macro = { read: vi.fn(async (uuid: string) => content.get(uuid) ?? null), write: vi.fn(async (uuid: string, text: string) => void content.set(uuid, text)) };
  const deps: BlockDeps = { dq, views: createViewStore(fakeStorage({ blocks: opts.blocks ?? [] })), provideUI, host: opts.host === false ? null : document, frames: shownFrames, macro };
  const blocks = createBlocks(deps);
  /** A slot element in the "host" page, then the macro event for it. */
  const slot = async (id: string, args: string[], uuid = `block-${id}`) => {
    const el = document.createElement("div");
    el.id = id;
    document.body.append(el);
    await blocks.slotted({ slot: id, payload: { arguments: args, uuid } });
    await blocks.idle();
    return el;
  };
  /** The spec of the frame a slot shows. */
  const specOf = (el: HTMLElement) => frames.spec(el.querySelector<HTMLElement>("[data-planner-frame]")!.dataset.plannerFrame!);
  return { blocks, deps, provideUI, slot, dq, frames, specOf, content, macro };
}

describe("rewriteMacro", () => {
  it("puts the view's name into the block's Planner macro that has these arguments, leaving the rest of the text", () => {
    expect(rewriteMacro("Plan: {{renderer :planner}} today", [":planner"], "Roadmap")).toBe("Plan: {{renderer :planner, Roadmap}} today");
    expect(rewriteMacro("{{renderer :planner, kanban, Task}}", [":planner", "kanban", "Task"], "Tasks board")).toBe("{{renderer :planner, Tasks board}}");
    expect(rewriteMacro("{{renderer :planner, A}} {{renderer :planner,  kanban ,Task}}", [":planner", "kanban", "Task"], "B")).toBe("{{renderer :planner, A}} {{renderer :planner, B}}");
    expect(rewriteMacro("{{renderer :planner, }}", [":planner", ""], "X")).toBe("{{renderer :planner, X}}");
  });

  it("null when no macro has these arguments, or the name cannot be written in a macro", () => {
    expect(rewriteMacro("{{renderer :planner, A}}", [":planner", "B"], "C")).toBeNull();
    expect(rewriteMacro("{{renderer :planner}}", [":planner"], "a }} b")).toBeNull();
    expect(rewriteMacro("{{renderer :planner}}", [":planner"], "  ")).toBeNull();
  });
});

describe("the macro without a name: pick a saved view", () => {
  it("the slash command's text renders (Logseq draws no macro that ends in a comma)", () => {
    expect(MACRO_TEXT).toBe("{{renderer :planner}}");
  });

  it("lists the saved views as buttons that name the block and the view; a name a macro cannot hold is left out", () => {
    const html = pickViewBlock("blk-1", [{ id: "1", name: "A & B", invalid: "x" }, { id: "2", name: "Bad }} name", invalid: "x" }, { id: "3", name: "A & B", invalid: "y" }]);
    document.body.innerHTML = html;
    expect(document.querySelector(".pl-block-message")!.textContent).toBe("Pick a saved view for this block, or write a quick view: {{renderer :planner, kanban, Task}}.");
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("button[data-planner-pick]")];
    expect(buttons.map((b) => [b.textContent, b.dataset.onClick, b.dataset.block, b.dataset.viewName])).toEqual([["A & B", PICK_VIEW, "blk-1", "A & B"]]);
  });

  it("without saved views: says to save one, or write a quick view", () => {
    document.body.innerHTML = pickViewBlock("blk-1", []);
    expect(document.body.textContent).toBe("Save a view in Planner first, or write a quick view: {{renderer :planner, kanban, Task}}.");
  });

  it("an empty macro's slot shows the picker", async () => {
    const { slot } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    const el = await slot("slot__a", [":planner"], "blk-1");
    expect(el.querySelector<HTMLElement>("[data-planner-pick]")!.dataset.viewName).toBe("Roadmap");
  });

  it("useView writes the name into that block's macro and reads it back", async () => {
    const { slot, blocks, content, macro } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))], content: { "blk-1": "Plan {{renderer :planner}}" } });
    await slot("slot__a", [":planner"], "blk-1");
    await blocks.useView("blk-1", "Roadmap");
    expect(content.get("blk-1")).toBe("Plan {{renderer :planner, Roadmap}}");
    expect(macro.read).toHaveBeenCalledTimes(2);
  });

  it("useView rejects when the block is not on screen, has no such macro, or the write did not take", async () => {
    const { slot, blocks, macro } = setup({ content: { "blk-1": "no macro here", "blk-2": "{{renderer :planner}}" } });
    await expect(blocks.useView("blk-9", "X")).rejects.toThrow(/not on this page/);
    await slot("slot__a", [":planner"], "blk-1");
    await expect(blocks.useView("blk-1", "X")).rejects.toThrow(/Planner macro/);
    await slot("slot__b", [":planner"], "blk-2");
    macro.write.mockImplementationOnce(async () => {});
    await expect(blocks.useView("blk-2", "X")).rejects.toThrow(/not written/);
  });
});

const kinds: ViewKind[] = ["timeline", "calendar", "agenda", "kanban", "matrix"];

describe("createBlocks: a saved view in a page is a Planner frame (N87)", () => {
  it.each(kinds)("the %s view: a block holding the frame, which knows the view, its name and id", async (kind) => {
    const config = defaultViewConfig(tag("Project"), kind);
    const { slot, specOf } = setup({ blocks: [saved("v-1", "Projects <all>", config)] });
    const el = await slot("slot__a", [":planner", "Projects <all>"]);
    const block = el.querySelector<HTMLElement>(".planner-block[data-planner-block][data-planner-framed]")!;
    expect(block.dataset.viewKind).toBe(kind);
    expect(block.querySelector("[data-planner-frame]")!.getAttribute("title")).toBe("Planner view: Projects <all>");
    const spec = specOf(el)!;
    expect([spec.name, spec.viewId, spec.quick, spec.panel, spec.scope]).toEqual(["Projects <all>", "v-1", false, false, null]);
    expect(spec.config.kind).toBe(kind);
    expect(spec.keep).toMatch(/^block:/);
  });

  it("a view in context: the frame is cut to the block's page (by the block's uuid)", async () => {
    const { slot, specOf } = setup({ blocks: [saved("v-1", "P", { ...defaultViewConfig(tag("Project")), context: "page" })] });
    const el = await slot("slot__a", [":planner", "P"], "6a000000-0000-4000-8000-0000000000aa");
    expect(specOf(el)!.scope).toEqual({ block: "6a000000-0000-4000-8000-0000000000aa" });
    expect(specOf(el)!.keep).toBe("block:6a000000-0000-4000-8000-0000000000aa"); // its toolbar choices are kept by the block
  });

  it("ignores other renderer macros", async () => {
    const { slot, provideUI, blocks } = setup();
    await slot("slot__a", [":h1", "hello"]);
    expect(provideUI).not.toHaveBeenCalled();
    expect(blocks.slots()).toEqual([]);
  });

  it("unknown name: the message with the saved names; case-insensitive match shows the view", async () => {
    const { slot } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    expect((await slot("slot__a", [":planner", "Road map"])).textContent).toBe("No saved Planner view named “Road map”. Saved views: “Roadmap”.");
    expect((await slot("slot__b", [":planner", "roadmap"])).querySelector("[data-planner-frame]")).not.toBeNull();
  });

  it("an unreadable saved view shows its parse error", async () => {
    const { slot } = setup({ blocks: [{ uuid: "v-1", name: "Old", config: "{not json" }] });
    const el = await slot("slot__a", [":planner", "Old"]);
    expect(el.textContent).toMatch(/^“Old” cannot be shown: .+/);
  });

  it("a load failure becomes the block's message, never a rejection", async () => {
    const dq: Dq = async (q) => {
      if (q === TAGS_QUERY) throw new Error("worker gone");
      return fixtureDq()(q);
    };
    const { slot } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))], dq });
    expect((await slot("slot__a", [":planner", "Roadmap"])).textContent).toBe("Planner could not load: worker gone");
  });
});

describe("in context (N81)", () => {
  const BLOCK = "6a000000-0000-4000-8000-0000000000aa";
  const PAGE = "6a000000-0000-4000-8000-0000000000dd";
  /** fixtureDq plus the two scope queries: the block sits on page 900 "Project Atlas", which `refs` refer to. */
  const scopedDq = (refs: number[]): Dq => async (q, ...inputs) => {
    if (q === PAGE_OF_QUERY) return inputs[0] === `#uuid "${BLOCK}"` ? [[900, "Project Atlas", PAGE]] : [];
    if (q === SCOPE_QUERY) return inputs[0] === 900 ? [[900], ...refs.map((id) => [id])] : [];
    return fixtureDq()(q, ...inputs);
  };

  it("loadPageScope: the page's title and the ids in scope (the page too); an unknown or malformed uuid is null", async () => {
    const dq = scopedDq([195]);
    expect(await loadPageScope(dq, BLOCK)).toEqual({ title: "Project Atlas", uuid: PAGE, ids: new Set([900, 195]) });
    expect(await loadPageScope(dq, "6a000000-0000-4000-8000-0000000000bb")).toBeNull();
    const spy = vi.fn(dq);
    expect(await loadPageScope(spy, "not a uuid\"]")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("scopeData keeps the nodes in scope, their tasks, and cuts links and task node ids to them", () => {
    const node = (id: number, links: number[] = []) => ({ id, links }) as never;
    const task = (id: number, nodeIds: number[]) => ({ id, nodeIds }) as never;
    const out = scopeData({ nodes: [node(1, [2]), node(2), node(3, [1])], tasks: [task(10, [1, 2]), task(11, [2]), task(12, [3, 1])], titles: new Map() }, new Set([1, 3]));
    expect(out.nodes.map((n) => [n.id, n.links])).toEqual([[1, []], [3, [1]]]);
    expect(out.tasks.map((t) => [t.id, t.nodeIds])).toEqual([[10, [1]], [12, [3, 1]]]);
  });

  it("scopeData with the page's uuid drops the page's own link from node and task titles (N84)", () => {
    const out = scopeData({
      nodes: [{ id: 1, links: [], title: `Launch post [[${PAGE}]]` }] as never,
      tasks: [{ id: 10, nodeIds: [1], title: `Draft note #[[${PAGE}]]` }] as never, titles: new Map(),
    }, new Set([1]), PAGE);
    expect([out.nodes[0].title, out.tasks[0].title]).toEqual(["Launch post", "Draft note"]);
  });

});

describe("createBlocks: registry and refresh", () => {
  it("a refresh draws a slot again only when what it shows changed (a frame would reload)", async () => {
    const storage = fakeStorage({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    const t = setup();
    t.deps.views = createViewStore(storage);
    const blocks = createBlocks(t.deps);
    const el = document.createElement("div");
    el.id = "slot__a";
    document.body.append(el);
    await blocks.slotted({ slot: "slot__a", payload: { arguments: [":planner", "Roadmap"], uuid: "b" } });
    await blocks.idle();
    const first = el.querySelector("[data-planner-frame]")!.getAttribute("src");
    t.provideUI.mockClear();
    await blocks.refresh();
    expect(t.provideUI).not.toHaveBeenCalled();
    const v = (await t.deps.views.list())[0] as { id: string };
    await t.deps.views.update(v.id, defaultViewConfig(tag("Project"), "agenda"));
    await blocks.refresh();
    expect(t.provideUI).toHaveBeenCalledTimes(1);
    expect(el.querySelector("[data-planner-frame]")!.getAttribute("src")).not.toBe(first);
  });

  it("the host drawing a slot afresh (the page re-rendered) draws into it again", async () => {
    const { slot, provideUI, blocks } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    await slot("slot__a", [":planner", "Roadmap"], "b");
    provideUI.mockClear();
    await blocks.slotted({ slot: "slot__a", payload: { arguments: [":planner", "Roadmap"], uuid: "b" } });
    await blocks.idle();
    expect(provideUI).toHaveBeenCalledTimes(1);
  });

  it("drops the slots whose element is gone, and their frames", async () => {
    const { slot, blocks, frames, specOf } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    const a = await slot("slot__a", [":planner", "Roadmap"]);
    await slot("slot__b", [":planner", "Roadmap"]);
    const id = a.querySelector<HTMLElement>("[data-planner-frame]")!.dataset.plannerFrame!;
    expect(specOf(a)).not.toBeNull();
    a.remove();
    await blocks.refresh();
    expect(blocks.slots()).toEqual(["slot__b"]);
    expect(frames.spec(id)).toBeNull();
  });

  it("each slot gets its own provideUI key, replacing what it showed", async () => {
    const { slot, provideUI } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))] });
    await slot("slot__a", [":planner", "Roadmap"]);
    expect(provideUI).toHaveBeenCalledWith(expect.objectContaining({ key: "planner-block-slot__a", slot: "slot__a", reset: true }));
  });

  it("cross-origin: only the newest 20 slots are kept", async () => {
    const { blocks } = setup({ blocks: [saved("v-1", "Roadmap", defaultViewConfig(tag("Project")))], host: false });
    for (let i = 0; i < MAX_BLIND_SLOTS + 3; i++) await blocks.slotted({ slot: `slot__${i}`, payload: { arguments: [":planner", "Roadmap"], uuid: `b${i}` } });
    await blocks.idle();
    expect(blocks.slots()).toHaveLength(MAX_BLIND_SLOTS);
    expect(blocks.slots()[0]).toBe("slot__3");
  });

  it("a refresh with no blocks reads nothing", async () => {
    const { blocks, dq } = setup();
    await blocks.refresh();
    expect(dq).not.toHaveBeenCalled();
  });

  it("reads the saved views afresh on every pass (a view saved meanwhile shows)", async () => {
    const storage = fakeStorage({ blocks: [] });
    const { deps } = setup();
    deps.views = createViewStore(storage);
    const blocks = createBlocks(deps);
    const el = document.createElement("div");
    el.id = "slot__a";
    document.body.append(el);
    await blocks.slotted({ slot: "slot__a", payload: { arguments: [":planner", "Later"], uuid: "b" } });
    await blocks.idle();
    expect(el.textContent).toContain("Save a view in Planner first.");
    await deps.views.create("Later", defaultViewConfig(tag("Project")));
    await blocks.refresh();
    expect(el.querySelector("[data-planner-frame]")).not.toBeNull();
  });
});

describe("renaming a saved view renames the page blocks that name it", () => {
  const config = defaultViewConfig({ id: 1, uuid: "u", ident: ":user.class/A", title: "A", builtIn: false, parentIds: [], childIds: [], dateProps: [], choiceProps: [], nodeProps: [], fieldProps: [] });
  const views: ListedView[] = [{ id: "1", name: "roadmap", config }, { id: "2", name: "Roadmap", config }, { id: "3", name: "Q1, Q2", config }];

  it("rewrites every macro that finds this view (exact name, then any case), and leaves the rest", () => {
    expect(renameMacros("See {{renderer :planner, Roadmap}} and {{renderer :planner,Roadmap }}", views, "2", "Plan 2027"))
      .toBe("See {{renderer :planner, Plan 2027}} and {{renderer :planner, Plan 2027}}");
    // "roadmap" is another view; "ROADMAP" finds "roadmap" (the first any-case match), not this one
    expect(renameMacros("{{renderer :planner, roadmap}} {{renderer :planner, ROADMAP}}", views, "2", "X")).toBeNull();
    expect(renameMacros("{{renderer :planner, Q1, Q2}} {{renderer :h1, Q1, Q2}}", views, "3", "Halves")).toBe("{{renderer :planner, Halves}} {{renderer :h1, Q1, Q2}}");
    expect(renameMacros("{{renderer :planner, kanban, Task}}", views, "2", "X")).toBeNull();
  });

  it("asks the graph for every block with a Planner macro, writes the ones that change, reads each back", async () => {
    const content = new Map([["b1", "{{renderer :planner, Roadmap}}"], ["b2", "{{renderer :planner, roadmap}}"], ["b3", "x {{renderer :planner, Roadmap}}"]]);
    const dq = vi.fn(async (q: string) => (q === MACROS_QUERY ? [...content].map(([u, t]) => [u, t]) : []));
    const macro = {
      read: vi.fn(async (u: string) => content.get(u) ?? null),
      write: vi.fn(async (u: string, t: string) => void (u === "b3" || content.set(u, t))), // b3's write does not take
    };
    const r = await renameViewInPages({ dq, macro }, views, "2", "Plan");
    expect(r).toEqual({ renamed: 1, failed: ["b3"] });
    expect(content.get("b1")).toBe("{{renderer :planner, Plan}}");
    expect(content.get("b2")).toBe("{{renderer :planner, roadmap}}");
    expect(macro.write).toHaveBeenCalledTimes(2);
  });
});
