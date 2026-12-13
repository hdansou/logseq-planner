// @vitest-environment happy-dom
// N82: a quick view from the page. `{{renderer :planner, kanban, Project}}`: kind and tag in the macro, no saved view,
// always in context (N81). N87: the block is a Planner frame; its kind tabs switch the kind inside the frame for the
// session (src/ui/frame-view.ts). Its own file: block.test.ts covers saved views.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos } from "../core/schema";
import { defaultViewConfig, serializeViewConfig } from "../core/view-config";
import { createFrames } from "../frames";
import { createViewStore } from "../storage";
import type { ViewBlock } from "../types";
import { createBlocks, quickArgs, type BlockDeps } from "./block";
import { fakeStorage, fixtureDq } from "./test-fakes";

const BLOCK = "6a000000-0000-4000-8000-0000000000aa";

function setup(opts: { blocks?: ViewBlock[] } = {}) {
  const provideUI = vi.fn((ui: { slot: string; template: string }) => {
    const el = document.getElementById(ui.slot);
    if (el) el.innerHTML = ui.template;
  });
  const frames = createFrames({ base: "about:blank", token: "tok", channel: "ch", provideStyle: vi.fn(), capPx: () => 600 });
  // The frame's markup as an <i> (happy-dom would try to load an <iframe>).
  const shown = { ...frames, html: (...a: Parameters<typeof frames.html>) => frames.html(...a).replace(/^<iframe/, "<i").replace(/<\/iframe>$/, "</i>") };
  const deps: BlockDeps = { dq: fixtureDq(), views: createViewStore(fakeStorage({ blocks: opts.blocks ?? [] })), provideUI, host: document, frames: shown, macro: { read: async () => null, write: async () => {} } };
  const blocks = createBlocks(deps);
  const slot = async (id: string, args: string[], uuid = BLOCK) => {
    const el = document.getElementById(id) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id }));
    await blocks.slotted({ slot: id, payload: { arguments: args, uuid } });
    await blocks.idle();
    return el;
  };
  const specOf = (el: HTMLElement) => frames.spec(el.querySelector<HTMLElement>("[data-planner-frame]")!.dataset.plannerFrame!);
  return { blocks, slot, provideUI, specOf };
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
  it("draws the tag's view in a frame, in context of the block's page, as a quick view", async () => {
    const { slot, specOf } = setup();
    const el = await slot("slot__a", [":planner", "kanban", "project"]);
    expect(el.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("kanban");
    expect(el.querySelector("[data-planner-frame]")!.getAttribute("title")).toBe("Planner view: #Project");
    const spec = specOf(el)!;
    expect([spec.quick, spec.name, spec.viewId, spec.panel, spec.scope, spec.keep]).toEqual([true, "", null, false, { block: BLOCK }, `block:${BLOCK}`]);
    expect([spec.config.kind, spec.config.context]).toEqual(["kanban", "page"]);
  });

  it("several tags: their union", async () => {
    const { slot, specOf } = setup();
    const el = await slot("slot__a", [":planner", "agenda", "Project + Meeting"]);
    expect(specOf(el)!.config.tags).toHaveLength(2);
    expect(el.querySelector("[data-planner-frame]")!.getAttribute("title")).toBe("Planner view: #Project + #Meeting");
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

  it("a saved view whose name matches the whole macro wins over a quick view", async () => {
    const tags = await loadTagInfos(fixtureDq());
    const project = tags.find((t) => t.title === "Project")!;
    const { slot, specOf } = setup({ blocks: [{ uuid: "v-1", name: "Kanban, Project", config: serializeViewConfig(defaultViewConfig(project, "agenda")) }] });
    const el = await slot("slot__a", [":planner", "Kanban", "Project"]);
    expect(el.querySelector<HTMLElement>(".planner-block")!.dataset.viewKind).toBe("agenda");
    expect(specOf(el)!.quick).toBe(false);
  });
});
