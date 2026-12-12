// @vitest-environment happy-dom
// N82: a quick view from the page. `{{renderer :planner, kanban, Project}}`: kind and tag in the macro, no saved view,
// always in context (N81). Tabs in the block's header switch the kind for this session (a model handler, no script in
// the page). Its own file: block.test.ts covers saved views.
// Fixture: #Project nodes Website relaunch (195), Archive cleanup (197), Mobile app (205), Acme rollout (200).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos, type Dq } from "../core/schema";
import { defaultViewConfig, serializeViewConfig } from "../core/view-config";
import { createViewStore } from "../storage";
import type { ViewBlock } from "../types";
import { createBlocks, OPEN_QUICK, PAGE_OF_QUERY, QUICK_KIND, quickArgs, SCOPE_QUERY, type BlockDeps } from "./block";
import { fakeStorage, fixtureDq } from "./test-fakes";

const BLOCK = "6a000000-0000-4000-8000-0000000000aa";
const OTHER = "6a000000-0000-4000-8000-0000000000cc";

/** fixtureDq plus the scope queries: BLOCK sits on "Project Atlas" (900, refs: 195, 200), OTHER on "Notes" (901, none). */
const scopedDq: Dq = async (q, ...inputs) => {
  if (q === PAGE_OF_QUERY) return inputs[0] === `#uuid "${BLOCK}"` ? [[900, "Project Atlas"]] : inputs[0] === `#uuid "${OTHER}"` ? [[901, "Notes"]] : [];
  if (q === SCOPE_QUERY) return inputs[0] === 900 ? [[900], [195], [200]] : [[901]];
  return fixtureDq()(q, ...inputs);
};

function setup(opts: { blocks?: ViewBlock[] } = {}) {
  const dq = vi.fn(scopedDq);
  const provideUI = vi.fn((ui: { slot: string; template: string }) => {
    const el = document.getElementById(ui.slot);
    if (el) el.innerHTML = ui.template;
  });
  const deps: BlockDeps = {
    dq, views: createViewStore(fakeStorage({ blocks: opts.blocks ?? [] })), weekStart: vi.fn(async () => 0), zone: () => -300,
    today: () => "2026-10-03", time: () => "13:30", provideUI, host: document, doc: document,
  };
  const blocks = createBlocks(deps);
  const slot = async (id: string, args: string[], uuid = BLOCK) => {
    const el = document.getElementById(id) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id }));
    await blocks.slotted({ slot: id, payload: { arguments: args, uuid } });
    await blocks.idle();
    return el;
  };
  return { blocks, slot, dq, provideUI };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("quickArgs", () => {
  it("a kind word, then tag names: one per argument or joined by \"+\"; a typed # or [[ ]] is dropped; any case", () => {
    expect(quickArgs([":planner", "kanban", "Task"])).toEqual({ kind: "kanban", tags: ["Task"] });
    expect(quickArgs([":planner", " Agenda ", " Task + Client project "])).toEqual({ kind: "agenda", tags: ["Task", "Client project"] });
    expect(quickArgs([":planner", "timeline", "#Project", "[[Meeting]]"])).toEqual({ kind: "timeline", tags: ["Project", "Meeting"] });
  });

  it("a kind word and nothing after it (the # menu took the tag away): no tags", () => {
    expect(quickArgs([":planner", "agenda", ""])).toEqual({ kind: "agenda", tags: [] });
    expect(quickArgs([":planner", "agenda"])).toEqual({ kind: "agenda", tags: [] });
  });

  it("not a quick view: no kind word first, or not Planner's macro", () => {
    expect(quickArgs([":planner", "Roadmap", "Task"])).toBeNull();
    expect(quickArgs([":planner", "Roadmap"])).toBeNull();
    expect(quickArgs([":h1", "kanban", "Task"])).toBeNull();
  });
});

describe("a quick view in a page", () => {
  it("several tags: their union, named \"#A + #B\"", async () => {
    const { slot } = setup();
    const el = await slot("slot__a", [":planner", "agenda", "Project + Meeting"]);
    expect(el.querySelector(".pl-block-name")!.textContent).toBe("#Project + #Meeting");
  });

  it("draws the tag's view in context: tag as the name, kind tabs, the chip, Open in Planner", async () => {
    const { slot } = setup();
    const el = await slot("slot__a", [":planner", "kanban", "project"]);
    const block = el.querySelector<HTMLElement>(".planner-block")!;
    expect(block.dataset.viewKind).toBe("kanban");
    expect(block.querySelector(".pl-block-name")!.textContent).toBe("#Project");
    const tabs = [...block.querySelectorAll<HTMLElement>(`.pl-block-head [data-on-click="${QUICK_KIND}"]`)];
    expect(tabs.map((t) => [t.dataset.kind, t.dataset.uuid, t.getAttribute("aria-pressed")])).toEqual([
      ["timeline", BLOCK, "false"], ["calendar", BLOCK, "false"], ["agenda", BLOCK, "false"], ["kanban", BLOCK, "true"], ["matrix", BLOCK, "false"],
    ]);
    expect(block.querySelector("[data-planner-scope]")!.textContent).toBe("Only Project Atlas · 2 of 4 nodes");
    const open = block.querySelector<HTMLElement>(`[data-on-click="${OPEN_QUICK}"]`)!;
    expect([open.textContent, open.dataset.uuid]).toEqual(["Open in Planner", BLOCK]);
    const view = block.querySelector(".pl-block-view")!.textContent!;
    expect(view).toContain("Website relaunch");
    expect(view).not.toContain("Mobile app");
    expect(block.querySelector("[draggable], [data-kb-move], [data-action]")).toBeNull();
  });

  it("an unknown tag names it and says how to write the macro", async () => {
    const { slot } = setup();
    const el = await slot("slot__a", [":planner", "kanban", "Nope"]);
    expect(el.textContent).toBe("No tag named “Nope”. Write the tag's name after the kind, without #: {{renderer :planner, kanban, Task}}.");
  });

  it("a kind with no tag says to write one, and why not with #", async () => {
    const { slot } = setup();
    const el = await slot("slot__a", [":planner", "agenda", ""]);
    expect(el.textContent).toBe("Name a tag after the kind, without #: {{renderer :planner, agenda, Task}}. Picking a tag from Logseq's # menu tags this block instead.");
  });

  it("a tab switches that block's kind for the session; another block keeps its own; a redraw keeps the choice", async () => {
    const { slot, blocks } = setup();
    const a = await slot("slot__a", [":planner", "kanban", "Project"]);
    const b = await slot("slot__b", [":planner", "kanban", "Project"], OTHER);
    await blocks.quickKind(BLOCK, "agenda");
    expect(a.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("agenda");
    expect(a.querySelector('[data-kind="agenda"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(b.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("kanban");
    await blocks.refresh();
    expect(a.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("agenda");
    await slot("slot__c", [":planner", "kanban", "Project"]); // the same block drawn again (the page reopened)
    expect(document.querySelector<HTMLElement>("#slot__c .planner-block")!.dataset.viewKind).toBe("agenda");
  });

  it("quickConfig: what Open in Planner opens, the tag's defaults for the kind shown, in context; null for other blocks", async () => {
    const { slot, blocks } = setup();
    await slot("slot__a", [":planner", "agenda", "Project"]);
    const tags = await loadTagInfos(fixtureDq());
    const project = tags.find((t) => t.title === "Project")!;
    expect(blocks.quickConfig(BLOCK)).toEqual({ ...defaultViewConfig(project, "agenda"), context: "page" });
    await blocks.quickKind(BLOCK, "matrix");
    expect(blocks.quickConfig(BLOCK)?.kind).toBe("matrix");
    expect(blocks.quickConfig(OTHER)).toBeNull();
  });

  it("a saved view whose name matches the whole macro wins over a quick view", async () => {
    const tags = await loadTagInfos(fixtureDq());
    const project = tags.find((t) => t.title === "Project")!;
    const { slot } = setup({ blocks: [{ uuid: "v-1", name: "Kanban, Project", config: serializeViewConfig(defaultViewConfig(project, "agenda")) }] });
    const el = await slot("slot__a", [":planner", "Kanban", "Project"]);
    expect(el.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("agenda");
    expect(el.querySelector(`[data-on-click="${QUICK_KIND}"]`)).toBeNull();
  });
});
