// N87: what a Planner frame on a page draws around the workspace it runs: the header (a saved view, a quick view or a
// panel) and the cut to the page (in context). Pure but for the graph reads it is given; the frame wires it (src/frame.ts).
import { tagsTitle, type Dq, type ViewTags } from "../core/schema";
import { VIEW_KINDS, type ViewConfig, type ViewKind } from "../core/view-config";
import { emptyInContext, loadPageScope, scopeData, scopeIds } from "./block";
import { esc } from "./html";
import type { ViewData } from "./view-area";

/** What the main frame tells a frame about the view it shows (src/frames.ts registers it, the frame asks for it by id). */
export interface FrameSpec {
  /** The view as saved (or a quick view's tags and kind); the frame's toolbar changes it until Logseq restarts (`keep`). */
  config: ViewConfig;
  /** The saved view's name; "" for a quick view, which is named by its tags. */
  name: string;
  /** The saved view's id (Open in Planner opens it), null for a quick view. */
  viewId: string | null;
  /** A quick view (N82): kind tabs in the header. */
  quick: boolean;
  /** In context: the block the frame stands in (its page is looked up on every read), or the panel's page; null = independent. */
  scope: { block: string } | { page: number; uuid: string; title: string } | null;
  /** A page panel (N83): the page's own header names the view and opens it, the frame's shows only the chip. */
  panel: boolean;
  /**
   * What the frame's toolbar choices are kept by for the session (until Logseq restarts): `block:<uuid>` for a block,
   * the panel's key for a panel. A frame drawn again for it (the page left and visited again) starts from them.
   */
  keep: string;
}

export interface ScopeCounts {
  title: string;
  shown: number;
  total: number;
}

/** The frame's cut: `scope` for the workspace's every read, `counts` = what the last one kept (null when not cut). */
export function frameScope(dq: Dq, scope: FrameSpec["scope"]) {
  let counts: ScopeCounts | null = null;
  return {
    async scope(data: ViewData): Promise<ViewData> {
      if (!scope) return data;
      const page = "block" in scope
        ? await loadPageScope(dq, scope.block)
        : { title: scope.title, uuid: scope.uuid, ids: await scopeIds(dq, scope.page) };
      if (!page) throw new Error("the page this block is on was not found");
      const cut = scopeData(data, page.ids, page.uuid);
      counts = { title: page.title, shown: cut.nodes.length, total: data.nodes.length };
      return cut;
    },
    counts: () => counts,
  };
}

const KIND_TITLES: Record<ViewKind, string> = { timeline: "Timeline", calendar: "Calendar", agenda: "Agenda", kanban: "Kanban", matrix: "Matrix" };

/** The header line: name and tags (a saved view), the tags and kind tabs (a quick view), the chip, Open in Planner; a panel's is the chip only. */
export function frameHead(spec: FrameSpec, config: ViewConfig, view: ViewTags, counts: ScopeCounts | null): string {
  const chip = counts ? `<span class="pl-block-scope" data-planner-scope>Only ${esc(counts.title)} · ${counts.shown} of ${counts.total} nodes</span>` : "";
  if (spec.panel) return chip ? `<div class="pl-block-head">${chip}</div>` : "";
  const tags = tagsTitle(view.tags);
  const open = `<button type="button" class="pl-btn" data-action="open-in-planner">Open in Planner</button>`;
  if (spec.quick) {
    const tabs = VIEW_KINDS.map((k) => `<button type="button" class="pl-seg-btn" data-view-kind="${k}" aria-pressed="${k === config.kind}">${KIND_TITLES[k]}</button>`).join("");
    return `<div class="pl-block-head"><b class="pl-block-name" title="${esc(tags)}">${esc(tags)}</b><span class="pl-seg pl-block-kinds" role="group" aria-label="View">${tabs}</span>${chip}${open}</div>`;
  }
  return `<div class="pl-block-head"><b class="pl-block-name" title="${esc(spec.name)}">${esc(spec.name)}</b><span class="pl-block-tags">${esc(tags)}</span>${chip}${open}</div>`;
}

/** N81: cut to nothing while the view has nodes, the frame says what would show (the view's own "No #X nodes yet" would be wrong). */
export function frameEmpty(view: ViewTags, counts: ScopeCounts | null): string | null {
  return counts && counts.shown === 0 && counts.total > 0 ? emptyInContext(view, counts.title) : null;
}
