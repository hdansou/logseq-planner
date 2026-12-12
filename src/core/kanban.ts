// Kanban board model (T11): columns from a choice property's closed values plus "No <prop>", optional swimlanes from a
// second choice property plus "No <prop>", cards sorted inside each cell, and the property writes a move needs.
// Pure apart from `writeMove`, which takes the SDK calls injected (`KanbanWriteDeps`). No DOM, no clock.
//
// Rules:
// - Columns (and lanes) list every closed value in the property's order, whatever the filters, then the "No <prop>"
//   column (lane), which is always there: it is the drop target that removes the value.
// - Hidden columns (N08, the view's Show menu) are left out of the board with their cards; the other column counts are
//   unchanged, lane counts count only the cards shown, every lane is still listed. Keys that match no column are
//   ignored; a list that would hide every column hides none. `allColumns` keeps every column (the Move menu's targets).
// - Sort inside a cell: "due" = the node's resolved span end (End, a one-date point, or derived from its tasks),
//   undated last; "priority" = the tag's Priority choice (`priorityProp`): built-in Priority values are ordered Low,
//   Medium, High, Urgent, so the LAST value ranks highest; no value last; "title". Ties: due, then title.
// - A card is done when any of its choice values is done (`isDone` with the view's done values, as in the Agenda); a
//   column is done when its value is. An open card past its end is late.
// - Writes follow what T01 observed live (docs/probes.md, writes.json) and nothing else: `upsertBlockProperty(uuid,
//   <full ident without the leading colon>, <closed value entity id>)`, `removeBlockProperty(uuid, <same key>)`. Both
//   resolve null on success and on failure, so every write is read back and a mismatch throws. A removal reads back as
//   either no attribute (user property) or the empty placeholder entity (built-in Status, seen live in T11).
import type { ChoiceProp, ClosedValue, FieldProp, KanbanWriteDeps, LocalDate, PlannerNode, Rollup, TagInfo } from "../types";
import { withoutMidnight } from "./agenda";
import { fieldTexts, priorityProp } from "./fields";
import { displayTitle } from "./display-title";
import { byNewest, categoryOf, compareDates, dayCount, daysBetween, formatDate, type ViewItem } from "./layout-common";
import { isDone, isNodeDone } from "./nodes";
import { isEmptyPlaceholder } from "./normalize";
import { TAG_KEY } from "./schema";
import { periodKey, WHEN_KEY, type Period } from "./when";
import { writeInOrder, writeKey } from "./write";

export { writeKey };

/** Key of the "No <prop>" column and lane (closed values are keyed by uuid, which is never this). */
export const NO_VALUE = "none";

export type KanbanSort = "due" | "priority" | "title";

/** A column or a lane: one closed value of a property, or "No <prop>". */
export interface KanbanSlot {
  /** The value's uuid, or `NO_VALUE`. */
  key: string;
  prop: { ident: string; title: string };
  /** Null for "No <prop>". */
  value: ClosedValue | null;
  title: string;
  /** Cards in this column (all lanes) or lane (all columns). */
  count: number;
  /** The value counts as done under the view's done values (always false for "No <prop>"). */
  done: boolean;
  /** A card can be moved here (N67: false for When's Overdue and Later, which have no day to write). */
  drop: boolean;
}

export interface KanbanCard {
  uuid: string;
  /** Display title (inline refs resolved). */
  title: string;
  cat: number;
  done: boolean;
  late: boolean;
  /** The resolved span end; null when undated. */
  due: LocalDate | null;
  /** "ends 23 Oct", "8 Oct", "ends 8 Oct, 2 days late", "no date". */
  when: string;
  progress: Rollup;
  /** Values of the tag's other choice properties (not the column, lane or priority property), in property order. */
  meta: string[];
  /** The same values with the property each belongs to (N42): what the card shows, the name being its tooltip. */
  fields: { title: string; text: string }[];
  /** "#Tag" of the view tag the node belongs to (N38), only in a view of two or more tags; null otherwise. */
  tag: string | null;
  /** The node's Priority value (`key` = last ident segment for built-ins, else the lower-case title). */
  priority: { title: string; key: string } | null;
  /** Its move is being written: shown in the target, not draggable. */
  pending: boolean;
  /** It cannot change column (N67: by When, a span derived from tasks or a node with no Start or End mapped). */
  fixed: boolean;
  /** Accessible name. */
  label: string;
}

export interface KanbanCell {
  column: KanbanSlot;
  /** Null when the board has no swimlanes. */
  lane: KanbanSlot | null;
  cards: KanbanCard[];
}

export interface KanbanLayout {
  /** The shown columns. */
  columns: KanbanSlot[];
  /** Every column of the property in order, hidden ones included (the same objects as in `columns` for shown ones). */
  allColumns: KanbanSlot[];
  /** Empty without swimlanes. */
  lanes: KanbanSlot[];
  /** One row per lane (a single row with `lane: null` without swimlanes), each with one cell per column. */
  rows: { lane: KanbanSlot | null; cells: KanbanCell[] }[];
  sort: KanbanSort;
  /** Lanes by tag (N14, `tagLaneProp`): a card cannot change lanes; drops across lanes are refused. */
  lanesReadOnly: boolean;
  /** Done cards left out (N67: columns by When; 0 otherwise). */
  doneHidden: number;
}

export interface KanbanInput {
  items: ViewItem[];
  columnProp: ChoiceProp;
  laneProp: ChoiceProp | null;
  sort: KanbanSort;
  today: string;
  /** The tag's choice properties (card meta, priority, done). */
  choiceProps: ChoiceProp[];
  /** The view's done override: closed-value uuids by choice property ident. */
  doneValues: Record<string, string[]>;
  /** Titles of the loaded nodes by uuid (`titlesByUuid`). */
  titles: ReadonlyMap<string, string>;
  /** Uuids of the nodes whose move is being written. */
  pending: ReadonlySet<string>;
  /** Keys of the columns not shown (value uuids, `NO_VALUE`); unknown keys are ignored. */
  hidden: readonly string[];
  /** N84 (the in-page block, read-only): leave out the columns and lanes no card is in, unless every one is empty. */
  hideEmpty?: boolean;
  /** "#Title" by tag ident, given for a view of two or more tags: cards then name their tag (N38). */
  tagTitles?: ReadonlyMap<string, string>;
  /** Idents of the choice properties whose value a card leaves out (N38). */
  hiddenFields?: readonly string[];
  /** The fields to show on a card, by the node's view tag ident (N42); absent = the shared choice values less `hiddenFields`. */
  cardFields?: ReadonlyMap<string, FieldProp[]>;
  /**
   * Columns by When (N67; `columnProp` = `whenColumnProp(periods)`): cards by the period of their span's end, done ones
   * left out and counted; `fixed` = the cards that cannot change column.
   */
  when?: { periods: Period[]; fixed: (item: ViewItem) => boolean };
}

/**
 * One property write of a move. `node` is the node's display title (for error messages); `previous` is the value the
 * card had before (null = none), what a failed move puts back.
 */
export type PropertyWrite = { uuid: string; node: string; prop: { ident: string; title: string }; previous: ClosedValue | null } & (
  | { kind: "set"; value: ClosedValue }
  | { kind: "remove" }
);

export { priorityProp } from "./fields"; // lives there so `fields.ts` does not import this file (N42)

/**
 * The Tag pseudo-property as a swimlane property (N14, `TAG_KEY`): one lane per tag of the view in selection order, keyed
 * by tag ident (a "value" here is a tag: `uuid` = its ident, `id` = its entity id). Every node has a tag, so there is no
 * "No Tag" lane, and the lanes are read-only: a move never changes a node's tag (`moveDescriptor`).
 */
export const tagLaneProp = (tags: TagInfo[]): ChoiceProp => ({
  id: 0, ident: TAG_KEY, title: "Tag",
  values: tags.map((t) => ({ id: t.id, uuid: t.ident, title: `#${t.title}`, ident: null, order: "", checkbox: null, canceled: false })),
});

function slots(prop: ChoiceProp, doneValues: Record<string, string[]>): KanbanSlot[] {
  const ref = { ident: prop.ident, title: prop.title };
  if (prop.ident === TAG_KEY) return prop.values.map((v) => ({ key: v.uuid, prop: ref, value: v, title: v.title, count: 0, done: false, drop: true }));
  if (prop.ident === WHEN_KEY) {
    return [
      ...prop.values.map((v) => ({ key: v.uuid, prop: ref, value: v, title: v.title, count: 0, done: false, drop: v.uuid !== "overdue" && v.uuid !== "later" })),
      { key: NO_VALUE, prop: ref, value: null, title: "No date", count: 0, done: false, drop: true },
    ];
  }
  return [
    ...prop.values.map((v) => ({ key: v.uuid, prop: ref, value: v, title: v.title, count: 0, done: isDone(v, doneValues[prop.ident]), drop: true })),
    { key: NO_VALUE, prop: ref, value: null, title: `No ${prop.title}`, count: 0, done: false, drop: true },
  ];
}

const keyOf = (item: ViewItem, prop: ChoiceProp, periods: Period[] | undefined) =>
  prop.ident === TAG_KEY ? item.node.tag
    : prop.ident === WHEN_KEY ? periodKey(periods ?? [], item.span.end?.day ?? null)
      : item.node.choices[prop.ident]?.uuid ?? NO_VALUE;

export function layoutKanban(input: KanbanInput): KanbanLayout {
  const { columnProp, laneProp, today } = input;
  const priority = priorityProp(input);
  const allColumns = slots(columnProp, input.doneValues);
  const shown = allColumns.filter((c) => !input.hidden.includes(c.key));
  const columns = shown.length ? shown : allColumns;
  const lanes = laneProp ? slots(laneProp, input.doneValues) : [];
  const rank = (c: KanbanCard) => (c.priority && priority ? priority.values.findIndex((v) => v.title === c.priority!.title) : -1);
  const byDue = (a: KanbanCard, b: KanbanCard) => (a.due ? (b.due ? compareDates(a.due, b.due) : -1) : b.due ? 1 : 0);
  const byTitle = (a: KanbanCard, b: KanbanCard) => a.title.localeCompare(b.title);
  const order = {
    due: (a: KanbanCard, b: KanbanCard) => byDue(a, b) || byTitle(a, b),
    priority: (a: KanbanCard, b: KanbanCard) => rank(b) - rank(a) || byDue(a, b) || byTitle(a, b),
    title: (a: KanbanCard, b: KanbanCard) => byTitle(a, b) || byDue(a, b),
  }[input.sort];

  const toCard = (item: ViewItem): KanbanCard => {
    const { node, span, progress } = item;
    const title = displayTitle(node.title, input.titles);
    const done = isNodeDone(node, input.doneValues);
    const due = span.end;
    const late = !done && !!due && due.day < today;
    const point = !!span.start && !!due && span.start.day === due.day && span.start.time === due.time;
    const when = !due ? "no date" : `${point ? "" : "ends "}${withoutMidnight(formatDate(due))}${late ? `, ${dayCount(daysBetween(due.day, today))} late` : ""}`;
    const own = new Set([columnProp.ident, laneProp?.ident, priority?.ident, ...(input.hiddenFields ?? [])]);
    const chosen = input.cardFields?.get(node.tag);
    const fields = chosen
      ? chosen.flatMap((f) => {
        const texts = fieldTexts(f, node);
        return texts.length ? [{ title: f.title, text: texts.join(", ") }] : []; // several values: one entry (N42)
      })
      : input.choiceProps.filter((p) => !own.has(p.ident)).flatMap((p) => (node.choices[p.ident] ? [{ title: p.title, text: node.choices[p.ident].title }] : []));
    const meta = fields.map((f) => f.text);
    const pv = priority ? node.choices[priority.ident] : undefined;
    const pri = pv ? { title: pv.title, key: pv.ident ? pv.ident.split(".").pop()! : pv.title.trim().toLowerCase() } : null;
    const tag = input.tagTitles?.get(node.tag) ?? null;
    const label = [title, tag, when, progress.total ? `${progress.done} of ${progress.total} tasks done` : "", pri && `${pri.title} priority`, ...meta, done && "done"]
      .filter(Boolean).join(", ");
    return { uuid: node.uuid, title, cat: categoryOf(node.uuid), done, late, due, when, progress, meta, fields, tag, priority: pri, pending: input.pending.has(node.uuid),
      fixed: !!input.when?.fixed(item), label };
  };

  const rows = (laneProp ? lanes : [null]).map((lane) => ({ lane, cells: columns.map((column): KanbanCell => ({ column, lane, cards: [] })) }));
  let doneHidden = 0;
  for (const item of input.items) {
    if (input.when && isNodeDone(item.node, input.doneValues)) {
      doneHidden++;
      continue;
    }
    const ci = columns.findIndex((c) => c.key === keyOf(item, columnProp, input.when?.periods));
    if (ci < 0) continue; // a hidden column
    const li = laneProp ? lanes.findIndex((l) => l.key === keyOf(item, laneProp, input.when?.periods)) : 0;
    rows[li].cells[ci].cards.push(toCard(item));
    columns[ci].count++;
    if (laneProp) lanes[li].count++;
  }
  // N74: by When, the piles (Overdue, No date) list the newest first, whatever the Sort; the Sort breaks ties.
  const created = new Map(input.items.map((i) => [i.node.uuid, i.node.created]));
  const newest = (a: KanbanCard, b: KanbanCard) => byNewest(created.get(a.uuid), created.get(b.uuid)) || order(a, b);
  for (const r of rows) for (const c of r.cells) c.cards.sort(input.when && (c.column.key === "overdue" || c.column.key === NO_VALUE) ? newest : order);
  const layout = { columns, allColumns, lanes, rows, sort: input.sort, lanesReadOnly: laneProp?.ident === TAG_KEY, doneHidden };
  return input.hideEmpty ? withoutEmpty(layout) : layout;
}

/** N84: the layout without the columns and lanes no card is in (unchanged when every column is empty). */
function withoutEmpty(l: KanbanLayout): KanbanLayout {
  const keep = l.columns.map((c) => c.count > 0);
  if (!keep.some(Boolean)) return l;
  const rows = l.rows.filter((r) => !r.lane || r.lane.count > 0).map((r) => ({ ...r, cells: r.cells.filter((_, i) => keep[i]) }));
  return { ...l, columns: l.columns.filter((_, i) => keep[i]), lanes: l.lanes.filter((x) => x.count > 0), rows };
}

/** The cell at column `column` and lane `lane` (null without swimlanes); throws when there is none. */
export function findCell(layout: KanbanLayout, column: string, lane: string | null): KanbanCell {
  const row = layout.rows.find((r) => (r.lane?.key ?? null) === lane);
  const cell = row?.cells.find((c) => c.column.key === column);
  if (!cell) throw new Error(`No Kanban cell for column ${column}${lane === null ? "" : ` and lane ${lane}`}`);
  return cell;
}

/** The card with `uuid` and the cell it is in; throws when it is not on the board. */
export function cardCell(layout: KanbanLayout, uuid: string): { card: KanbanCard; cell: KanbanCell } {
  for (const r of layout.rows) {
    for (const cell of r.cells) {
      const card = cell.cards.find((c) => c.uuid === uuid);
      if (card) return { card, cell };
    }
  }
  throw new Error(`No Kanban card ${uuid}`);
}

/**
 * The column `column` (shown or hidden) and the lane `lane` (null without swimlanes) a move goes to: what
 * `moveDescriptor` needs. Throws when the board has no such column or lane.
 */
export function moveTarget(layout: KanbanLayout, column: string, lane: string | null): Pick<KanbanCell, "column" | "lane"> {
  const col = layout.allColumns.find((c) => c.key === column);
  if (!col) throw new Error(`No Kanban column ${column}`);
  if (lane === null) return { column: col, lane: null };
  const ln = layout.lanes.find((l) => l.key === lane);
  if (!ln) throw new Error(`No Kanban lane ${lane}`);
  return { column: col, lane: ln };
}

const write = (card: KanbanCard, from: KanbanSlot, slot: KanbanSlot): PropertyWrite =>
  slot.value
    ? { kind: "set", uuid: card.uuid, node: card.title, prop: slot.prop, value: slot.value, previous: from.value }
    : { kind: "remove", uuid: card.uuid, node: card.title, prop: slot.prop, previous: from.value };

/**
 * The writes that move `card` from `from` to `to`: the column property when it changes, then the lane property when it
 * does. Throws for a move to another Tag lane (N14): lanes by tag are read-only.
 */
export function moveDescriptor(card: KanbanCard, from: KanbanCell, to: Pick<KanbanCell, "column" | "lane">): PropertyWrite[] {
  const writes: PropertyWrite[] = [];
  const laneMove = !!from.lane && !!to.lane && from.lane.key !== to.lane.key;
  if (laneMove && from.lane!.prop.ident === TAG_KEY) throw new Error(`"${card.title}" keeps its tag: Tag swimlanes are read-only.`);
  if (from.column.key !== to.column.key) writes.push(write(card, from.column, to.column));
  if (laneMove) writes.push(write(card, from.lane!, to.lane!));
  return writes;
}

/** A copy of `node` with `writes` applied: where the card shows while its move is written. */
export function movedNode(node: PlannerNode, writes: PropertyWrite[]): PlannerNode {
  const choices = { ...node.choices };
  for (const w of writes) {
    if (w.kind === "set") choices[w.prop.ident] = w.value;
    else delete choices[w.prop.ident];
  }
  return { ...node, choices };
}

/** One write and its read-back; throws (without advice on the board) when the graph does not hold it. */
async function writeOne(deps: KanbanWriteDeps, w: PropertyWrite): Promise<void> {
  const key = writeKey(w.prop.ident);
  if (w.kind === "set") await deps.upsertBlockProperty(w.uuid, key, w.value.id);
  else await deps.removeBlockProperty(w.uuid, key);
  const read = await deps.readChoice(w.uuid, w.prop.ident);
  // No value = the attribute is gone (user properties) or points at the empty placeholder (built-in Status, seen live).
  const stored = read === null || isEmptyPlaceholder(read) ? null : read.id;
  if (w.kind === "set" && stored !== w.value.id) throw new Error(`${w.prop.title} of "${w.node}" was not saved as ${w.value.title} (read back differs).`);
  if (w.kind === "remove" && stored !== null) throw new Error(`${w.prop.title} of "${w.node}" was not removed (read back still has a value).`);
}

/** The write that puts `w`'s property back to the value it had before. */
const undo = (w: PropertyWrite): PropertyWrite =>
  w.previous ? { ...w, kind: "set", value: w.previous } : { kind: "remove", uuid: w.uuid, node: w.node, prop: w.prop, previous: null };

/**
 * Writes a move in order, reading each property back; throws on the first write the graph does not hold. When a later
 * write fails after an earlier one worked (a cross-column and cross-lane move), the earlier ones are put back to their
 * previous values, each read back (T14), and the error says whether that worked.
 */
export const writeMove = (deps: KanbanWriteDeps, writes: PropertyWrite[]): Promise<void> =>
  writeInOrder(writes, (w) => writeOne(deps, w), undo, (w) => w.previous?.title ?? "no value",
    { shows: "The board shows what the graph holds.", unmoved: "the card has not moved" });
