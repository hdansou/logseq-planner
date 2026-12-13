import { describe, expect, it, vi } from "vitest";
import { defaultViewConfig, type ViewConfig } from "./core/view-config";
import { createFrames, FRAME_MIN_PX, FRAME_STYLE_KEY, frameHandlers, type FramesDeps } from "./frames";
import type { FrameSpec } from "./ui/frame-view";
import type { TagInfo } from "./types";

const tag = { id: 1, ident: "user.class/Project", title: "Project", parents: [], builtIn: false, dateProps: [], choiceProps: [], nodeProps: [], fieldProps: [] } as unknown as TagInfo;
const spec = (over: Partial<FrameSpec> = {}): FrameSpec => ({ config: defaultViewConfig(tag, "kanban"), name: "Board", viewId: "v-1", quick: false, scope: null, panel: false, keep: "block:b-1", ...over });

function setup(cap = 500) {
  const provideStyle = vi.fn();
  const deps: FramesDeps = { base: "lsp://x/dist/index.html", token: "tok", channel: "ch", provideStyle, capPx: () => cap };
  return { frames: createFrames(deps), provideStyle };
}
const attr = (html: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];

describe("createFrames", () => {
  it("a frame per key: an iframe of the plugin page naming its id, the token and the channel", () => {
    const { frames } = setup();
    const html = frames.html("slot-a", spec(), "Board");
    expect(html).toMatch(/^<iframe /);
    const id = attr(html, "data-planner-frame")!;
    const src = new URL(attr(html, "src")!.replace(/&amp;/g, "&"));
    expect(src.pathname).toContain("index.html");
    expect([src.searchParams.get("frame"), src.searchParams.get("t"), src.searchParams.get("ch")]).toEqual([id, "tok", "ch"]);
    expect(attr(html, "title")).toBe("Planner view: Board");
    expect(frames.spec(id)).toEqual(spec());
  });

  it("the same key and spec give the same HTML (the host is not asked to reload it); a changed spec changes the src", () => {
    const { frames } = setup();
    const a = frames.html("slot-a", spec(), "Board");
    expect(frames.html("slot-a", spec(), "Board")).toBe(a);
    const b = frames.html("slot-a", spec({ name: "Renamed" }), "Renamed");
    expect(attr(b, "data-planner-frame")).toBe(attr(a, "data-planner-frame"));
    expect(attr(b, "src")).not.toBe(attr(a, "src"));
    expect(attr(frames.html("slot-b", spec(), "Board"), "data-planner-frame")).not.toBe(attr(a, "data-planner-frame"));
  });

  it("keeps a frame's toolbar choice for the session: a frame of the same block, drawn again after the page was left, starts from it", () => {
    const { frames } = setup();
    const id = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    const shown = (({ ...spec().config, sort: "title" }) as ViewConfig) as ViewConfig;
    frames.keepConfig(id, shown);
    frames.forget("slot-a"); // the page was left
    const html = frames.html("slot-z", spec(), "Board"); // and visited again: a new slot, the same block
    const again = attr(html, "data-planner-frame")!;
    expect(frames.spec(again)!.config).toEqual(shown);
    expect(frames.spec(again)!.keep).toBe("block:b-1");
    // The src does not carry the choice: a choice made in the frame never reloads it.
    expect(html).toBe(frames.html("slot-z", spec(), "Board"));
    expect(frames.spec(attr(frames.html("slot-c", spec({ keep: "block:b-2" }), "Board"), "data-planner-frame")!)!.config).toEqual(spec().config);
  });

  it("drops a kept choice when the saved view changes (Update in Planner), and on reset (a graph change)", () => {
    const { frames } = setup();
    const id = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    frames.keepConfig(id, ({ ...spec().config, sort: "title" }) as ViewConfig);
    const updated = ({ ...spec().config, sort: "priority" }) as ViewConfig;
    const changed = attr(frames.html("slot-a", spec({ config: updated }), "Board"), "data-planner-frame")!;
    expect(frames.spec(changed)!.config).toEqual(updated);
    frames.keepConfig(changed, ({ ...updated, sort: "due" }) as ViewConfig);
    frames.reset();
    expect(frames.spec(attr(frames.html("slot-a", spec({ config: updated }), "Board"), "data-planner-frame")!)!.config).toEqual(updated);
  });

  it("the config request keeps the choice; an unknown frame is ignored", async () => {
    const { frames } = setup();
    const h = frameHandlers(frames, {} as never);
    const id = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    await h.config(id, ({ ...spec().config, sort: "title" }) as ViewConfig);
    await h.config("f99", spec().config);
    expect((await h.spec(id)).config).toMatchObject({ sort: "title" });
  });

  it("an unknown id has no spec; forget and reset drop them", () => {
    const { frames } = setup();
    const id = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    expect(frames.spec("nope")).toBeNull();
    frames.forget("slot-a");
    expect(frames.spec(id)).toBeNull();
    const id2 = attr(frames.html("slot-b", spec(), "Board"), "data-planner-frame")!;
    frames.reset();
    expect(frames.spec(id2)).toBeNull();
  });

  it("a frame's height follows what it reports, between the minimum and the cap, in one host style", () => {
    const { frames, provideStyle } = setup(500);
    const a = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    const b = attr(frames.html("slot-b", spec(), "Board"), "data-planner-frame")!;
    frames.resized(a, 320);
    frames.resized(b, 9000);
    const style = provideStyle.mock.calls[provideStyle.mock.calls.length - 1][0] as { key: string; style: string };
    expect(style.key).toBe(FRAME_STYLE_KEY);
    expect(style.style).toContain(`iframe[data-planner-frame="${a}"] { height: 320px; }`);
    expect(style.style).toContain(`iframe[data-planner-frame="${b}"] { height: 500px; }`);
    frames.resized(a, 10);
    expect((provideStyle.mock.calls[provideStyle.mock.calls.length - 1][0] as { style: string }).style).toContain(`iframe[data-planner-frame="${a}"] { height: ${FRAME_MIN_PX}px; }`);
    const calls = provideStyle.mock.calls.length;
    frames.resized(a, 10); // same height: no new style
    expect(provideStyle.mock.calls.length).toBe(calls);
    frames.resized("nope", 300); // not a frame of ours
    expect(provideStyle.mock.calls.length).toBe(calls);
  });
});

describe("frameHandlers", () => {
  it("passes each request to the SDK call behind it; writes answer nothing", async () => {
    const { frames } = setup();
    const id = attr(frames.html("slot-a", spec(), "Board"), "data-planner-frame")!;
    const d = {
      dq: vi.fn(async () => [[1]]), weekStart: vi.fn(async () => 1), views: vi.fn(async () => [{ id: "v-1" }] as never),
      openNode: vi.fn(), openInPlanner: vi.fn(),
      kanban: { upsertBlockProperty: vi.fn(async () => ({ big: "object" })), removeBlockProperty: vi.fn(async () => true), readChoice: vi.fn(async () => ({ id: 5, ident: null })) },
      dates: { upsertBlockProperty: vi.fn(async () => ({})), removeBlockProperty: vi.fn(async () => ({})), createJournalPage: vi.fn(async () => ({ id: 7 })), readDate: vi.fn(async () => 99) },
      theme: { getUserConfigs: vi.fn(async () => ({ preferredThemeMode: "dark" })), resolveThemeCssPropsVals: vi.fn(async () => ({ "--x": "1" })) },
    };
    const h = frameHandlers(frames, d);
    expect(await h.spec(id)).toEqual(spec());
    await expect(h.spec("nope")).rejects.toThrow("This Planner frame is no longer on the page. Reload the page.");
    expect(await h.dq("[:find]", 1, "a")).toEqual([[1]]);
    expect(d.dq).toHaveBeenCalledWith("[:find]", 1, "a");
    expect(await h.weekStart()).toBe(1);
    expect(await h.views()).toEqual([{ id: "v-1" }]);
    await h.openNode("u-1", { sidebar: true });
    expect(d.openNode).toHaveBeenCalledWith("u-1", { sidebar: true });
    await h.openInPlanner({ viewId: "v-1", config: spec().config });
    expect(d.openInPlanner).toHaveBeenCalledWith({ viewId: "v-1", config: spec().config });
    expect(await h.kanbanUpsert("u", "k", 3)).toBeUndefined();
    expect(d.kanban.upsertBlockProperty).toHaveBeenCalledWith("u", "k", 3);
    expect(await h.kanbanRemove("u", "k")).toBeUndefined();
    expect(await h.readChoice("u", ":k")).toEqual({ id: 5, ident: null });
    expect(await h.dateUpsert("u", "k", 9)).toBeUndefined();
    expect(await h.dateRemove("u", "k")).toBeUndefined();
    expect(await h.createJournalPage("2026-12-12T12:00:00")).toEqual({ id: 7 });
    expect(await h.readDate("u", ":k", "date")).toBe(99);
    expect(await h.userConfigs()).toEqual({ preferredThemeMode: "dark" });
    expect(await h.themeVals(["--x"])).toEqual({ "--x": "1" });
  });
});
