// Memory — thin app shell. The module tree is declared in mobius.json's
// source_files; the multi-file installer fetches each path and Rolldown bundles
// from this entry, resolving the relative imports below at compile time.
//
//   constants.js  — shared storage URLs, palette, and style table
//   theme.js      — the single app stylesheet (CSS)
//   domain.js     — pure + DOM-level graph, markdown, sanitization, and formatting helpers; no React/network
//   storage.js    — shared-memory read-through cache and subscribe store
//   graph/render.jsx — dependency-free SVG renderer, layout, and interaction math
//   ui/*.jsx      — one React component per file
//
// Only App lives here: it owns top-level graph/note state, persistence wiring,
// shell navigation state, and mounts the graph, list, and note-panel UI.
import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { ArrowLeft, ChevronDown, Home, Pulse, SettingsCog, X } from '@openai/apps-sdk-ui/components/Icon'
import { NOTE_BASE, PALETTE, S } from './constants.js'
import { CSS } from './theme.js'
import { makeSharedMemoryStore } from './storage.js'
import { migrateAgentModels } from './model-selection.mjs'
import {
  MEMORY_SANITIZE_OPTIONS,
  buildLocalGraphData,
  cssVar,
  effectiveReadCount,
  escapeHtml,
  memoryLocation,
  memoryNoteIntent,
  neutralizeMemoryMarkdown,
  nodeRadius,
  parseDailyCronTime,
  parseFrontmatter,
  relDate,
  renderWikiLinks,
  restrictNoteHtml,
  safeMemoryPath,
  stepBackThroughNodeVisits,
  stripFrontmatter,
  timeToDailyCron,
} from './domain.js'
import { MemoryGraphRenderer, preloadGraphLayoutCache } from './graph/render.jsx'
import { MemoryList, sortMemoryNodes } from './ui/MemoryList.jsx'
import { HomeView } from './ui/HomeView.jsx'
import { Picker } from './ui/Picker.jsx'
import { buildTopics, relatedMemories } from './ui/overview.js'
import { EmptyConstellation } from './ui/EmptyConstellation.jsx'
import { GraphGlyph } from './ui/GraphGlyph.jsx'
import { ListGlyph } from './ui/ListGlyph.jsx'
import { ChatGlyph } from './ui/ChatGlyph.jsx'
import { TextGlyph } from './ui/TextGlyph.jsx'
import { NetworkGlyph } from './ui/NetworkGlyph.jsx'
import { ModelPicker } from './ui/ModelPicker.jsx'
import { ActivityView } from './ui/ActivityView.jsx'
import { BackgroundAgentList } from './ui/BackgroundAgentList.jsx'
import { SupportingChats } from './ui/SupportingChats.jsx'
import { agentSlotLabel, canReorderAgentSlots, reorderAgentSlots } from './ui/backgroundAgentOrder.js'

export { makeSharedMemoryStore } from './storage.js'

const HOURS_24 = Array.from({ length: 24 }, (_, value) => String(value).padStart(2, '0'))
const MINUTES_60 = Array.from({ length: 60 }, (_, value) => String(value).padStart(2, '0'))
const HOUR_OPTIONS = HOURS_24.map((v) => ({ value: v, label: v }))
const MINUTE_OPTIONS = MINUTES_60.map((v) => ({ value: v, label: v }))

function Time24Field({ value, onChange }) {
  const [hour = '00', minute = '00'] = String(value || '').split(':')
  return (
    <div className="mg-time24" role="group" aria-labelledby="mg-run-time-label">
      <Picker value={hour} options={HOUR_OPTIONS} label="Hour, 24-hour clock" onChange={(next) => onChange(`${next}:${minute}`)} />
      <span aria-hidden="true">:</span>
      <Picker value={minute} options={MINUTE_OPTIONS} label="Minute" onChange={(next) => onChange(`${hour}:${next}`)} />
    </div>
  )
}

export {
  MEMORY_SANITIZE_OPTIONS,
  buildLocalGraphData,
  effectiveReadCount,
  memoryLocation,
  memoryNoteIntent,
  neutralizeMemoryMarkdown,
  nodeRadius,
  parseDailyCronTime,
  renderWikiLinks,
  safeMemoryPath,
  shouldShowScreenLabel,
  stepBackThroughNodeVisits,
  timeToDailyCron,
} from './domain.js'
export { sortMemoryNodes } from './ui/MemoryList.jsx'
export {
  computeRendererFitTransform,
  layoutRendererGraphData,
  normalizeRendererGraphData,
} from './graph/render.jsx'

const AGENT_PROVIDER_META = [
  { key: 'claude', label: 'Claude Code' },
  { key: 'codex', label: 'OpenAI Codex' },
];

const COMMIT_RE = /^[0-9a-f]{40}$/;
const NODE_VISIT_HISTORY_LIMIT = 50;

export function buildAgentGroups(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const groups = [];
  for (const meta of AGENT_PROVIDER_META) {
    const rows = Array.isArray(payload[meta.key]) ? payload[meta.key] : null;
    if (!rows || rows.length === 0) continue;
    const seen = new Set();
    const models = [];
    for (const row of rows) {
      if (!row || typeof row.id !== 'string') continue;
      const id = row.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id;
      models.push({ id, name });
    }
    if (!models.length) continue;
    groups.push({
      key: meta.key,
      label: meta.label,
      models,
    });
  }
  return groups;
}

function isKnownAgentProvider(provider) {
  return AGENT_PROVIDER_META.some((meta) => meta.key === provider);
}

export default function App({ appId, token }) {
  // A fresh frame reopens the view, and Settings section, last shown here.
  const nav = window.mobius?.nav;
  const [startLocation] = useState(() => memoryLocation(
    typeof nav?.setLocation === 'function' ? nav.location : null,
  ));
  const [graph, setGraph] = useState(null);
  const [usageCounts, setUsageCounts] = useState({});
  const [revision, setRevision] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ready | empty | error
  const [errMsg, setErrMsg] = useState('');
  const [view, setView] = useState(startLocation.view); // graph | home | list | activity
  // The gesture hint teaches the graph once; the first touch retires it.
  const [graphTouched, setGraphTouched] = useState(false);
  const [selected, setSelected] = useState(null); // node object
  const [nodeVisitHistory, setNodeVisitHistory] = useState([]);
  const [pendingIntentId, setPendingIntentId] = useState(null);
  // A note reached from a Memory recall card is the destination itself, not a
  // modal drill-down from the graph. Keep that presentation separate from the
  // ordinary graph/list drawer so each entry path preserves its own context.
  const [detailPresentation, setDetailPresentation] = useState('overlay'); // overlay | direct
  const [intentError, setIntentError] = useState('');
  const [noteState, setNoteState] = useState({ status: 'idle', md: '', fm: {}, revalidating: false });
  const [hoverId, setHoverId] = useState(null);
  // A topic the reader asked to see on the graph: its members stay
  // highlighted until they clear it or click empty space.
  const [topicFocus, setTopicFocus] = useState({ id: null, ids: null, nonce: 0 });
  const [sortKey, setSortKey] = useState('access_count');
  const [legendOpen, setLegendOpen] = useState(() => (
    typeof window === 'undefined' || window.matchMedia('(min-width: 720px)').matches
  ));
  const [settingsOpen, setSettingsOpen] = useState(startLocation.settings !== null);
  const [settingsSection, setSettingsSection] = useState(startLocation.settings || 'schedule');
  const [scheduleStatus, setScheduleStatus] = useState('idle'); // idle | loading | ready | error
  const [scheduleCron, setScheduleCron] = useState('30 5 * * *');
  const [scheduleTime, setScheduleTime] = useState('05:30');
  // 'server' means the schedule is owned in the server's own timezone (the
  // default); otherwise an IANA zone name. The scheduler stores the zone
  // durably and converts to its own clock — the app never does offset math.
  const [scheduleTz, setScheduleTz] = useState('server');
  const [serverTzName, setServerTzName] = useState('UTC');
  // Older backends don't accept timezone-owned schedules; the picker only
  // renders when the schedule data declares support.
  const [scheduleTzSupported, setScheduleTzSupported] = useState(false);
  const [scheduleCustom, setScheduleCustom] = useState(false);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleMessage, setScheduleMessage] = useState('');
  const [agentStatus, setAgentStatus] = useState('idle'); // idle | loading | ready | error
  const [settingsStatus, setSettingsStatus] = useState('idle'); // shared settings document
  const [agentGroups, setAgentGroups] = useState(null);
  const [settingsAgentDefaults, setSettingsAgentDefaults] = useState(null);
  const [connectedProviders, setConnectedProviders] = useState(null);
  const [agentSettingsExtra, setAgentSettingsExtra] = useState({});
  const [primaryAgentMode, setPrimaryAgentMode] = useState('system');
  const [agentProvider, setAgentProvider] = useState('claude');
  const [agentModel, setAgentModel] = useState('');
  const [secondaryAgentMode, setSecondaryAgentMode] = useState('system');
  const [secondaryAgentProvider, setSecondaryAgentProvider] = useState('');
  const [secondaryAgentModel, setSecondaryAgentModel] = useState('');
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentMessage, setAgentMessage] = useState('');
  const [localDepth, setLocalDepth] = useState(1);
  // Node-detail tab: 'text' shows the note, 'graph' shows the local graph.
  // Defaults to 'text' — the user arrives here from the global graph, so they
  // already have spatial context; the note body is what they came to read.
  // Only the active tab's pane mounts, so the local graph does no hidden-pane
  // layout work. See the graph/text tab panes below.
  const [detailTab, setDetailTab] = useState('text');
  const detailTabRefs = useRef([]);
  const [marked, setMarked] = useState(null);
  const [purify, setPurify] = useState(null); // DOMPurify — audited HTML sanitizer
  const selectDetailTab = (next) => {
    if (next === 'graph' && detailTab !== 'graph') window.mobius.signal('memory_local_graph_viewed');
    setDetailTab(next);
  };
  const onDetailTabKeyDown = (event, index) => {
    const order = ['text', 'graph'];
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % order.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + order.length) % order.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = order.length - 1;
    else return;
    event.preventDefault();
    selectDetailTab(order[nextIndex]);
    window.requestAnimationFrame(() => detailTabRefs.current[nextIndex]?.focus());
  };
  const panelNavRef = useRef(null);
  const panelRef = useRef(null);
  const panelCloseRef = useRef(null);
  const panelOpenerRef = useRef(null);
  const settingsButtonRef = useRef(null);
  const settingsDialogRef = useRef(null);
  const settingsCloseRef = useRef(null);
  const settingsRestoredRef = useRef(startLocation.settings !== null);
  // One-shot guards for the open-outcome analytics signals: the graph.json
  // subscribe callback re-fires on every revalidation and maintenance rebuild,
  // so without these the open/empty signals would inflate on a single session.
  const openedSignaledRef = useRef(false);
  const emptySignaledRef = useRef(false);
  // memory_empty_shown flags installs that have not gathered any notes yet.
  const signalEmpty = () => {
    if (emptySignaledRef.current) return;
    emptySignaledRef.current = true;
    window.mobius.signal('memory_empty_shown');
  };
  // Nothing published yet and a published graph with no file are the same
  // empty Memory.
  const showEmptyMemory = () => {
    setGraph({ nodes: [], edges: [], problems: [] });
    setSelected(null);
    setNodeVisitHistory([]);
    setStatus('empty');
    signalEmpty();
  };
  const usageCountsRef = useRef(usageCounts);
  usageCountsRef.current = usageCounts;

  const wrapRef = useRef(null);
  const localWrapRef = useRef(null);
  const [dims, setDims] = useState({ w: 0, h: 0 });
  const [localDims, setLocalDims] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const media = window.matchMedia('(min-width: 720px)');
    const followViewport = (event) => setLegendOpen(event.matches);
    media.addEventListener?.('change', followViewport);
    return () => media.removeEventListener?.('change', followViewport);
  }, []);

  // Read-through, offline-capable, subscribe-driven store over the SHARED
  // /api/storage/shared/memory/ route (see makeSharedMemoryStore). One per
  // token so a token refresh rebuilds it; the app-scoped runtime mirror keeps
  // exact warmed shared-data reads across opaque-frame and full-page reloads.
  const store = useMemo(
    () => makeSharedMemoryStore({
      getToken: () => token,
      authoritativeVersionedReads:
        window.mobius?.runtimeFeatures?.authoritativeVersionedReads === true,
    }),
    [token],
  );

  // Start reading the saved graph layout while graph.json loads, so the graph
  // opens on its finished layout instead of settling from scratch.
  useEffect(() => { preloadGraphLayoutCache(); }, []);

  // Reads are counted by the recall path as soon as a read completes. Keep the
  // immutable graph revision pinned, but subscribe to that small mutable ledger
  // so the open viewer reflects new reads without waiting for nightly publish.
  useEffect(() => {
    const unsub = store.subscribe('app-state/usage.json', ({ body, present, error }) => {
      if (error && body == null) return; // keep the published/cached counters
      if (!present || body == null) {
        setUsageCounts({});
        return;
      }
      try {
        const value = JSON.parse(body);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          setUsageCounts(value);
        }
      } catch {
        // A malformed mutable ledger must not take down an otherwise valid
        // immutable graph; the published counters remain the safe fallback.
      }
    });
    return unsub;
  }, [store]);

  // Pin every render to the immutable Git commit selected by the atomic
  // pointer. A missing pointer means nothing has been published yet (a new
  // install before its first scheduled run), which is simply an empty Memory;
  // malformed pointer data is never interpolated into a path.
  useEffect(() => {
    const unsub = store.subscribe('.ready', ({ body, present, error }) => {
      if (error && body == null) {
        setErrMsg(String(error.message || error));
        setStatus('error');
        return;
      }
      if (!present || body == null) {
        setRevision(null);
        showEmptyMemory();
        return;
      }
      let pointer;
      try { pointer = JSON.parse(body); } catch {
        setErrMsg('The Memory commit pointer is not valid JSON.');
        setStatus('error');
        return;
      }
      const next = pointer?.schema === 2 ? pointer.commit : null;
      if (!COMMIT_RE.test(String(next || ''))) {
        setErrMsg('The Memory commit pointer is invalid.');
        setStatus('error');
        return;
      }
      setRevision(next);
    });
    return unsub;
  }, [store]);

  // Read graph.json from the pinned commit. Publication changes .ready and
  // switches the whole view to the next complete tree at once.
  useEffect(() => {
    if (!revision) return undefined;
    setStatus('loading');
    // Fire-and-forget once per session (see the refs above): memory_opened
    // reports that the app reached a real graph.
    const signalReady = (nodeCount, linkCount) => {
      if (openedSignaledRef.current) return;
      openedSignaledRef.current = true;
      window.mobius.signal('memory_opened', { node_count: nodeCount, link_count: linkCount });
    };
    const unsub = store.subscribe('graph.json', ({ body, present, error }) => {
      if (error && body == null) {
        setErrMsg(String(error.message || error));
        setStatus('error');
        return;
      }
      if (!present || body == null) {
        showEmptyMemory();
        return;
      }
      let data;
      try { data = JSON.parse(body); } catch {
        setErrMsg('The published graph is not valid JSON.');
        setStatus('error');
        return;
      }
      const nodes = Array.isArray(data.nodes) ? data.nodes : [];
      const edges = Array.isArray(data.edges) ? data.edges : [];
      setGraph({
        nodes,
        edges,
        problems: Array.isArray(data.problems) ? data.problems : [],
      });
      setSelected((current) => current
        ? (nodes.find((node) => node.id === current.id) || null)
        : null);
      if (nodes.length === 0) {
        setStatus('empty');
        signalEmpty();
      } else {
        setStatus('ready');
        signalReady(nodes.length, edges.length);
      }
    }, { revision });
    return unsub;
  }, [revision, store]);

  // --- Measure graph containers in CSS pixels for the SVG viewBox. ---
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setDims({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, status]);

  // The local-graph host only exists in the DOM while the graph tab is active,
  // so re-run the measurement when the tab flips — not just when the node
  // changes. Without the detailTab dep the observer would attach to a stale
  // (or absent) element and the graph would never get non-zero dimensions.
  useEffect(() => {
    const el = localWrapRef.current;
    if (!el || !selected || detailTab !== 'graph') return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      setLocalDims({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [selected, detailTab]);

  // --- Build a color map: stable moc-slug -> palette color. ---
  const mocColors = useMemo(() => {
    const map = {};
    if (!graph) return map;
    const mocSlugs = new Set();
    for (const n of graph.nodes) {
      if (n.type === 'moc') mocSlugs.add(n.id);
      if (Array.isArray(n.mocs)) for (const m of n.mocs) mocSlugs.add(m);
    }
    // Sort for determinism so colors don't reshuffle between loads.
    // Largest topics take distinct palette colours first, so the islands
    // that dominate the map never share a colour; ties sort by slug so the
    // assignment is stable between loads of the same graph.
    const members = new Map();
    for (const n of graph.nodes) {
      const primary = n.type === 'moc' ? n.id : (Array.isArray(n.mocs) && n.mocs[0]);
      if (primary) members.set(primary, (members.get(primary) || 0) + 1);
    }
    const sorted = [...mocSlugs].sort((a, b) => (
      (members.get(b) || 0) - (members.get(a) || 0) || (a < b ? -1 : a > b ? 1 : 0)
    ));
    sorted.forEach((slug, i) => {
      map[slug] = PALETTE[i % PALETTE.length];
    });
    return map;
  }, [graph]);

  const colorForNode = useCallback((n) => {
    if (n.type === 'moc') return cssVar('--accent');
    const primary = Array.isArray(n.mocs) && n.mocs.length ? n.mocs[0] : null;
    if (primary && mocColors[primary]) return mocColors[primary];
    return cssVar('--muted');
  }, [mocColors]);

  // --- Node radius from observed usage. ---
  // Keep this callback stable so a new read can resize a node without making
  // the renderer recompute layout and reset the reader's pan/zoom position.
  const radiusForNode = useCallback((n) => nodeRadius({
    ...n,
    access_count: effectiveReadCount(n, usageCountsRef.current),
  }), []);

  // The renderer receives its own node objects so layout coordinates never
  // leak back into the immutable graph revision.
  const fgData = useMemo(() => {
    if (!graph) return { nodes: [], links: [] };
    const showLabelAlways = graph.nodes.length <= 120;
    return {
      nodes: graph.nodes.map((n) => ({ ...n, showLabelAlways })),
      links: graph.edges.map((e) => ({
        source: typeof e.source === 'object' ? e.source.id : e.source,
        target: typeof e.target === 'object' ? e.target.id : e.target,
        kind: e.kind,
      })),
    };
  }, [graph]);

  const nodesById = useMemo(() => {
    const map = new Map();
    if (graph) for (const n of graph.nodes) map.set(n.id, n);
    return map;
  }, [graph]);

  const localGraphData = useMemo(
    () => buildLocalGraphData(graph, selected?.id, localDepth),
    [graph, selected, localDepth],
  );

  const previousNodeVisit = useMemo(
    () => stepBackThroughNodeVisits(nodeVisitHistory, nodesById),
    [nodeVisitHistory, nodesById],
  );

  const goBackToPreviousNode = useCallback(() => {
    if (!previousNodeVisit.node) return;
    setNodeVisitHistory(previousNodeVisit.remaining);
    setSelected(previousNodeVisit.node);
    setHoverId(null);
    setDetailTab(previousNodeVisit.visit?.detailTab === 'graph' ? 'graph' : 'text');
    const depth = Number(previousNodeVisit.visit?.localDepth);
    setLocalDepth([1, 2, 3, 4].includes(depth) ? depth : 1);
    window.mobius.signal('memory_node_opened', {
      node_type: previousNodeVisit.node.type === 'moc' ? 'moc' : 'note',
    });
  }, [previousNodeVisit]);

  // --- Subscribe to the selected note body. ---
  // Notes are immutable within a commit. Subscribe so the offline cache can
  // paint instantly and a revision switch can replace the entire view.
  useEffect(() => {
    if (!selected) return;
    // node.path comes from agent-written graph.json — refuse traversal,
    // absolute paths, and query/fragment smuggling before fetching.
    const rel = safeMemoryPath(selected.path || ('notes/' + selected.id + '.md'));
    if (!rel || !revision) {
      setNoteState({ status: 'missing', md: '', fm: {}, revalidating: false });
      return;
    }
    setNoteState({ status: 'loading', md: '', fm: {}, revalidating: false });
    const unsub = store.subscribe(
      rel,
      ({ body, present, error }) => {
        if (error && body == null) {
          setNoteState({ status: 'error', md: String(error.message || error), fm: {}, revalidating: false });
          return;
        }
        if (!present || body == null) {
          setNoteState((s) => ({ status: 'missing', md: '', fm: {}, revalidating: s.revalidating }));
          return;
        }
        setNoteState((s) => ({
          status: 'ready',
          md: stripFrontmatter(body),
          fm: parseFrontmatter(body),
          revalidating: s.revalidating,
        }));
      },
      {
        revision,
        onRevalidate: (busy) => setNoteState((s) => ({ ...s, revalidating: busy })),
      },
    );
    return unsub;
  }, [revision, selected, store]);

  // --- Lazy-load the markdown renderer the first time we need it. ---
  useEffect(() => {
    if ((marked && purify) || !selected) return;
    let alive = true;
    (async () => {
      try {
        const [mk, dp] = await Promise.all([
          import('marked'),
          import('dompurify'),
        ]);
        if (alive) {
          setMarked(() => mk.marked || mk.default);
          setPurify(() => dp.default || dp);
        }
      } catch (e) {
        if (alive) { setMarked(null); setPurify(null); }
      }
    })();
    return () => { alive = false; };
  }, [selected, marked, purify]);

  const noteHtml = useMemo(() => {
    if (noteState.status !== 'ready') return '';
    // Plain markdown links/images are neutralized BEFORE wikilink expansion:
    // notes can carry agent-researched content, so remote URLs are
    // dropped (their label text survives). Wikilinks expand after, so the only
    // live anchors are the #memory-node- fragments this app generates itself.
    const linkedMd = renderWikiLinks(neutralizeMemoryMarkdown(noteState.md), graph?.nodes || []);
    // Require BOTH the renderer AND the sanitizer before producing HTML — never
    // render un-sanitized markup. Notes can contain agent-researched
    // content, so DOMPurify (a real HTML-parser sanitizer) is the right tool;
    // a regex net is routinely bypassed.
    if (marked && purify) {
      try {
        const raw = marked(linkedMd, { breaks: true, gfm: true });
        return restrictNoteHtml(purify.sanitize(raw, MEMORY_SANITIZE_OPTIONS));
      } catch { return escapeHtml(noteState.md); }
    }
    return null; // renderer not ready yet -> fall back to plain text below
  }, [noteState, marked, purify, graph]);

  const visitNode = useCallback((node, opts = {}) => {
    if (!node) return;
    if (opts.resetHistory || !selected) {
      setNodeVisitHistory([]);
    } else if (selected.id !== node.id && opts.rememberPrevious !== false) {
      const previousVisit = {
        id: selected.id,
        detailTab,
        localDepth,
      };
      setNodeVisitHistory((current) => (
        [...current, previousVisit].slice(-NODE_VISIT_HISTORY_LIMIT)
      ));
    }
    setSelected(node);
    setHoverId(opts.hoverId ?? null);
    setDetailTab('text');
    if (opts.resetLocalDepth) setLocalDepth(1);
    window.mobius.signal('memory_node_opened', { node_type: node.type === 'moc' ? 'moc' : 'note' });
  }, [selected, detailTab, localDepth]);

  const openSupportingChat = useCallback((chatId) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(chatId || ''))) return;
    window.parent.postMessage({ type: 'moebius:open-chat', chatId }, '*');
  }, []);

  const onNoteClick = useCallback((e) => {
    const a = e.target?.closest?.('a[href^="#memory-node-"]');
    if (!a) return;
    e.preventDefault();
    // Note bodies are agent-written and can carry malformed percent-encoding
    // (e.g. a stray `[x](#memory-node-%)`); decodeURIComponent throws URIError on
    // those. A bad fragment must dead-end as a no-op, never break the handler.
    const raw = a.getAttribute('href').replace('#memory-node-', '');
    let slug;
    try {
      slug = decodeURIComponent(raw);
    } catch {
      return;
    }
    const node = nodesById.get(slug);
    if (node) visitNode(node);
  }, [nodesById, visitNode]);

  const closePanel = useCallback(() => {
    setSelected(null);
    setNodeVisitHistory([]);
    setHoverId(null);
    setDetailPresentation('overlay');
    setPendingIntentId(null);
    setIntentError('');
  }, []);

  const openPanel = useCallback(async (node, opts = {}) => {
    if (!node) return;
    if (!selected) panelOpenerRef.current = document.activeElement;
    if (!selected && opts.ownBackEntry !== false && window.mobius?.nav?.open) {
      try { panelNavRef.current?.close?.(); } catch {}
      const handle = window.mobius.nav.open('memory-note', () => {
        panelNavRef.current = null;
        setSelected(null);
        setNodeVisitHistory([]);
        setHoverId(null);
      });
      panelNavRef.current = handle;
      const ready = await handle.ready?.catch(() => false);
      if (panelNavRef.current !== handle) return;
      if (!ready) panelNavRef.current = null;
    }
    // Only an explicit caller changes presentation. Navigating between notes
    // inside an already-open detail view keeps the current context; a fresh
    // graph/list open defaults back to the ordinary overlay.
    if (opts.presentation) setDetailPresentation(opts.presentation);
    else if (!selected) setDetailPresentation('overlay');
    // Core-engagement signal and history update happen here, after the panel
    // commits to opening past the superseded-open early return above.
    visitNode(node, opts);
  }, [selected, visitNode]);

  useEffect(() => {
    const onIntent = (event) => {
      if (event.source !== window.parent) return;
      if (event.data?.type !== 'moebius:app-intent') return;
      const id = memoryNoteIntent(event.data.intent);
      if (id) {
        // Switch presentation immediately, before graph lookup resolves, so a
        // warm graph cannot become the visible intermediate destination.
        setDetailPresentation('direct');
        setSettingsOpen(false);
        setIntentError('');
        setPendingIntentId(id);
      }
    };
    window.addEventListener('message', onIntent);
    return () => window.removeEventListener('message', onIntent);
  }, []);

  useEffect(() => {
    if (!pendingIntentId || !graph) return;
    const node = nodesById.get(pendingIntentId);
    setPendingIntentId(null);
    if (node) {
      // The shell intent already owns the outer Back entry that returns to the
      // citing chat. Adding the panel's ordinary app sentinel here would make
      // Back stop at Memory's home screen first.
      void openPanel(node, {
        ownBackEntry: false,
        resetLocalDepth: true,
        resetHistory: true,
        presentation: 'direct',
      });
    } else {
      setSelected(null);
      setNodeVisitHistory([]);
      setIntentError('This memory is not available in the current graph.');
    }
  }, [pendingIntentId, graph, nodesById, openPanel]);

  const discuss = useCallback((node) => {
    const title = node.title || node.id;
    const draft = "Let's talk about what you know: " + title;
    window.parent.postMessage(
      { type: 'moebius:new-chat', draft },
      window.location.origin,
    );
    // Funnel exit: the owner is moving from browsing memory into acting on it.
    window.mobius.signal('memory_discuss_started', { node_type: node.type === 'moc' ? 'moc' : 'note' });
  }, []);

  const authHeaders = useMemo(() => (
    token ? { Authorization: `Bearer ${token}` } : {}
  ), [token]);

  const chooseAgentGroup = useCallback((avoidProvider = '') => {
    const groups = agentGroups || [];
    const connected = (group) => !connectedProviders || connectedProviders.has(group.key);
    return (
      groups.find((group) => group.key !== avoidProvider && connected(group) && group.models?.length) ||
      groups.find((group) => connected(group) && group.models?.length) ||
      groups.find((group) => group.models?.length) ||
      null
    );
  }, [agentGroups, connectedProviders]);

  const loadAgentSettings = useCallback(async () => {
    let settingsLoaded = false;
    setAgentStatus('loading');
    setSettingsStatus('loading');
    setAgentMessage('');
    try {
      const headers = authHeaders;
      const [settingsRes, statusRes, modelsRes, globalSettingsRes] = await Promise.all([
        fetch(`/api/storage/apps/${encodeURIComponent(appId)}/settings.json`, { headers }),
        fetch('/api/auth/providers/status', { headers }).catch(() => null),
        fetch('/api/auth/providers/models', { headers }).catch(() => null),
        fetch(`/api/apps/${encodeURIComponent(appId)}/job-context`, { headers }).catch(() => null),
      ]);
      if (!settingsRes.ok && settingsRes.status !== 404) {
        throw new Error('Could not load agent settings.');
      }
      const settings = settingsRes.ok ? await settingsRes.json() : {};
      const loadedSettings = settings && typeof settings === 'object' && !Array.isArray(settings)
        ? settings
        : {};
      const safeSettings = migrateAgentModels(loadedSettings);
      if (safeSettings !== loadedSettings) {
        fetch(`/api/storage/apps/${encodeURIComponent(appId)}/settings.json`, {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(safeSettings),
        }).catch(() => {});
      }
      settingsLoaded = true;
      setSettingsStatus('ready');
      setAgentSettingsExtra(safeSettings);
      let connected = null;
      if (statusRes?.ok) {
        const data = await statusRes.json();
        connected = new Set(
          Object.entries(data || {})
            .filter(([, value]) => value && value.configured)
            .map(([key]) => key),
        );
        setConnectedProviders(connected);
      }

      if (!modelsRes?.ok) throw new Error('Could not load available models.');
      const groups = buildAgentGroups(await modelsRes.json());
      if (!groups.length) throw new Error('No available models were returned.');
      setAgentGroups(groups);
      if (globalSettingsRes?.ok) {
        const globalSettings = await globalSettingsRes.json();
        setSettingsAgentDefaults({
          primary: globalSettings?.primary || null,
          fallback: globalSettings?.fallback || null,
        });
      }

      const providerValue = typeof safeSettings.provider === 'string'
        ? safeSettings.provider.trim()
        : '';
      const modelValue = typeof safeSettings.model === 'string'
        ? safeSettings.model.trim()
        : '';
      const fallbackProviderValue = typeof safeSettings.fallback_provider === 'string'
        ? safeSettings.fallback_provider.trim()
        : '';
      const fallbackModelValue = typeof safeSettings.fallback_model === 'string'
        ? safeSettings.fallback_model.trim()
        : '';

      const primaryMode = safeSettings.primary_agent_mode === 'custom'
        || safeSettings.primary_agent_mode === 'app'
        || (safeSettings.primary_agent_mode !== 'system' && Boolean(providerValue || modelValue))
        ? 'app'
        : 'system';
      const secondaryMode = safeSettings.secondary_agent_mode === 'custom'
        || safeSettings.secondary_agent_mode === 'app'
        || (safeSettings.secondary_agent_mode !== 'system' && Boolean(fallbackProviderValue || fallbackModelValue))
        ? 'app'
        : 'system';
      setPrimaryAgentMode(primaryMode);
      setSecondaryAgentMode(secondaryMode);

      if (isKnownAgentProvider(providerValue)) {
        setAgentProvider(providerValue);
        setAgentModel(modelValue);
      } else {
        const chosen = groups.find((group) => (!connected || connected.has(group.key)) && group.models?.length)
          || groups.find((group) => group.models?.length)
          || null;
        if (chosen) {
          setAgentProvider(chosen.key);
          setAgentModel(chosen.models?.[0]?.id || '');
        }
      }
      if (isKnownAgentProvider(fallbackProviderValue)) {
        setSecondaryAgentProvider(fallbackProviderValue);
        setSecondaryAgentModel(fallbackModelValue);
      }
      setAgentStatus('ready');
    } catch (err) {
      setAgentStatus('error');
      setAgentMessage(err.message || 'Could not load agent settings.');
      if (!settingsLoaded) {
        setSettingsStatus('error');
      }
    }
  }, [appId, authHeaders]);

  const loadSchedule = useCallback(async () => {
    setScheduleStatus('loading');
    setScheduleMessage('');
    try {
      const res = await fetch('/api/apps/schedules', {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error('Could not load schedule.');
      const rows = await res.json();
      const row = Array.isArray(rows)
        ? rows.find((item) => Number(item.id) === Number(appId))
        : null;
      const cron = typeof row?.cron === 'string' && row.cron.trim()
        ? row.cron.trim()
        : '30 5 * * *';
      const supported = Boolean(row) && 'server_timezone' in row;
      setScheduleTzSupported(supported);
      setServerTzName(
        typeof row?.server_timezone === 'string' && row.server_timezone.trim()
          ? row.server_timezone.trim()
          : 'UTC',
      );
      // A zone-owned schedule reports its durable identity: the wall time in
      // its own zone. Otherwise the time field is server-local, as always.
      const zone = supported && typeof row?.timezone === 'string' && row.timezone.trim()
        ? row.timezone.trim()
        : null;
      const zoneCron = zone && typeof row?.zone_cron === 'string' && row.zone_cron.trim()
        ? row.zone_cron.trim()
        : null;
      setScheduleTz(zone || 'server');
      const displayCron = zoneCron || cron;
      const parsed = parseDailyCronTime(displayCron);
      setScheduleCron(cron);
      setScheduleCustom(!parsed);
      if (parsed) setScheduleTime(parsed);
      setScheduleStatus('ready');
    } catch (err) {
      setScheduleStatus('error');
      setScheduleMessage(err.message || 'Could not load schedule.');
    }
  }, [appId, authHeaders]);

  // Restore the open section, not any unsaved settings values.
  useEffect(() => {
    nav?.setLocation?.({ view, settings: settingsOpen ? settingsSection : null });
  }, [nav, view, settingsOpen, settingsSection]);

  useEffect(() => {
    if (!settingsOpen || settingsSection !== 'schedule' || scheduleStatus !== 'idle') return;
    loadSchedule();
  }, [settingsOpen, settingsSection, scheduleStatus, loadSchedule]);

  useEffect(() => {
    if (!settingsOpen || settingsSection !== 'agents' || agentStatus !== 'idle') return;
    loadAgentSettings();
  }, [settingsOpen, settingsSection, agentStatus, loadAgentSettings]);

  useEffect(() => {
    if (!settingsOpen) return undefined;
    const opener = document.activeElement;
    // A reload can reopen Settings in the background, so only an opening the
    // user asked for takes focus.
    if (!settingsRestoredRef.current) settingsCloseRef.current?.focus({ preventScroll: true });
    settingsRestoredRef.current = false;
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSettingsOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = settingsDialogRef.current?.querySelectorAll(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const outside = !settingsDialogRef.current.contains(document.activeElement);
      if (event.shiftKey && (outside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.requestAnimationFrame(() => {
        // Leave focus alone when it is in another frame or already moved on.
        if (!document.hasFocus() || document.activeElement !== document.body) return;
        (opener?.isConnected && opener !== document.body ? opener : settingsButtonRef.current)?.focus({ preventScroll: true });
      });
    };
  }, [settingsOpen]);

  // Timezone choices for the schedule picker. The device zone is surfaced
  // first; the full IANA list follows when the runtime can enumerate it.
  const scheduleZones = useMemo(() => {
    let zones = [];
    try {
      if (typeof Intl.supportedValuesOf === 'function') {
        zones = Intl.supportedValuesOf('timeZone') || [];
      }
    } catch { /* older runtime; device zone below still works */ }
    let device = '';
    try { device = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
    if (device && !zones.includes(device)) zones = [device, ...zones];
    return { zones, device };
  }, []);

  const saveSchedule = useCallback(async () => {
    if (scheduleSaving) return;
    // The time field is the wall time in the selected zone; the scheduler
    // owns the zone durably and converts to its own clock.
    const cron = timeToDailyCron(scheduleTime);
    if (!cron) {
      setScheduleMessage('Pick a valid time.');
      return;
    }
    setScheduleSaving(true);
    setScheduleMessage('');
    try {
      const timezone = scheduleTzSupported && scheduleTz !== 'server'
        ? scheduleTz
        : null;
      const res = await fetch(`/api/apps/${encodeURIComponent(appId)}/schedule`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cron, job: 'fetch.sh', timezone }),
      });
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.json())?.detail || ''; } catch {}
        throw new Error(detail || 'Could not save schedule.');
      }
      let saved = null;
      try { saved = await res.json(); } catch {}
      setScheduleCron(
        typeof saved?.cron === 'string' && saved.cron.trim()
          ? saved.cron.trim()
          : cron,
      );
      setScheduleCustom(false);
      setScheduleStatus('ready');
      setScheduleMessage('Saved');
      setTimeout(() => setScheduleMessage(''), 2200);
    } catch (err) {
      setScheduleMessage(err.message || 'Could not save schedule.');
    } finally {
      setScheduleSaving(false);
    }
  }, [appId, authHeaders, scheduleSaving, scheduleTime, scheduleTz, scheduleTzSupported]);

  const setPrimaryAgentModeChoice = useCallback((mode) => {
    setPrimaryAgentMode(mode);
    setAgentMessage('');
    if (mode !== 'app') return;
    const currentGroup = (agentGroups || [])
      .find((group) => group.key === agentProvider);
    if (currentGroup?.models?.some((item) => item.id === agentModel)) return;
    const chosen = chooseAgentGroup();
    if (chosen) {
      setAgentProvider(chosen.key);
      setAgentModel(chosen.models?.[0]?.id || '');
    }
  }, [agentGroups, agentProvider, agentModel, chooseAgentGroup]);

  const setSecondaryAgentModeChoice = useCallback((mode) => {
    setSecondaryAgentMode(mode);
    setAgentMessage('');
    if (mode !== 'app') return;
    const currentGroup = (agentGroups || [])
      .find((group) => group.key === secondaryAgentProvider);
    if (currentGroup?.models?.some((item) => item.id === secondaryAgentModel)) return;
    const chosen = chooseAgentGroup(agentProvider);
    if (chosen) {
      setSecondaryAgentProvider(chosen.key);
      setSecondaryAgentModel(chosen.models?.[0]?.id || '');
    }
  }, [agentGroups, agentProvider, secondaryAgentProvider, secondaryAgentModel, chooseAgentGroup]);

  const reorderAgents = useCallback((fromIndex, toIndex) => {
    const slots = [{
      mode: primaryAgentMode,
      provider: agentProvider,
      model: agentModel,
    }, {
      mode: secondaryAgentMode,
      provider: secondaryAgentProvider,
      model: secondaryAgentModel,
    }];
    const ordered = reorderAgentSlots(slots, fromIndex, toIndex);
    if (ordered === slots) return false;
    const [primary, secondary] = ordered;
    setPrimaryAgentMode(primary.mode);
    setAgentProvider(primary.provider);
    setAgentModel(primary.model);
    setSecondaryAgentMode(secondary.mode);
    setSecondaryAgentProvider(secondary.provider);
    setSecondaryAgentModel(secondary.model);
    setAgentMessage('');
    return true;
  }, [
    primaryAgentMode,
    agentProvider,
    agentModel,
    secondaryAgentMode,
    secondaryAgentProvider,
    secondaryAgentModel,
  ]);

  const saveAgentSettings = useCallback(async () => {
    if (agentSaving) return;
    setAgentSaving(true);
    setAgentMessage('');
    const {
      live_breadth: _retiredLiveBreadth,
      live_depth: _retiredLiveDepth,
      night_breadth: _retiredNightBreadth,
      night_depth: _retiredNightDepth,
      ...currentSettings
    } = agentSettingsExtra;
    const payload = {
      ...currentSettings,
      primary_agent_mode: primaryAgentMode === 'app' ? 'app' : 'system',
      provider: primaryAgentMode === 'app' ? (agentProvider || 'claude') : null,
      model: primaryAgentMode === 'app' ? (agentModel || null) : null,
      effort: null,
      secondary_agent_mode: secondaryAgentMode === 'app' ? 'app' : 'system',
      fallback_provider: secondaryAgentMode === 'app' ? (secondaryAgentProvider || null) : null,
      fallback_model: secondaryAgentMode === 'app' && secondaryAgentProvider
        ? (secondaryAgentModel || null)
        : null,
      fallback_effort: null,
    };
    try {
      const res = await fetch(`/api/storage/apps/${encodeURIComponent(appId)}/settings.json`, {
        method: 'PUT',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.json())?.detail || ''; } catch {}
        throw new Error(detail || 'Could not save agent settings.');
      }
      setAgentSettingsExtra(payload);
      setAgentMessage('Settings saved');
      setTimeout(() => setAgentMessage(''), 2200);
    } catch (err) {
      const message = err.message || 'Could not save settings.';
      setAgentMessage(message);
    } finally {
      setAgentSaving(false);
    }
  }, [
    appId,
    authHeaders,
    agentSaving,
    agentSettingsExtra,
    primaryAgentMode,
    agentProvider,
    agentModel,
    secondaryAgentMode,
    secondaryAgentProvider,
    secondaryAgentModel,
  ]);

  // The detail drawer is modal on phone and desktop (it owns a scrim), so it
  // must also own focus: enter on Close, trap Tab, close on Escape, then return
  // to the row/control that opened it. Depend on the open BOOLEAN so switching
  // between nodes inside the drawer does not tear down and recapture focus.
  useEffect(() => {
    if (!selected) return;
    panelCloseRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePanel();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = panelRef.current?.querySelectorAll(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const opener = panelOpenerRef.current;
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
      panelOpenerRef.current = null;
    };
  }, [Boolean(selected), closePanel]);

  useEffect(() => {
    if (selected) return;
    try { panelNavRef.current?.close?.(); } catch {}
    panelNavRef.current = null;
  }, [!!selected]);

  useEffect(() => () => {
    try { panelNavRef.current?.close?.(); } catch {}
  }, []);

  // Switch the Graph/List segmented control, signalling only a real change so
  // Emit only real view changes, not idempotent re-taps.
  const selectView = useCallback((next) => {
    const changed = next !== view;
    setView(next);
    if (changed) window.mobius.signal('memory_view_toggled', { view: next });
  }, [view]);

  const topics = useMemo(
    () => (graph ? buildTopics(graph.nodes, { readsOf: (n) => effectiveReadCount(n, usageCounts) }) : []),
    [graph, usageCounts],
  );
  const topicColor = useCallback((slug) => mocColors[slug] || cssVar('--muted'), [mocColors]);

  const focusTopic = useCallback((topic) => {
    if (!topic) { setTopicFocus((f) => ({ id: null, ids: null, nonce: f.nonce })); return; }
    const ids = new Set([topic.id, ...topic.notes.map((n) => n.id)]);
    setTopicFocus((f) => ({ id: topic.id, ids, nonce: f.nonce + 1 }));
  }, []);

  const showTopicOnGraph = useCallback((topic) => {
    focusTopic(topic);
    selectView('graph');
  }, [focusTopic, selectView]);

  const counts = useMemo(() => {
    const c = { note: 0, moc: 0 };
    if (graph) for (const n of graph.nodes) c[n.type === 'moc' ? 'moc' : 'note']++;
    return c;
  }, [graph]);
  const selectedUpdated = relDate(noteState.fm.updated);
  const relatedNotes = useMemo(
    () => relatedMemories(graph, selected?.id, selected?.type === 'moc' ? 12 : 8, (n) => effectiveReadCount(n, usageCounts)),
    [graph, selected, usageCounts],
  );
  const noteSummary = String(selected?.description || '').trim();
  const selectedTopic = selected?.type !== 'moc' && Array.isArray(selected?.mocs)
    ? nodesById.get(selected.mocs[0])
    : null;
  const visibleAgentGroups = agentGroups || [];
  const agentSlots = [
    { mode: primaryAgentMode, provider: agentProvider, model: agentModel },
    { mode: secondaryAgentMode, provider: secondaryAgentProvider, model: secondaryAgentModel },
  ];
  const canReorderAgents = canReorderAgentSlots(agentSlots);
  const agentLabels = [
    agentSlotLabel(agentSlots[0], visibleAgentGroups, 'Settings default primary agent'),
    agentSlotLabel(agentSlots[1], visibleAgentGroups, 'Settings default secondary agent'),
  ];
  const inheritedAgentLabels = [
    agentSlotLabel(
      { mode: 'app', ...(settingsAgentDefaults?.primary || {}) },
      visibleAgentGroups,
      'Settings default',
    ),
    agentSlotLabel(
      { mode: 'app', ...(settingsAgentDefaults?.fallback || {}) },
      visibleAgentGroups,
      'Settings default',
    ),
  ];
  const effectiveAgentLabels = agentSlots.map((slot, index) => (
    slot.mode === 'system' ? inheritedAgentLabels[index] : agentLabels[index]
  ));

  // ---------------------------------------------------------------- render ---
  return (
    <div className="mg-root" style={S.root}>
      <style>{CSS}</style>
      <h1 className="mg-sr-only">Memory</h1>

      <header
        style={S.header}
        className="mg-app-header"
        inert={selected || detailPresentation === 'direct' ? true : undefined}
        aria-hidden={selected || detailPresentation === 'direct' ? 'true' : undefined}
      >
        <div style={S.brand} className="mg-brand" ref={(el) => el && window.mobius.immersive && window.mobius.immersive.holdToToggle(el)}>
          {/* The app's own glossy icon as the brand mark; falls back to the
              accent dot if this install has no custom icon (the route 404s). */}
          <img
            src={`/api/apps/${appId}/icon?size=64`}
            alt=""
            width={34}
            height={34}
            style={S.brandIcon}
            onError={(e) => {
              e.currentTarget.style.display = 'none'
              const dot = e.currentTarget.nextElementSibling
              if (dot) dot.style.display = 'flex'
            }}
          />
          <span style={{ ...S.brandDot, display: 'none' }}><span style={S.brandDotCore} /></span>
          <div style={{ minWidth: 0 }}>
            <div style={S.subtitle}>
              {view === 'graph' && status === 'ready'
                ? `${counts.note + counts.moc} notes · ${graph.edges.length} links`
                : 'Memory'}
            </div>
          </div>
        </div>

        <div style={S.headerRight} className="mg-header-right">
          <button
            ref={settingsButtonRef}
            style={{
              ...S.settingsBtn,
              ...(settingsOpen ? S.settingsBtnActive : {}),
            }}
            className="mg-settings-btn"
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={settingsOpen}
            aria-label="Memory settings"
          >
            <SettingsCog className="mg-settings-icon" aria-hidden="true" />
            <span className="mg-settings-label">Settings</span>
          </button>
          <div style={S.toggle} className="mg-view-toggle" role="group" aria-label="Memory view">
            <button
              type="button"
              className="mg-tgl"
              style={{ ...S.toggleBtn, ...(view === 'graph' ? S.toggleActive : {}) }}
              onClick={() => selectView('graph')}
              aria-pressed={view === 'graph'}
              aria-label="Graph view"
            >
              <GraphGlyph /> <span className="mg-tgl-label">Graph</span>
            </button>
            <button
              type="button"
              className="mg-tgl"
              style={{ ...S.toggleBtn, ...(view === 'home' ? S.toggleActive : {}) }}
              onClick={() => selectView('home')}
              aria-pressed={view === 'home'}
              aria-label="Home"
            >
              <Home width={14} height={14} aria-hidden="true" style={{ marginRight: 5 }} />
              <span className="mg-tgl-label">Home</span>
            </button>
            <button
              type="button"
              className="mg-tgl"
              style={{ ...S.toggleBtn, ...(view === 'list' ? S.toggleActive : {}) }}
              onClick={() => selectView('list')}
              aria-pressed={view === 'list'}
              aria-label="List view"
            >
              <ListGlyph /> <span className="mg-tgl-label">List</span>
            </button>
            <button
              type="button"
              className="mg-tgl"
              style={{ ...S.toggleBtn, ...(view === 'activity' ? S.toggleActive : {}) }}
              onClick={() => selectView('activity')}
              aria-pressed={view === 'activity'}
              aria-label="Activity"
            >
              <Pulse width={13} height={13} aria-hidden="true" style={{ marginRight: 5 }} />
              <span className="mg-tgl-label">Activity</span>
            </button>
          </div>
        </div>
      </header>

      {settingsOpen && (
        <div
          className="mg-settings-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false);
          }}
        >
          <section
            ref={settingsDialogRef}
            className="mg-settings-deck"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mg-settings-title"
          >
            <header className="mg-settings-head">
              <div>
                <h2 id="mg-settings-title">Memory settings</h2>
                <p>Choose when Memory reviews and which background agents it uses.</p>
              </div>
              <button
                ref={settingsCloseRef}
                className="mg-settings-close"
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
              >
                <X aria-hidden="true" />
              </button>
            </header>

            <div className="mg-settings-layout">
              <nav className="mg-settings-nav" role="tablist" aria-label="Memory settings sections">
                {[
                  ['schedule', 'Schedule'],
                  ['agents', 'Background agents'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`mg-settings-nav-item${settingsSection === key ? ' is-active' : ''}`}
                    onClick={() => setSettingsSection(key)}
                    onKeyDown={(event) => {
                      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                      event.preventDefault();
                      const next = event.key === 'Home' ? 'schedule' : event.key === 'End' ? 'agents'
                        : key === 'schedule' ? 'agents' : 'schedule';
                      setSettingsSection(next);
                      document.getElementById(`mg-settings-tab-${next}`)?.focus({ preventScroll: true });
                    }}
                    id={`mg-settings-tab-${key}`}
                    role="tab"
                    tabIndex={settingsSection === key ? 0 : -1}
                    aria-controls="mg-settings-panel"
                    aria-selected={settingsSection === key}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              <div key={settingsSection} className="mg-settings-content mg-scroll" role="tabpanel"
                id="mg-settings-panel" aria-labelledby={`mg-settings-tab-${settingsSection}`} tabIndex={0}>
                {settingsSection === 'schedule' && (
                  <div className="mg-settings-section">
                    <div className="mg-section-intro">
                      <h3>Daily review</h3>
                      <p>Memory reviews recent learning and recall quality once each day.</p>
                    </div>
                    {scheduleStatus === 'idle' || scheduleStatus === 'loading' ? (
                      <div className="mg-settings-loading">Loading schedule…</div>
                    ) : scheduleStatus === 'error' ? (
                      <div className="mg-settings-callout is-error">
                        <span>{scheduleMessage}</span>
                        <button type="button" className="mg-action" onClick={loadSchedule}>Retry</button>
                      </div>
                    ) : (
                      <div className="mg-schedule-card">
                        <div className="mg-schedule-orb" aria-hidden="true"><span /></div>
                        <div className="mg-schedule-copy">
                          <label id="mg-run-time-label">Daily run time</label>
                          <span>
                            {scheduleTzSupported
                              ? 'In the time zone picked here.'
                              : 'Uses the server clock.'}
                          </span>
                          {scheduleCustom && (
                            <small>
                              Current custom schedule: {scheduleCron} ({serverTzName})
                            </small>
                          )}
                        </div>
                        <Time24Field
                          value={scheduleTime}
                          onChange={(value) => {
                            setScheduleTime(value);
                            setScheduleCustom(false);
                            setScheduleMessage('');
                          }}
                        />
                        {scheduleTzSupported && (
                          <Picker
                            className="mg-tz-picker"
                            label="Time zone"
                            searchable
                            value={scheduleTz}
                            options={[
                              { value: 'server', label: `Server — ${serverTzName}` },
                              ...scheduleZones.zones.map((zone) => ({
                                value: zone,
                                label: `${zone}${zone === scheduleZones.device ? ' (this device)' : ''}`,
                              })),
                            ]}
                            onChange={(next) => {
                              setScheduleTz(next);
                              setScheduleMessage('');
                            }}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}

                {settingsSection === 'agents' && (
                  <div className="mg-settings-section">
                    <div className="mg-section-intro">
                      <h3>Who runs the review</h3>
                      <p>Tried in order. Drag to change priority; each row can follow Möbius Settings or use its own model.</p>
                    </div>
                    {agentStatus === 'idle' || agentStatus === 'loading' ? (
                      <div className="mg-settings-loading">Loading background agents…</div>
                    ) : agentStatus === 'error' ? (
                      <div className="mg-settings-callout is-error">
                        <span>{agentMessage}</span>
                        <button type="button" className="mg-action" onClick={loadAgentSettings}>Retry</button>
                      </div>
                    ) : (
                      <BackgroundAgentList
                        onMove={reorderAgents}
                        itemLabels={agentLabels}
                        reorderDisabled={!canReorderAgents}
                        reorderDisabledReason="Choose an app override for both rows before changing priority; inherited Settings agents keep their Möbius Settings order."
                      >
                        <div key="primary">
                          <div className="mg-agent-slot-label">Primary background agent ({effectiveAgentLabels[0]})</div>
                          <ModelPicker
                            provider={primaryAgentMode === 'system' ? '' : agentProvider}
                            model={primaryAgentMode === 'system' ? '' : agentModel}
                            groups={visibleAgentGroups}
                            connectedProviders={connectedProviders}
                            title="Memory primary model"
                            navKey="memory-primary-model"
                            useSettingsDefault={primaryAgentMode === 'system'}
                            onSettingsDefault={() => setPrimaryAgentModeChoice('system')}
                            onChange={(nextProvider, nextModel) => {
                              setPrimaryAgentModeChoice('app');
                              setAgentProvider(nextProvider);
                              setAgentModel(nextModel);
                              setAgentMessage('');
                            }}
                          />
                        </div>
                        <div key="secondary">
                          <div className="mg-agent-slot-label">Secondary background agent ({effectiveAgentLabels[1]})</div>
                          <ModelPicker
                            provider={secondaryAgentMode === 'system' ? '' : secondaryAgentProvider}
                            model={secondaryAgentMode === 'system' ? '' : secondaryAgentModel}
                            groups={visibleAgentGroups}
                            connectedProviders={connectedProviders}
                            title="Memory secondary model"
                            navKey="memory-secondary-model"
                            useSettingsDefault={secondaryAgentMode === 'system'}
                            onSettingsDefault={() => setSecondaryAgentModeChoice('system')}
                            onChange={(nextProvider, nextModel) => {
                              setSecondaryAgentModeChoice('app');
                              setSecondaryAgentProvider(nextProvider);
                              setSecondaryAgentModel(nextModel);
                              setAgentMessage('');
                            }}
                          />
                        </div>
                      </BackgroundAgentList>
                    )}
                  </div>
                )}
              </div>
            </div>

            <footer className="mg-settings-foot">
              <span className={`mg-settings-message${(
                settingsSection === 'schedule'
                  ? scheduleMessage === 'Saved'
                  : agentMessage === 'Settings saved'
              ) ? ' is-ok' : ''}`} role="status" aria-live="polite">
                {settingsSection === 'schedule'
                  ? scheduleMessage
                  : agentMessage}
              </span>
              <button
                className="mg-action mg-settings-save"
                type="button"
                onClick={settingsSection === 'schedule' ? saveSchedule : saveAgentSettings}
                disabled={
                  settingsSection === 'schedule'
                    ? scheduleSaving || scheduleStatus !== 'ready'
                    : agentSaving || agentStatus !== 'ready' || settingsStatus !== 'ready'
                }
              >
                {(settingsSection === 'schedule' ? scheduleSaving : agentSaving)
                  ? 'Saving…'
                  : settingsSection === 'schedule' ? 'Save schedule' : 'Save settings'}
              </button>
            </footer>
          </section>
        </div>
      )}

      <main
        style={S.main}
        inert={selected || detailPresentation === 'direct' ? true : undefined}
        aria-hidden={selected || detailPresentation === 'direct' ? 'true' : undefined}
      >
        {status === 'loading' && (
          <div style={S.center}>
            <div className="mg-orbit"><span /><span /><span /></div>
            <div style={S.centerText}>Opening Memory…</div>
          </div>
        )}

        {status === 'error' && (
          <div style={S.center}>
            <div style={S.errIcon}>!</div>
            <div style={S.centerTitle}>Couldn't load the graph</div>
            <div style={S.centerText}>{errMsg}</div>
          </div>
        )}

        {status === 'empty' && (
          <div style={S.center}>
            <EmptyConstellation />
            <div style={S.centerTitle}>Memory is just getting to know you</div>
            <div style={S.centerText}>
              As you chat, Möbius notes lasting facts about you and your work,
              and Memory files the useful ones here each day. Come back after
              a few conversations.
            </div>
          </div>
        )}

        {status === 'ready' && view === 'graph' && (
          <div
            ref={wrapRef}
            style={S.graphWrap}
            className="mg-graph"
            onPointerDownCapture={() => setGraphTouched(true)}
            onWheelCapture={() => setGraphTouched(true)}
          >
            {dims.w > 0 && dims.h > 0 ? (
              <MemoryGraphRenderer
                graphData={fgData}
                width={dims.w}
                height={dims.h}
                mode="global"
                selectedId={selected?.id}
                hoverId={hoverId}
                colorForNode={colorForNode}
                radiusForNode={radiusForNode}
                onNodeClick={(n) => openPanel(n, { resetLocalDepth: true })}
                onNodeHover={(n) => setHoverId(n ? n.id : null)}
                onBackgroundClick={() => { closePanel(); focusTopic(null); }}
                focusIds={topicFocus.ids}
                focusNonce={topicFocus.nonce}
              />
            ) : (
              <div style={S.center}>
                <div className="mg-orbit"><span /><span /><span /></div>
                <div style={S.centerText}>Laying out the graph…</div>
              </div>
            )}

            <div
              style={S.graphHint}
              className={`mg-graph-hint${graphTouched ? ' is-dismissed' : ''}`}
              aria-hidden={graphTouched ? 'true' : undefined}
            >
              <span className="mg-hint-pointer">Drag to pan · scroll to zoom · drag a note to move it</span>
              <span className="mg-hint-touch">Drag · pinch, double-tap or buttons to zoom · tap a note</span>
            </div>

            {topics.length > 0 && (
              <div style={S.legend} className={`mg-legend${legendOpen ? ' is-open' : ''}`}>
                <button
                  type="button"
                  className="mg-legend-toggle"
                  onClick={() => setLegendOpen((open) => !open)}
                  aria-expanded={legendOpen}
                  aria-controls="mg-legend-body"
                >
                  <span>{topicFocus.id ? (nodesById.get(topicFocus.id)?.title || 'Topic') : 'Topics'}</span>
                  <span className="mg-legend-count">{topics.length}</span>
                  <ChevronDown className="mg-legend-chevron" aria-hidden="true" />
                </button>
                <div id="mg-legend-body" className="mg-legend-body mg-scroll">
                  {topicFocus.id && (
                    <button type="button" style={S.legendRow} className="mg-legend-row mg-legend-clear" onClick={() => focusTopic(null)}>
                      <X aria-hidden="true" />
                      <span style={S.legendLabel}>Show all topics</span>
                    </button>
                  )}
                  {topics.map((topic) => (
                    <button
                      type="button"
                      key={topic.id}
                      style={S.legendRow}
                      className={`mg-legend-row${topicFocus.id === topic.id ? ' is-active' : ''}`}
                      aria-pressed={topicFocus.id === topic.id}
                      onMouseEnter={() => setHoverId(topic.id)}
                      onMouseLeave={() => setHoverId(null)}
                      onClick={() => focusTopic(topicFocus.id === topic.id ? null : topic)}
                    >
                      <span style={{ ...S.legendSwatch, background: topicColor(topic.id) }} />
                      <span style={S.legendLabel}>{topic.title}</span>
                      <span className="mg-legend-n">{topic.count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {status === 'ready' && view === 'home' && (
          <HomeView
            store={store}
            graph={graph}
            topics={topics}
            usageCounts={usageCounts}
            colorForNode={colorForNode}
            topicColor={topicColor}
            onOpenNode={openPanel}
            onShowTopic={showTopicOnGraph}
            onOpenActivity={() => selectView('activity')}
            searchShortcut={!selected && !settingsOpen}
          />
        )}

        {status === 'ready' && view === 'list' && (
          <MemoryList
            nodes={graph.nodes}
            usageCounts={usageCounts}
            sortKey={sortKey}
            onSort={setSortKey}
            colorForNode={colorForNode}
            topics={topics}
            topicColor={topicColor}
            onOpenNode={openPanel}
          />
        )}

        {status === 'ready' && view === 'activity' && (
          <ActivityView
            store={store}
            graph={graph}
            colorForNode={colorForNode}
            onOpenNode={openPanel}
            onOpenSettings={() => { setSettingsSection('agents'); setSettingsOpen(true); }}
          />
        )}
      </main>

      {detailPresentation === 'direct' && (pendingIntentId || intentError) && (
        <section className="mg-direct-pending" aria-live="polite" aria-label="Opening memory">
          {pendingIntentId ? (
            <>
              <div className="mg-orbit"><span /><span /><span /></div>
              <div style={S.centerText}>Opening memory…</div>
            </>
          ) : (
            <>
              <div style={S.errIcon}>!</div>
              <div style={S.centerTitle}>Memory unavailable</div>
              <div style={S.centerText}>{intentError}</div>
              <button type="button" className="mg-direct-back" onClick={closePanel}>
                Back to Memory
              </button>
            </>
          )}
        </section>
      )}

      {/* ----------------------------------------------------- note panel --- */}
      {selected && !pendingIntentId && !intentError && (
        <>
          {detailPresentation !== 'direct' && (
            <div style={S.scrim} className="mg-scrim" onClick={closePanel} role="presentation" aria-hidden="true" />
          )}
          <aside
            ref={panelRef}
            style={S.panel}
            className={`mg-panel${detailPresentation === 'direct' ? ' mg-panel--direct' : ''}`}
            role={detailPresentation === 'direct' ? 'region' : 'dialog'}
            aria-modal={detailPresentation === 'direct' ? undefined : 'true'}
            aria-labelledby="mg-panel-title"
          >
            <div style={{ ...S.panelAccent, background: colorForNode(selected) }} />
            <div style={S.panelHead} className="mg-panel-head">
              <div style={S.panelHeadMain}>
                <button
                  type="button"
                  style={S.nodeBackBtn}
                  className="mg-node-back"
                  onClick={goBackToPreviousNode}
                  disabled={!previousNodeVisit.node}
                  aria-label={previousNodeVisit.node
                    ? `Back to ${previousNodeVisit.node.title || previousNodeVisit.node.id}`
                    : 'No previously visited node'}
                  title={previousNodeVisit.node
                    ? `Back to ${previousNodeVisit.node.title || previousNodeVisit.node.id}`
                    : 'No previously visited node'}
                >
                  <ArrowLeft aria-hidden="true" />
                </button>
                <div style={{ minWidth: 0 }}>
                  <div style={S.panelTitle} id="mg-panel-title">{selected.title || selected.id}</div>
                  <div style={S.panelMetaLine}>
                    {selected.type === 'moc' ? <span>Topic</span> : selectedTopic ? (
                      <button type="button" className="mg-topic-chip" onClick={() => openPanel(selectedTopic)}>
                        <i style={{ background: topicColor(selectedTopic.id) }} aria-hidden="true" />
                        {selectedTopic.title || selectedTopic.id}
                      </button>
                    ) : <span>Not filed</span>}
                    <span>{effectiveReadCount(selected, usageCounts)} reads</span>
                    {noteState.status === 'ready' && (
                      <span>{Array.from(noteState.md).length.toLocaleString()} characters</span>
                    )}
                    {selectedUpdated && <span>{selectedUpdated}</span>}
                  </div>
                </div>
              </div>
              <div style={S.panelHeadActions}>
                <div style={S.tabToggle} role="tablist" aria-label="Note or local graph">
                  <button
                    id="mg-tab-text"
                    type="button"
                    ref={(node) => { detailTabRefs.current[0] = node; }}
                    className="mg-tab"
                    style={{ ...S.tabBtn, ...(detailTab === 'text' ? S.tabBtnActive : {}) }}
                    onClick={() => selectDetailTab('text')}
                    onKeyDown={(event) => onDetailTabKeyDown(event, 0)}
                    role="tab"
                    aria-selected={detailTab === 'text'}
                    aria-controls="mg-detail-panel"
                    tabIndex={detailTab === 'text' ? 0 : -1}
                    aria-label="Show note text"
                    title="Note text"
                  >
                    <TextGlyph />
                  </button>
                  <button
                    id="mg-tab-graph"
                    type="button"
                    ref={(node) => { detailTabRefs.current[1] = node; }}
                    className="mg-tab"
                    style={{ ...S.tabBtn, ...(detailTab === 'graph' ? S.tabBtnActive : {}) }}
                    onClick={() => selectDetailTab('graph')}
                    onKeyDown={(event) => onDetailTabKeyDown(event, 1)}
                    role="tab"
                    aria-selected={detailTab === 'graph'}
                    aria-controls="mg-detail-panel"
                    tabIndex={detailTab === 'graph' ? 0 : -1}
                    aria-label="Show local graph"
                    title="Local graph"
                  >
                    <NetworkGlyph />
                  </button>
                </div>
                <button
                  ref={panelCloseRef}
                  type="button"
                  style={S.closeBtn}
                  className="mg-close"
                  onClick={closePanel}
                  aria-label={detailPresentation === 'direct' ? 'Back to Memory' : 'Close'}
                  title={detailPresentation === 'direct' ? 'Back to Memory' : 'Close'}
                >×</button>
              </div>
            </div>

            {Array.isArray(selected.tags) && selected.tags.length > 0 && (
              <div style={S.tagRow} className="mg-tag-row">
                {selected.tags.map((t) => <span key={t} style={S.tag}>#{t}</span>)}
              </div>
            )}

            {/* Only the active pane mounts, so the local graph does no hidden
                layout work while the owner is reading the note. */}
            {detailTab === 'graph' && (
              <div style={S.detailBar} className="mg-detail-bar">
                <span style={S.localCount}>
                  {localGraphData.nodes.length} nodes · {localGraphData.links.length} links
                </span>
                <div style={S.depthToggle} aria-label="Local graph depth">
                  {[1, 2, 3, 4].map((d) => (
                    <button
                      key={d}
                      type="button"
                      style={{ ...S.depthBtn, ...(localDepth === d ? S.depthBtnActive : {}) }}
                      onClick={() => setLocalDepth(d)}
                      title={`${d} hop${d === 1 ? '' : 's'}`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div
              id="mg-detail-panel"
              className="mg-detail-body"
              role="tabpanel"
              aria-labelledby={detailTab === 'text' ? 'mg-tab-text' : 'mg-tab-graph'}
              style={S.detailBody}
            >
              {detailTab === 'text' ? (
                <div style={S.panelBody} className="mg-md mg-scroll" onClick={onNoteClick}>
                  {noteState.status === 'loading' && (
                    <div style={S.notePlaceholder}>
                      <div className="mg-skel" style={{ width: '70%' }} />
                      <div className="mg-skel" style={{ width: '95%' }} />
                      <div className="mg-skel" style={{ width: '88%' }} />
                      <div className="mg-skel" style={{ width: '60%' }} />
                    </div>
                  )}
                  {noteState.status === 'missing' && <div style={S.centerText}>No note body on disk for this entry.</div>}
                  {noteState.status === 'error' && <div style={S.centerText}>Couldn't load: {noteState.md}</div>}
                  {noteState.status === 'ready' && noteState.revalidating && (
                    <div style={S.mergePill} role="status" aria-live="polite">
                      <span style={S.mergeDot} aria-hidden="true" />
                      Merging latest…
                    </div>
                  )}
                  {noteState.status === 'ready' && (
                    <>
                      {noteSummary && (
                        <section
                          className="mg-note-summary"
                          aria-labelledby="mg-note-summary-heading"
                          style={{ '--topic': selected.type === 'moc' ? topicColor(selected.id) : colorForNode(selected) }}
                        >
                          <h2 id="mg-note-summary-heading">In short</h2>
                          <p>{noteSummary}</p>
                        </section>
                      )}
                      {noteHtml != null
                        ? <div dangerouslySetInnerHTML={{ __html: noteHtml }} />
                        : <pre style={S.pre}>{noteState.md}</pre>}
                      {relatedNotes.length > 0 && (
                        <section className="mg-related" aria-labelledby="mg-related-title">
                          <h3 id="mg-related-title">{selected.type === 'moc' ? 'In this topic' : 'Linked memories'}</h3>
                          {relatedNotes.map((node) => (
                            <button type="button" key={node.id} className="mg-home-row" onClick={() => openPanel(node)}>
                              <span className="mg-home-dot" style={{ background: colorForNode(node) }} aria-hidden="true" />
                              <span className="mg-home-row-main">
                                <span className="mg-home-row-title">{node.title || node.id}</span>
                                {node.description ? <span className="mg-home-row-sub">{node.description}</span> : null}
                              </span>
                            </button>
                          ))}
                        </section>
                      )}
                      <SupportingChats
                        refs={selected?.source_refs}
                        onOpenChat={openSupportingChat}
                      />
                    </>
                  )}
                </div>
              ) : (
                <div ref={localWrapRef} style={S.localGraphWrap} className="mg-local-graph">
                  {localDims.w > 0 && localDims.h > 0 && localGraphData.nodes.length > 0 ? (
                    <MemoryGraphRenderer
                      graphData={localGraphData}
                      width={localDims.w}
                      height={localDims.h}
                      mode="local"
                      selectedId={selected?.id}
                      hoverId={hoverId}
                      colorForNode={colorForNode}
                      radiusForNode={radiusForNode}
                      onNodeClick={(n) => openPanel(nodesById.get(n.id) || n)}
                      onNodeHover={(n) => setHoverId(n ? n.id : null)}
                    />
                  ) : (
                    <div style={S.localEmpty}>
                      Laying out local graph…
                    </div>
                  )}
                </div>
              )}
            </div>

            <div style={S.panelFoot} className="mg-panel-foot">
              <button type="button" className="mg-action mg-discuss" onClick={() => discuss(selected)}>
                <ChatGlyph />
                Discuss in a new chat
              </button>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
