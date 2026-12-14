// Pure data shaping for Memory's home overview, search and topic views.
// No React, no DOM: everything here is testable in Node.

const fold = (text) => String(text || '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();

const tokens = (text) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export const SEARCH_LIMIT = 40;

/**
 * Rank notes against a free-text query. Every query word must match
 * somewhere (title, tags or summary); title and whole-word hits rank higher,
 * and reads only break ties so the notes chats rely on surface first.
 */
export function searchMemories(nodes = [], query = '', { limit = SEARCH_LIMIT, readsOf = (n) => n.access_count || 0 } = {}) {
  const words = tokens(query);
  if (!words.length) return [];
  const results = [];
  for (const node of nodes) {
    const title = fold(node.title || node.id);
    const titleWords = tokens(node.title || node.id);
    const tags = (Array.isArray(node.tags) ? node.tags : []).map(fold);
    const summary = fold(node.description);
    let score = 0;
    let matchedAll = true;
    for (const word of words) {
      let best = 0;
      if (titleWords.includes(word)) best = 12;
      else if (titleWords.some((t) => t.startsWith(word))) best = 8;
      else if (title.includes(word)) best = 5;
      if (tags.some((t) => t === word || t.startsWith(word))) best = Math.max(best, 6);
      if (!best && summary.includes(word)) best = 2;
      if (!best) { matchedAll = false; break; }
      score += best;
    }
    if (!matchedAll) continue;
    if (title.includes(fold(query).trim())) score += 6;
    if (node.type === 'moc') score += 3;
    results.push({ node, score, reads: readsOf(node) });
  }
  results.sort((a, b) => b.score - a.score || b.reads - a.reads
    || String(a.node.title).localeCompare(String(b.node.title)));
  return results.slice(0, limit).map((r) => r.node);
}

/**
 * Topics are the map-of-content hubs. Each lists the notes filed under it
 * (any of a note's topics counts), ordered by how often chats read them.
 */
export function buildTopics(nodes = [], { readsOf = (n) => n.access_count || 0 } = {}) {
  const hubs = nodes.filter((n) => n.type === 'moc');
  const members = new Map(hubs.map((h) => [h.id, []]));
  for (const node of nodes) {
    if (node.type === 'moc') continue;
    for (const slug of Array.isArray(node.mocs) ? node.mocs : []) {
      members.get(slug)?.push(node);
    }
  }
  return hubs
    .map((hub) => {
      const list = (members.get(hub.id) || []).sort((a, b) => readsOf(b) - readsOf(a));
      const reads = list.reduce((sum, n) => sum + readsOf(n), 0);
      const latest = list.reduce((max, n) => (n.updated && n.updated > max ? n.updated : max), hub.updated || '');
      return { id: hub.id, hub, title: hub.title || hub.id, notes: list, count: list.length, reads, latest };
    })
    // Index-like hubs with no filed notes (e.g. the home index) stay out of the grid.
    .filter((topic) => topic.count > 0)
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

export function recentMemories(nodes = [], limit = 6) {
  return nodes
    .filter((n) => n.type !== 'moc' && n.updated && Number.isFinite(Date.parse(n.updated)))
    .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
    .slice(0, limit);
}

export function mostReadMemories(nodes = [], limit = 5, readsOf = (n) => n.access_count || 0) {
  return nodes
    .filter((n) => n.type !== 'moc' && readsOf(n) > 0)
    .sort((a, b) => readsOf(b) - readsOf(a))
    .slice(0, limit);
}

// Notes directly linked to `id`, strongest (most read) first.
export function relatedMemories(graph, id, limit = 8, readsOf = (n) => n.access_count || 0) {
  if (!graph || !id) return [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  for (const edge of graph.edges || []) {
    const s = typeof edge.source === 'object' ? edge.source.id : edge.source;
    const t = typeof edge.target === 'object' ? edge.target.id : edge.target;
    if (s === id && t !== id) seen.add(t);
    else if (t === id && s !== id) seen.add(s);
  }
  return [...seen]
    .map((other) => byId.get(other))
    .filter((n) => n && n.type !== 'moc')
    .sort((a, b) => readsOf(b) - readsOf(a))
    .slice(0, limit);
}

// True when every background model the run tried was unavailable.
export function noModelAvailable(run) {
  const agents = Array.isArray(run?.attempted_agents) ? run.attempted_agents : [];
  return agents.length > 0 && agents.every((a) => a.skipped_reason === 'provider_unavailable');
}

/**
 * Plain-language reason a nightly run did not finish, from run-status.json.
 * Returns null when the run finished normally.
 */
export function runProblem(run) {
  if (!run || !['failed', 'degraded', 'abandoned'].includes(run.status)) return null;
  if (noModelAvailable(run)) {
    return 'No background model was available, so Memory couldn’t review new chats. It tries again at the next scheduled run.';
  }
  if (run.chat_input_starved) return 'There were no new chats to learn from.';
  if (typeof run.error === 'string' && run.error.trim()) return run.error.trim().slice(0, 200);
  return 'The run stopped before finishing. It tries again at the next scheduled run.';
}
