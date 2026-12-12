// @vitest-environment happy-dom
// N83: a Planner panel on every page of a tag. A saved view's "Show on pages of" tags; a page carrying one shows the
// view above its blocks (provideUI into the page's top grid, CSS `order` puts it under the title), cut to that page as
// In context (N81), open and foldable (the fold kept per view on this device).
// Fixture: #Project nodes Website relaunch (195), Archive cleanup (197), Mobile app (205), Acme rollout (200).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadTagInfos, type Dq } from "../core/schema";
import { defaultViewConfig, serializeViewConfig, type ViewConfig } from "../core/view-config";
import { createViewStore } from "../storage";
import type { TagInfo, ViewBlock } from "../types";
import { OPEN_VIEW, SCOPE_QUERY } from "./block";
import {
  createPagePanels, MAX_PANELS, PAGE_BY_NAME_QUERY, PAGE_MACROS_QUERY, PAGE_BY_UUID_QUERY, PANEL_FOLD, PANEL_KEY, PANEL_PATH, panelStyle, routePage, type PanelDeps,
} from "./page-panel";
import { fakeStorage, fixtureDq } from "./test-fakes";

const PAGE_UUID = "6a000000-0000-4000-8000-0000000000dd";
let tags: TagInfo[];
const tag = (title: string) => tags.find((t) => t.title === title)!;

beforeEach(async () => {
  tags = await loadTagInfos(fixtureDq());
  document.body.innerHTML = "";
});

/** "Project Atlas" (900) is tagged #Client project; the nodes 195 and 200 reference it. "Notes" (901) has no tag. */
function graphDq(): Dq {
  const pages: Record<string, unknown> = {
    "project atlas": { id: 900, title: "Project Atlas", tags: [{ ident: tag("Client project").ident }] },
    notes: { id: 901, title: "Notes" },
  };
  return async (q, ...inputs) => {
    if (q === PAGE_BY_NAME_QUERY) return (inputs[0] as string[]).flatMap((n) => (pages[n] ? [[pages[n]]] : []));
    if (q === PAGE_BY_UUID_QUERY) return inputs[0] === `#uuid "${PAGE_UUID}"` ? [[pages["project atlas"]]] : [];
    if (q === SCOPE_QUERY) return inputs[0] === 900 ? [[900], [195], [200]] : [[inputs[0]]];
    if (q === PAGE_MACROS_QUERY) return [];
    return fixtureDq()(q, ...inputs);
  };
}

const saved = (uuid: string, name: string, config: ViewConfig): ViewBlock => ({ uuid, name, config: serializeViewConfig(config) });

function setup(blocks: ViewBlock[]) {
  let folds: Record<string, true> = {};
  const provideUI = vi.fn<PanelDeps["provideUI"]>();
  const deps: PanelDeps = {
    dq: vi.fn(graphDq()), views: createViewStore(fakeStorage({ blocks })), weekStart: async () => 0, zone: () => -300,
    today: () => "2026-10-03", time: () => "13:30", provideUI, doc: document,
    folds: { get: () => folds, set: (next) => void (folds = next) },
  };
  const panels = createPagePanels(deps);
  const last = () => {
    const ui = provideUI.mock.calls[provideUI.mock.calls.length - 1][0];
    const el = document.createElement("div");
    el.innerHTML = ui.template;
    return { ui, el };
  };
  return { panels, provideUI, last, deps, folds: () => folds };
}

const onClients = (name: string, kind: ViewConfig["kind"] = "agenda"): ViewConfig =>
  ({ ...defaultViewConfig(tag("Project"), kind), showOn: [tag("Client project").ident] }) as ViewConfig;

describe("routePage", () => {
  it("a page route by name (decoded, lower-case) or by uuid; anything else is not a page", () => {
    expect(routePage("/page/Project%20Atlas")).toEqual({ name: "project atlas" });
    expect(routePage("/page/project%20atlas?graph-id=1")).toEqual({ name: "project atlas" });
    expect(routePage(`/page/${PAGE_UUID}`)).toEqual({ uuid: PAGE_UUID });
    expect(routePage("/")).toBeNull();
    expect(routePage("/all-pages")).toBeNull();
    expect(routePage("/page/")).toBeNull();
    expect(routePage("/page/100%25%20done")).toEqual({ name: "100% done" });
    expect(routePage("/page/100% done")).toEqual({ name: "100% done" }); // malformed escapes: the name as written
    expect(routePage("/page/%E0%A4%A")).toEqual({ name: "%e0%a4%a" });
  });
});

describe("the panel on a page", () => {
  it("a page with a tag a view shows on: the view above its blocks, open, cut to the page", async () => {
    const { panels, last } = setup([saved("v-1", "Client work", onClients("Client work"))]);
    await panels.route("/page/Project%20Atlas");
    const { ui, el } = last();
    expect([ui.key, ui.path]).toEqual([PANEL_KEY, PANEL_PATH]);
    const panel = el.querySelector<HTMLDetailsElement>("details.planner-block[data-planner-panel=v-1]")!;
    expect(panel.open).toBe(true);
    const summary = panel.querySelector("summary")!;
    expect(summary.querySelector(".pl-block-name")!.textContent).toBe("Client work");
    expect(summary.querySelector(".pl-block-name")!.getAttribute("title")).toBe("Client work");
    expect(summary.querySelector("[data-planner-scope]")!.textContent).toBe("Only Project Atlas · 2 of 4 nodes");
    expect(summary.getAttribute("data-on-click")).toBe(PANEL_FOLD);
    expect(summary.dataset.viewId).toBe("v-1");
    expect(summary.querySelector<HTMLElement>(`[data-on-click="${OPEN_VIEW}"]`)!.dataset.viewId).toBe("v-1");
    const view = panel.querySelector(".pl-block-view")!.textContent!;
    expect(view).toContain("Website relaunch");
    expect(view).not.toContain("Mobile app");
    expect(panel.querySelector("[draggable], [data-action], [data-kb-move]")).toBeNull();
  });

  it("by uuid too; several views in saved order; a view for another tag is left out", async () => {
    const { panels, last } = setup([
      saved("v-1", "Client work", onClients("Client work")),
      saved("v-2", "Meetings", { ...defaultViewConfig(tag("Meeting")), showOn: [tag("Meeting").ident] } as ViewConfig),
      saved("v-3", "Client board", onClients("Client board", "kanban")),
    ]);
    await panels.route(`/page/${PAGE_UUID}`);
    expect([...last().el.querySelectorAll<HTMLElement>("[data-planner-panel]")].map((d) => d.dataset.plannerPanel)).toEqual(["v-1", "v-3"]);
  });

  it("nothing on a page without such a tag, on a route that is not a page, or after reset", async () => {
    const { panels, last } = setup([saved("v-1", "Client work", onClients("Client work"))]);
    await panels.route("/page/notes");
    expect(last().ui.template).toBe("");
    await panels.route("/page/Project%20Atlas");
    await panels.route("/all-pages");
    expect(last().ui.template).toBe("");
    await panels.route("/page/Project%20Atlas");
    panels.reset();
    expect(last().ui.template).toBe("");
  });

  it("a fold is kept per view on this device without a redraw (the details toggles itself; focus stays); the next draw uses it", async () => {
    const { panels, last, folds, provideUI } = setup([saved("v-1", "Client work", onClients("Client work"))]);
    await panels.route("/page/Project%20Atlas");
    const drawn = provideUI.mock.calls.length;
    await panels.fold("v-1");
    expect(folds()).toEqual({ "v-1": true });
    expect(provideUI.mock.calls.length).toBe(drawn);
    await panels.refresh();
    expect(last().el.querySelector<HTMLDetailsElement>("details")!.open).toBe(false);
    await panels.fold("v-1");
    expect(folds()).toEqual({});
    await panels.refresh();
    expect(last().el.querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
  });

  it("at most MAX_PANELS views on one page, then a line naming how many more", async () => {
    const many = Array.from({ length: MAX_PANELS + 2 }, (_, i) => saved(`v-${i}`, `View ${i}`, onClients(`View ${i}`)));
    const { panels, last } = setup(many);
    await panels.route("/page/Project%20Atlas");
    expect(last().el.querySelectorAll("[data-planner-panel]").length).toBe(MAX_PANELS);
    expect(last().el.querySelector("[data-planner-panels-more]")!.textContent).toBe("2 more saved views show on this page's tags. Open them from Planner's Saved views.");
  });

  it("a view the page already shows in a block gets no panel (N86)", async () => {
    const { panels, last, deps } = setup([saved("v-1", "Client work", onClients("Client work")), saved("v-2", "Client board", onClients("Client board", "kanban"))]);
    const dq = graphDq();
    (deps.dq as ReturnType<typeof vi.fn>).mockImplementation((async (q: string, ...inputs: unknown[]) =>
      q === PAGE_MACROS_QUERY ? (inputs[0] === 900 ? [["{{renderer :planner, client WORK}}"], ["Notes {{renderer :planner, kanban, Task}} and more"]] : []) : dq(q, ...inputs)) as never);
    await panels.route("/page/Project%20Atlas");
    expect([...last().el.querySelectorAll<HTMLElement>("[data-planner-panel]")].map((d) => d.dataset.plannerPanel)).toEqual(["v-2"]);
  });

  it("refresh redraws the page shown now (a graph change)", async () => {
    const { panels, provideUI } = setup([saved("v-1", "Client work", onClients("Client work"))]);
    await panels.route("/page/Project%20Atlas");
    const before = provideUI.mock.calls.length;
    await panels.refresh();
    expect(provideUI.mock.calls.length).toBe(before + 1);
  });

  it("a page nothing links yet says so", async () => {
    const dq = graphDq();
    const { panels, last, deps } = setup([saved("v-1", "Client work", onClients("Client work"))]);
    (deps.dq as ReturnType<typeof vi.fn>).mockImplementation((async (q: string, ...inputs: unknown[]) => (q === SCOPE_QUERY ? [[900]] : dq(q, ...inputs))) as never);
    await panels.route("/page/Project%20Atlas");
    expect(last().el.querySelector("[data-planner-panel=v-1] .pl-block-view")!.textContent).toBe("No #Project nodes link “Project Atlas” yet. Link the page from one, or write one on it.");
  });
});

describe("panelStyle", () => {
  it("orders the panel's wrapper between the page title and the page's blocks", () => {
    const css = panelStyle();
    expect(css).toContain(`${PANEL_PATH} > [data-injected-ui$="--${PANEL_KEY}"] { order: 1; }`);
    expect(css).toContain(`${PANEL_PATH} > .ls-page-blocks { order: 2; }`);
  });
});
