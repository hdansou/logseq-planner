// Display titles: a block title stores an inline ref as `[[<uuid>]]`; views show the referenced node's title instead.
// Pure: no DOM, no SDK. Every view renders titles through `displayTitle`.

/** Shown for a ref to a node that is not loaded: never the raw uuid. */
export const LINK_PLACEHOLDER = "(link)";

const REF = /\[\[([^\[\]]+)\]\]/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lookup of titles by (lower-case) uuid, built once per load from the loaded nodes. */
export const titlesByUuid = (nodes: { uuid: string; title: string }[]): ReadonlyMap<string, string> =>
  new Map(nodes.map((n) => [n.uuid.toLowerCase(), n.title]));

/** `title` with every `[[uuid]]` replaced by that node's title (placeholder when unknown) and other `[[text]]` unbracketed. */
export const displayTitle = (title: string, titles: ReadonlyMap<string, string>): string =>
  title.replace(REF, (_, inner: string) => (UUID.test(inner) ? titles.get(inner.toLowerCase()) ?? LINK_PLACEHOLDER : inner));

/** Every uuid an inline `[[uuid]]` ref in `titles` points at, once each, lower-cased, in first-seen order. */
export function refUuids(titles: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const title of titles) {
    for (const [, inner] of title.matchAll(REF)) if (UUID.test(inner)) out.add(inner.toLowerCase());
  }
  return [...out];
}

/** What a removed ref leaves next to it and goes with it ("Launch – [[Atlas]]", "[[Atlas]]: kickoff"). */
const SEPARATOR = /[\s:,;–—-]/;

/**
 * N84 / N86: `title` without a ref to the node `uuid` (`[[uuid]]` or `#[[uuid]]`, any case) at its start or its end,
 * with the separators that leave; a ref inside the sentence stays ("About: [[Atlas]]?"), so the title keeps its meaning.
 * A block in context drops its own page this way: every card there links it. Unchanged when nothing else is left.
 * Scans by hand, linear in the title's length.
 */
export function withoutRef(title: string, uuid: string): string {
  const ref = `[[${uuid.toLowerCase()}]]`;
  const at = (i: number) => title.slice(i, i + ref.length).toLowerCase() === ref;
  let start = 0;
  let end = title.length;
  let i = start;
  while (i < end && /\s/.test(title[i])) i++;
  if (title[i] === "#") i++;
  if (at(i)) {
    start = i + ref.length;
    while (start < end && SEPARATOR.test(title[start])) start++;
  }
  let j = end;
  while (j > start && /\s/.test(title[j - 1])) j--;
  if (j - ref.length >= start && at(j - ref.length)) {
    end = j - ref.length;
    if (end > start && title[end - 1] === "#") end--;
    while (end > start && SEPARATOR.test(title[end - 1])) end--;
  }
  const out = title.slice(start, end);
  return out && (start > 0 || end < title.length) && out.trim() ? out.trim() : title;
}
