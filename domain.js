import { WIKILINK_RE } from './constants.js'

export function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

// A short capture may have the same sentence in all three fields. Compare
// complete plain values only: never strip markup, links or partial matches.
export function readerSections(title, description, markdown) {
  const name = String(title || '').trim();
  const body = String(markdown || '').trim();
  const summary = String(description || '').trim();
  return {
    summary: summary !== name && summary !== body ? summary : '',
    showBody: body !== name || /[`*_[<>]/.test(body),
  };
}

// Strip a leading YAML frontmatter block (between the first two '---' lines).
export function stripFrontmatter(md) {
  if (!md) return '';
  const m = md.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  return m ? md.slice(m[0].length) : md;
}

// Pull a few useful fields out of frontmatter for the panel header.
export function parseFrontmatter(md) {
  const out = {};
  if (!md) return out;
  const m = md.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) out[kv[1].toLowerCase()] = kv[2].trim();
  }
  return out;
}

export function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

export function parseDailyCronTime(cron) {
  if (typeof cron !== 'string') return null;
  const parts = cron.trim().split(/\s+/);
  if (parts.length < 5) return null;
  const [minuteRaw, hourRaw, day, month, weekday] = parts;
  if (day !== '*' || month !== '*' || weekday !== '*') return null;
  if (!/^\d{1,2}$/.test(minuteRaw) || !/^\d{1,2}$/.test(hourRaw)) return null;
  const minute = Number(minuteRaw);
  const hour = Number(hourRaw);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function timeToDailyCron(value) {
  if (typeof value !== 'string') return null;
  const m = value.match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  return `${minute} ${hour} * * *`;
}

const MEMORY_NOTE_INTENT_RE = /^note:([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;

export function memoryNoteIntent(value) {
  if (typeof value !== 'string') return null;
  return MEMORY_NOTE_INTENT_RE.exec(value.trim())?.[1] || null;
}

export const MEMORY_VIEWS = ['graph', 'home', 'list', 'activity'];
export const SETTINGS_SECTIONS = ['schedule', 'agents'];

// The shell hands a fresh frame the last location this app reported. It may
// be any JSON, so keep only a known view and settings section; anything else
// falls back to the graph with Settings closed. Form values never live here.
export function memoryLocation(value) {
  const saved = value && typeof value === 'object' ? value : {};
  return {
    view: MEMORY_VIEWS.includes(saved.view) ? saved.view : 'graph',
    settings: SETTINGS_SECTIONS.includes(saved.settings) ? saved.settings : null,
  };
}

// usage.json is cumulative and may be fresher than the immutable graph. A
// cached ledger can also be older, so the displayed value is the greater valid
// count rather than whichever source happened to arrive last.
export function effectiveReadCount(node = {}, usage = {}) {
  const counts = usage && typeof usage === 'object' && !Array.isArray(usage)
    ? usage
    : {};
  const live = counts[node.id];
  const published = node.access_count;
  const publishedCount = Number.isInteger(published) && published >= 0 ? published : 0;
  return Number.isInteger(live) && live >= 0
    ? Math.max(live, publishedCount)
    : publishedCount;
}

export function buildTitleMap(nodes = []) {
  const map = {};
  for (const n of nodes || []) {
    if (!n || !n.id) continue;
    map[n.id] = n.title || n.id;
  }
  return map;
}

export function renderWikiLinks(md, nodes = []) {
  if (!md) return '';
  const titles = buildTitleMap(nodes);
  return String(md).replace(WIKILINK_RE, (_, rawSlug, rawAlias) => {
    const slug = String(rawSlug || '').trim();
    if (!slug) return _;
    const label = String(rawAlias || '').trim() || titles[slug] || slug;
    return `[${escapeMarkdownLinkText(label)}](#memory-node-${encodeURIComponent(slug)})`;
  });
}

export function stepBackThroughNodeVisits(visits = [], nodesById = new Map()) {
  if (!Array.isArray(visits) || typeof nodesById?.get !== 'function') {
    return { visit: null, node: null, remaining: [] };
  }
  for (let index = visits.length - 1; index >= 0; index -= 1) {
    const visit = visits[index];
    const node = nodesById.get(visit?.id);
    if (node) {
      return { visit, node, remaining: visits.slice(0, index) };
    }
  }
  return { visit: null, node: null, remaining: [] };
}

// A short, human relative-time from an ISO-ish frontmatter date string.
export function relDate(s) {
  if (!s || s === 'null') return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return days + 'd ago';
  if (days < 365) return Math.floor(days / 30) + 'mo ago';
  return Math.floor(days / 365) + 'y ago';
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeMarkdownLinkText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/]/g, '\\]');
}

// Note paths come from agent-written graph.json. Reject traversal, absolute
// paths, query/fragment smuggling, and non-markdown targets, and encode each
// segment so the fetch URL can't be reshaped by the path contents.
export function safeMemoryPath(path) {
  if (typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\')) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;
  const parts = trimmed.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  if (!parts[parts.length - 1].endsWith('.md')) return null;
  return parts.map((part) => encodeURIComponent(part)).join('/');
}

// DOMPurify policy for memory notes: on top of the html profile, forbid every
// network-bearing tag and attribute (the prod CSP blocks remote img/connect,
// but form-action is NOT covered by default-src and test instances run without
// the Caddy CSP entirely — so the app forbids these itself). href is the one
// URL attribute left allowed, because wikilink anchors need it;
// restrictNoteHtml then drops every href that isn't a #memory-node- fragment.
export const MEMORY_SANITIZE_OPTIONS = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['img', 'picture', 'source', 'video', 'audio', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
  FORBID_ATTR: ['src', 'srcset', 'xlink:href', 'formaction'],
};

// Markdown-level twin of the sanitize policy: plain links keep their label
// but lose the URL, images collapse to their alt text. Wikilink syntax
// ([[slug]] / [[slug|alias]]) never matches either pattern, so running this
// before renderWikiLinks leaves wikilinks intact.
export function neutralizeMemoryMarkdown(md) {
  return (md || '')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt) => ` ${alt || 'image'} `)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
}

// Post-sanitize pass over already-DOMPurify-clean HTML: strip every anchor
// href except the #memory-node- fragments renderWikiLinks generates. Removal
// only — it cannot introduce markup the sanitizer didn't already allow.
export function restrictNoteHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  for (const a of tpl.content.querySelectorAll('a[href]')) {
    if (!a.getAttribute('href').startsWith('#memory-node-')) a.removeAttribute('href');
  }
  return tpl.innerHTML;
}

// Parse a CSS color string to [r,g,b]. Handles #rgb, #rrggbb, and rgb()/rgba().
export function parseRGB(c) {
  if (!c) return null;
  const s = c.trim();
  let m = s.match(/^#?([0-9a-fA-F]{3})$/);
  if (m) {
    const h = m[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  m = s.match(/^#?([0-9a-fA-F]{6})$/);
  if (m) {
    const i = parseInt(m[1], 16);
    return [(i >> 16) & 255, (i >> 8) & 255, i & 255];
  }
  m = s.match(/rgba?\(\s*([0-9.]+)[, ]+([0-9.]+)[, ]+([0-9.]+)/);
  if (m) return [+m[1], +m[2], +m[3]];
  return null;
}
