import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Minus, Plus } from '@openai/apps-sdk-ui/components/Icon'
import { S } from '../constants.js'
import {
  clamp,
  cssVar,
  labelScore,
  nodeRadius,
  shouldShowScreenLabel,
} from '../domain.js'
import {
  MAX_ZOOM,
  MIN_ZOOM,
  midpoint,
  pinchRendererTransform,
  pointDistance,
  scaleRendererTransformAt,
} from './viewport.mjs'
import { clusterKeyOf, createSimulation, graphSignature } from './simulation.mjs'

// Canvas renderer for the Memory graph.
//
// One <canvas> replaces thousands of SVG elements: edges are batched into a
// few paths per colour, nodes into one path per colour, and labels are placed
// greedily so they never overlap. The force simulation (simulation.mjs) runs
// a few ticks per animation frame, so the graph settles visibly and dragging a
// note pulls its neighbours along. React only re-renders for prop changes and
// the zoom readout; pan, zoom, drag and simulation frames draw directly.
//
// Settled positions are cached in memory for the session and, for the global
// graph, in the app's own storage, so reopening Memory shows the finished
// layout at once. A changed graph warm-starts from the cached positions and
// only the new notes move into place.

const LAYOUT_CACHE_KEY = 'graph-layout.json';
const LAYOUT_CACHE_VERSION = 2;
const CACHE_WAIT_MS = 350;
const FRAME_TICK_BUDGET_MS = 7;

// ---------------------------------------------------------------- caching --

const sessionLayouts = new Map(); // cacheKey -> Map(id -> {x, y})
let persistedLoad = null; // Promise<void>
let persistTimer = 0;

function runtimeStorage() {
  try { return window.mobius?.storage || null; } catch { return null; }
}

// Load the saved global layout once per page; safe to call repeatedly.
export function preloadGraphLayoutCache() {
  if (persistedLoad) return persistedLoad;
  const store = runtimeStorage();
  if (!store?.get) {
    persistedLoad = Promise.resolve();
    return persistedLoad;
  }
  persistedLoad = Promise.resolve()
    .then(() => store.get(LAYOUT_CACHE_KEY))
    .then((saved) => {
      if (!saved || saved.v !== LAYOUT_CACHE_VERSION || !saved.positions) return;
      if (sessionLayouts.has('global')) return;
      const map = new Map();
      for (const [id, pair] of Object.entries(saved.positions)) {
        if (Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
          map.set(id, { x: pair[0], y: pair[1] });
        }
      }
      if (map.size) sessionLayouts.set('global', map);
    })
    .catch(() => {});
  return persistedLoad;
}

function rememberLayout(cacheKey, nodes, persist) {
  const map = new Map();
  for (const node of nodes) map.set(node.id, { x: node.x, y: node.y });
  sessionLayouts.set(cacheKey, map);
  if (!persist) return;
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const store = runtimeStorage();
    if (!store?.set) return;
    const positions = {};
    for (const [id, point] of map) {
      positions[id] = [Math.round(point.x * 10) / 10, Math.round(point.y * 10) / 10];
    }
    Promise.resolve()
      .then(() => store.set(LAYOUT_CACHE_KEY, {
        v: LAYOUT_CACHE_VERSION,
        saved_at: new Date().toISOString(),
        positions,
      }))
      .catch(() => {});
  }, 600);
}

function prefersReducedMotion() {
  try { return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true; } catch { return false; }
}

function readTheme() {
  const font = cssVar('--font') || 'system-ui, sans-serif';
  return {
    text: cssVar('--text') || '#e8e8e8',
    muted: cssVar('--muted') || '#999',
    bg: cssVar('--bg') || '#111',
    accent: cssVar('--accent') || '#8b5cf6',
    font,
  };
}

// --------------------------------------------------------------- component --

export function MemoryGraphRenderer({
  graphData,
  width,
  height,
  mode,
  selectedId,
  hoverId,
  colorForNode,
  radiusForNode,
  onNodeClick,
  onNodeHover,
  onBackgroundClick,
}) {
  const local = mode === 'local';
  const canvasRef = useRef(null);
  const transformRef = useRef({ x: width / 2, y: height / 2, k: 1 });
  const viewTouchedRef = useRef(false);
  const animRef = useRef(null);
  const rafRef = useRef(0);
  const visibleRef = useRef(true);
  const interactionRef = useRef(null);
  const pointersRef = useRef(new Map());
  const latestRef = useRef({});
  const themeRef = useRef(null);
  const textWidthCache = useRef(new Map());
  const keyboardRef = useRef({ id: null, visible: false });
  const [retryKey, setRetryKey] = useState(0);
  const [cacheReady, setCacheReady] = useState(local || sessionLayouts.has('global'));
  const [zoomK, setZoomK] = useState(1);
  const [fitK, setFitK] = useState(1);
  const [drawError, setDrawError] = useState(null);
  const [announce, setAnnounce] = useState('');
  const [themeTick, setThemeTick] = useState(0);

  latestRef.current = {
    selectedId, hoverId, onNodeClick, onNodeHover, onBackgroundClick, width, height,
  };

  // Wait briefly for the saved layout so the first frame is the finished one.
  useEffect(() => {
    if (cacheReady) return undefined;
    let live = true;
    const timer = setTimeout(() => { if (live) setCacheReady(true); }, CACHE_WAIT_MS);
    preloadGraphLayoutCache().then(() => { if (live) setCacheReady(true); });
    return () => { live = false; clearTimeout(timer); };
  }, [cacheReady]);

  // Theme changes repaint with fresh colours.
  useEffect(() => {
    themeRef.current = readTheme();
    const refresh = () => {
      themeRef.current = readTheme();
      setThemeTick((value) => value + 1);
    };
    let observer = null;
    try {
      observer = new MutationObserver(refresh);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    } catch {}
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', refresh);
    return () => {
      observer?.disconnect();
      media?.removeEventListener?.('change', refresh);
    };
  }, []);

  // ---- scene ------------------------------------------------------------
  const scene = useMemo(() => {
    if (!cacheReady) return null;
    try {
      const graph = normalizeRendererGraphData(graphData);
      const signature = graphSignature(graph.nodes, graph.links);
      const cacheKey = local ? `local:${signature}` : 'global';
      const radius = (node) => safeRendererRadius(radiusForNode, node);
      const sim = createSimulation(graph.nodes, graph.links, {
        mode: local ? 'local' : 'global',
        radius,
        cached: sessionLayouts.get(cacheKey),
      });
      if (prefersReducedMotion()) {
        sim.run(500);
      } else if (sim.alpha >= 0.99) {
        // Cold start: a short synchronous warm-up removes the initial jitter;
        // the rest of the settling is animated.
        const started = performance.now();
        while (performance.now() - started < 24 && sim.ticks < 40) sim.tick(1);
      }
      const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
      const neighbors = buildRendererNeighborMap(graph.links);
      const ranks = buildLabelRankMap(graph.nodes);
      const linkIdx = graph.links.map((link) => ({
        s: nodesById.get(link.sourceId),
        t: nodesById.get(link.targetId),
        kind: link.kind,
        sameCluster: clusterKeyOf(nodesById.get(link.sourceId)) === clusterKeyOf(nodesById.get(link.targetId)),
      }));
      return {
        graph, sim, signature, cacheKey, nodesById, neighbors, ranks, links: linkIdx,
        indexById: new Map(graph.nodes.map((node, index) => [node.id, index])),
        savedAtTick: sim.settled ? sim.ticks : -1,
        error: null,
      };
    } catch (error) {
      return { error };
    }
  }, [graphData, local, radiusForNode, retryKey, cacheReady]);

  // Node colours resolve once per graph/theme, not once per frame.
  const colors = useMemo(() => {
    const map = new Map();
    if (!scene?.graph) return map;
    for (const node of scene.graph.nodes) map.set(node.id, safeRendererColor(colorForNode, node));
    return map;
  }, [scene, colorForNode, themeTick]);

  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const colorsRef = useRef(colors);
  colorsRef.current = colors;

  const fitFor = useCallback((nodes, w, h) => computeRendererFitTransform(nodes, w, h, {
    padding: local ? 30 : Math.min(64, Math.max(20, Math.min(w, h) * 0.06)),
    minScale: MIN_ZOOM,
    maxScale: local ? 1.5 : 1.25,
  }), [local]);

  // ---- drawing -----------------------------------------------------------
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const current = sceneRef.current;
    if (!canvas || !current?.graph) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width: w, height: h, hoverId: hov, selectedId: sel } = latestRef.current;
    const dpr = canvas.width / Math.max(1, w);
    const theme = themeRef.current || readTheme();
    const t = transformRef.current;
    const k = t.k || 1;
    const nodes = current.graph.nodes;
    const radii = current.sim.radii;
    const nodeColors = colorsRef.current;
    const focusId = hov && current.nodesById.has(hov) ? hov : null;
    const focusSet = focusId ? current.neighbors.get(focusId) : null;
    const inFocus = (id) => !focusId || id === focusId || focusSet?.has(id);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * t.x, dpr * t.y);

    // Visible world rectangle, with a margin for radii and strokes.
    const margin = 40 / k;
    const vx0 = -t.x / k - margin;
    const vy0 = -t.y / k - margin;
    const vx1 = (w - t.x) / k + margin;
    const vy1 = (h - t.y) / k + margin;
    const visible = (node) => node.x >= vx0 && node.x <= vx1 && node.y >= vy0 && node.y <= vy1;

    // Edges: batched by colour. Links inside a topic take the topic colour;
    // links across topics stay faint so the islands read clearly.
    ctx.lineCap = 'round';
    const groups = new Map();
    const highlighted = [];
    for (const link of current.links) {
      const { s, t: tg } = link;
      if (!s || !tg) continue;
      if (!visible(s) && !visible(tg)) {
        // Both ends offscreen: only draw if the segment crosses the view.
        if ((s.x < vx0 && tg.x < vx0) || (s.x > vx1 && tg.x > vx1)
          || (s.y < vy0 && tg.y < vy0) || (s.y > vy1 && tg.y > vy1)) continue;
      }
      if (focusId && (s.id === focusId || tg.id === focusId)) {
        highlighted.push(link);
        continue;
      }
      const key = link.sameCluster ? nodeColors.get(s.id) || theme.muted : '';
      let path = groups.get(key);
      if (!path) { path = []; groups.set(key, path); }
      path.push(link);
    }
    const dimFactor = focusId ? 0.18 : 1;
    for (const [key, list] of groups) {
      ctx.beginPath();
      for (const { s, t: tg } of list) {
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(tg.x, tg.y);
      }
      if (key) {
        ctx.strokeStyle = key;
        ctx.globalAlpha = (local ? 0.5 : 0.3) * dimFactor;
        ctx.lineWidth = (local ? 1.1 : 0.85) / k;
      } else {
        ctx.strokeStyle = theme.text;
        ctx.globalAlpha = (local ? 0.24 : 0.075) * dimFactor;
        ctx.lineWidth = 0.7 / k;
      }
      ctx.stroke();
    }
    if (highlighted.length) {
      ctx.beginPath();
      for (const { s, t: tg } of highlighted) {
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(tg.x, tg.y);
      }
      ctx.strokeStyle = theme.accent;
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = 1.5 / k;
      ctx.stroke();
    }

    // Nodes: one path per (colour, focus) bucket. Tiny circles keep a
    // minimum on-screen size so the far-zoomed map still reads as dots.
    const minR = 1.4 / k;
    const buckets = new Map();
    const hubs = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!visible(node)) continue;
      const key = `${nodeColors.get(node.id) || theme.muted}|${inFocus(node.id) ? 1 : 0}`;
      let list = buckets.get(key);
      if (!list) { list = []; buckets.set(key, list); }
      list.push(i);
      if (node.type === 'moc') hubs.push(i);
    }
    for (const [key, list] of buckets) {
      const bar = key.lastIndexOf('|');
      ctx.fillStyle = key.slice(0, bar);
      ctx.globalAlpha = key.endsWith('|1') ? 1 : 0.16;
      ctx.beginPath();
      for (const i of list) {
        const node = nodes[i];
        const r = Math.max(minR, radii[i]);
        ctx.moveTo(node.x + r, node.y);
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      }
      ctx.fill();
    }
    if (hubs.length) {
      ctx.beginPath();
      for (const i of hubs) {
        const node = nodes[i];
        const r = Math.max(minR, radii[i]) + 2.2 / k;
        ctx.moveTo(node.x + r, node.y);
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      }
      ctx.strokeStyle = theme.text;
      ctx.globalAlpha = focusId ? 0.12 : 0.42;
      ctx.lineWidth = 1.1 / k;
      ctx.stroke();
    }

    const ring = (id, width, alpha, gap, halo) => {
      const node = current.nodesById.get(id);
      if (!node) return;
      const r = Math.max(minR, radii[current.indexById.get(id)]) + gap / k;
      if (halo) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 7 / k, 0, Math.PI * 2);
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.16;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      ctx.strokeStyle = theme.accent;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width / k;
      ctx.stroke();
    };
    if (sel) ring(sel, 2, 0.95, 3, true);
    if (focusId && focusId !== sel) ring(focusId, 1.6, 0.9, 2.5, false);
    const kb = keyboardRef.current;
    if (kb.visible && kb.id) ring(kb.id, 2.4, 1, 6, false);

    // Labels in screen space, highest rank first, skipping any that would
    // overlap a label already placed.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    const compact = w < 600;
    const forced = [];
    const ranked = [];
    for (const node of nodes) {
      const sx = node.x * k + t.x;
      const sy = node.y * k + t.y;
      if (sx < -120 || sx > w + 120 || sy < -40 || sy > h + 40) continue;
      const rank = current.ranks.get(node.id) ?? 9999;
      const isForced = node.id === hov || node.id === sel || node.localDepth === 0
        || (kb.visible && node.id === kb.id);
      if (isForced) { forced.push(node); continue; }
      if (focusId && !inFocus(node.id)) continue;
      const neighborOfFocus = focusId && focusSet?.has(node.id) && k >= 0.6;
      if (neighborOfFocus || shouldShowScreenLabel(node, k, rank, {
        mode, compact, hoverId: hov, selectedId: sel,
      })) ranked.push({ node, rank });
    }
    ranked.sort((a, b) => a.rank - b.rank);
    const placed = [];
    const maxLabels = compact ? 18 : 48;
    const drawLabel = (node, strong, force) => {
      const r = Math.max(minR, radii[current.indexById.get(node.id)]) * k;
      const sx = node.x * k + t.x;
      const sy = node.y * k + t.y + r + 4;
      const label = truncateGraphLabel(node.title || node.id);
      const size = strong ? 12.5 : 12;
      const font = `${strong ? 650 : 560} ${size}px ${theme.font}`;
      const cacheKey = `${font}|${label}`;
      let textW = textWidthCache.current.get(cacheKey);
      if (textW == null) {
        ctx.font = font;
        textW = ctx.measureText(label).width;
        textWidthCache.current.set(cacheKey, textW);
      }
      const bw = textW + 14;
      const bh = 21;
      const box = { x0: sx - bw / 2, y0: sy, x1: sx + bw / 2, y1: sy + bh };
      if (!force) {
        for (const other of placed) {
          if (box.x0 < other.x1 + 3 && box.x1 > other.x0 - 3 && box.y0 < other.y1 + 2 && box.y1 > other.y0 - 2) return;
        }
      }
      placed.push(box);
      ctx.font = font;
      ctx.beginPath();
      roundRect(ctx, box.x0, box.y0, bw, bh, 7);
      ctx.fillStyle = theme.bg;
      ctx.globalAlpha = strong ? 0.9 : 0.78;
      ctx.fill();
      ctx.strokeStyle = strong && force ? theme.accent : theme.text;
      ctx.globalAlpha = strong && force ? 0.55 : 0.16;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = theme.text;
      ctx.globalAlpha = strong ? 1 : 0.82;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy + bh / 2 + 0.5);
    };
    for (const node of forced) drawLabel(node, true, true);
    let count = 0;
    for (const { node } of ranked) {
      if (count >= maxLabels) break;
      const before = placed.length;
      drawLabel(node, node.type === 'moc', false);
      if (placed.length > before) count += 1;
    }
    ctx.globalAlpha = 1;
  }, [mode]);

  // ---- frame loop ----------------------------------------------------------
  const frame = useCallback(() => {
    rafRef.current = 0;
    const current = sceneRef.current;
    if (!current?.graph || !visibleRef.current) return;
    let again = false;
    const now = performance.now();
    const { sim } = current;

    if (!sim.settled) {
      const started = performance.now();
      let ticks = 0;
      do { sim.tick(1); ticks += 1; } while (
        !sim.settled && ticks < 4 && performance.now() - started < FRAME_TICK_BUDGET_MS
      );
      again = true;
    } else if (current.savedAtTick !== sim.ticks) {
      current.savedAtTick = sim.ticks;
      rememberLayout(current.cacheKey, current.graph.nodes, !local);
    }

    const anim = animRef.current;
    if (anim) {
      const p = clamp((now - anim.start) / anim.duration, 0, 1);
      const e = 1 - Math.pow(1 - p, 3);
      transformRef.current = {
        x: anim.from.x + (anim.to.x - anim.from.x) * e,
        y: anim.from.y + (anim.to.y - anim.from.y) * e,
        k: anim.from.k + (anim.to.k - anim.from.k) * e,
      };
      if (p >= 1) animRef.current = null; else again = true;
    } else if (!viewTouchedRef.current && !sim.settled) {
      // Follow the settling graph until the reader takes over the view.
      const { width: w, height: h } = latestRef.current;
      const fit = fitFor(current.graph.nodes, w, h);
      const cur = transformRef.current;
      transformRef.current = {
        x: cur.x + (fit.x - cur.x) * 0.12,
        y: cur.y + (fit.y - cur.y) * 0.12,
        k: cur.k + (fit.k - cur.k) * 0.12,
      };
    }

    try {
      draw();
    } catch (error) {
      setDrawError(error);
      return;
    }
    const k = transformRef.current.k;
    setZoomK((prev) => (Math.abs(prev - k) > 0.004 ? k : prev));
    if (again) rafRef.current = requestAnimationFrame(frame);
  }, [draw, fitFor, local]);

  const invalidate = useCallback(() => {
    if (!rafRef.current && visibleRef.current) rafRef.current = requestAnimationFrame(frame);
  }, [frame]);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  }, []);

  // Pause all drawing and simulation while the app is hidden.
  useEffect(() => {
    const apply = (visible) => {
      visibleRef.current = visible !== false;
      if (visibleRef.current) invalidate();
      else if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0; }
    };
    let stop = null;
    try { stop = window.mobius?.onVisibilityChange?.(apply); } catch {}
    const onDoc = () => apply(!document.hidden && window.mobius?.visible !== false);
    if (typeof stop !== 'function') document.addEventListener('visibilitychange', onDoc);
    return () => {
      if (typeof stop === 'function') stop();
      else document.removeEventListener('visibilitychange', onDoc);
    };
  }, [invalidate]);

  // New scene: reset the view to fit it.
  useEffect(() => {
    if (!scene?.graph) return;
    animRef.current = null;
    interactionRef.current = null;
    pointersRef.current.clear();
    viewTouchedRef.current = false;
    const fit = fitFor(scene.graph.nodes, width, height);
    transformRef.current = fit;
    setFitK(fit.k);
    const ids = scene.graph.nodes;
    if (!ids.some((node) => node.id === keyboardRef.current.id)) {
      keyboardRef.current.id = (ids.find((node) => node.id === selectedId) || ids[0])?.id || null;
    }
    invalidate();
    // width/height deliberately omitted: resizing is handled below.
  }, [scene]); // eslint-disable-line react-hooks/exhaustive-deps

  // Size the backing store for the device pixel ratio.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    const current = sceneRef.current;
    if (current?.graph) {
      const fit = fitFor(current.graph.nodes, width, height);
      setFitK(fit.k);
      if (!viewTouchedRef.current) transformRef.current = fit;
    }
    invalidate();
  }, [width, height, scene, fitFor, invalidate]);

  useEffect(() => { invalidate(); }, [hoverId, selectedId, colors, invalidate]);

  // Non-passive wheel so zooming never scrolls the page behind.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const point = pointFromClient(event.clientX, event.clientY);
      const speed = event.ctrlKey ? 0.01 : event.deltaMode === 1 ? 0.05 : 0.0018;
      zoomAt(point, Math.exp(-event.deltaY * speed), false);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }); // re-bind each render: cheap, and always sees fresh closures

  // ---- interaction -------------------------------------------------------
  function pointFromClient(clientX, clientY) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left) * (width / Math.max(1, rect.width)),
      y: (clientY - rect.top) * (height / Math.max(1, rect.height)),
    };
  }

  function nodeAt(point, slop) {
    const current = sceneRef.current;
    if (!current?.graph) return null;
    const t = transformRef.current;
    const wx = (point.x - t.x) / t.k;
    const wy = (point.y - t.y) / t.k;
    let best = null;
    let bestScore = Infinity;
    const nodes = current.graph.nodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const reach = Math.max(current.sim.radii[i], 1.4 / t.k) + slop / t.k;
      const d = Math.hypot(node.x - wx, node.y - wy);
      if (d > reach) continue;
      const score = d / reach;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    return best;
  }

  function setTransform(next, animate) {
    animRef.current = null;
    if (animate && !prefersReducedMotion()) {
      animRef.current = {
        from: { ...transformRef.current }, to: next, start: performance.now(), duration: 220,
      };
    } else {
      transformRef.current = next;
    }
    invalidate();
  }

  function zoomAt(point, factor, animate = true) {
    viewTouchedRef.current = true;
    const base = animRef.current?.to || transformRef.current;
    const nextScale = clamp(base.k * factor, MIN_ZOOM, MAX_ZOOM);
    if (nextScale === base.k) return;
    setTransform(scaleRendererTransformAt(base, point, nextScale), animate);
  }

  const resetView = () => {
    const current = sceneRef.current;
    if (!current?.graph) return;
    viewTouchedRef.current = false;
    setTransform(fitFor(current.graph.nodes, width, height), true);
  };

  const onPointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas || pointersRef.current.size >= 2) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    keyboardRef.current.visible = false;
    const point = pointFromClient(event.clientX, event.clientY);
    try { canvas.setPointerCapture(event.pointerId); } catch {}
    pointersRef.current.set(event.pointerId, point);
    animRef.current = null;

    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.entries()];
      releaseDraggedNode();
      interactionRef.current = {
        kind: 'pinch',
        ids: [a[0], b[0]],
        startCenter: midpoint(a[1], b[1]),
        startDistance: Math.max(1, pointDistance(a[1], b[1])),
        startTransform: { ...transformRef.current },
      };
      viewTouchedRef.current = true;
      return;
    }

    const node = nodeAt(point, event.pointerType === 'mouse' ? 6 : 16);
    if (node) {
      keyboardRef.current.id = node.id;
      latestRef.current.onNodeHover?.(node);
    }
    interactionRef.current = {
      kind: node ? 'node' : 'pan',
      pointerId: event.pointerId,
      node,
      startPoint: point,
      startTransform: { ...transformRef.current },
      startedAt: performance.now(),
      moved: false,
      threshold: event.pointerType === 'mouse' ? 3 : 7,
    };
  };

  function releaseDraggedNode() {
    const interaction = interactionRef.current;
    if (interaction?.kind === 'node' && interaction.dragging && interaction.node) {
      interaction.node.fx = null;
      interaction.node.fy = null;
      const sim = sceneRef.current?.sim;
      if (sim) sim.alphaTarget = 0;
    }
  }

  const onPointerMove = (event) => {
    const point = pointFromClient(event.clientX, event.clientY);
    if (!pointersRef.current.has(event.pointerId)) {
      // Plain hover (mouse or pen without a press).
      if (event.pointerType === 'touch') return;
      const node = nodeAt(point, 6);
      const canvas = canvasRef.current;
      if (canvas) canvas.style.cursor = node ? 'pointer' : 'grab';
      if ((node?.id || null) !== (latestRef.current.hoverId || null)) {
        latestRef.current.onNodeHover?.(node || null);
      }
      return;
    }
    event.preventDefault();
    pointersRef.current.set(event.pointerId, point);
    const interaction = interactionRef.current;
    if (!interaction) return;

    if (interaction.kind === 'pinch') {
      const a = pointersRef.current.get(interaction.ids[0]);
      const b = pointersRef.current.get(interaction.ids[1]);
      if (!a || !b) return;
      transformRef.current = pinchRendererTransform(
        interaction.startTransform,
        interaction.startCenter,
        midpoint(a, b),
        pointDistance(a, b) / interaction.startDistance,
      );
      invalidate();
      return;
    }
    if (interaction.pointerId !== event.pointerId) return;
    const distance = Math.hypot(point.x - interaction.startPoint.x, point.y - interaction.startPoint.y);
    if (!interaction.moved && distance < interaction.threshold) return;
    interaction.moved = true;

    if (interaction.kind === 'pan') {
      viewTouchedRef.current = true;
      if (canvasRef.current) canvasRef.current.style.cursor = 'grabbing';
      transformRef.current = {
        ...interaction.startTransform,
        x: interaction.startTransform.x + point.x - interaction.startPoint.x,
        y: interaction.startTransform.y + point.y - interaction.startPoint.y,
      };
      invalidate();
      return;
    }

    // Dragging a note pins it under the pointer and gently reheats the
    // simulation so its neighbours follow.
    const t = transformRef.current;
    const node = interaction.node;
    const sim = sceneRef.current?.sim;
    node.fx = (point.x - t.x) / t.k;
    node.fy = (point.y - t.y) / t.k;
    node.x = node.fx;
    node.y = node.fy;
    if (sim) {
      sim.alphaTarget = 0.22;
      sim.reheat(0.22);
    }
    interaction.dragging = true;
    viewTouchedRef.current = true;
    invalidate();
  };

  const finishPointer = (event, cancelled) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.delete(event.pointerId);
    try { canvasRef.current?.releasePointerCapture(event.pointerId); } catch {}
    const interaction = interactionRef.current;
    if (!interaction) return;

    if (interaction.kind === 'pinch') {
      const remaining = [...pointersRef.current.entries()][0];
      interactionRef.current = remaining ? {
        kind: 'pan',
        pointerId: remaining[0],
        startPoint: remaining[1],
        startTransform: { ...transformRef.current },
        startedAt: performance.now(),
        moved: true,
        threshold: 0,
      } : null;
      return;
    }
    if (interaction.pointerId !== event.pointerId) return;
    releaseDraggedNode();
    interactionRef.current = null;
    if (canvasRef.current) canvasRef.current.style.cursor = '';
    invalidate();
    if (cancelled) return;
    if (interaction.kind === 'pan') {
      if (!interaction.moved) latestRef.current.onBackgroundClick?.();
      return;
    }
    const isClick = !interaction.moved && performance.now() - interaction.startedAt < 600;
    if (isClick && interaction.node) latestRef.current.onNodeClick?.(interaction.node);
    if (event.pointerType === 'touch') latestRef.current.onNodeHover?.(null);
  };

  const onPointerLeave = (event) => {
    if (event.pointerType === 'touch') return;
    if (!pointersRef.current.size) latestRef.current.onNodeHover?.(null);
  };

  // Keyboard: arrows move to the nearest note in that direction, Enter opens,
  // Escape closes, + / - zoom, 0 resets.
  const focusKeyboardNode = (node) => {
    if (!node) return;
    keyboardRef.current = { id: node.id, visible: true };
    latestRef.current.onNodeHover?.(node);
    setAnnounce(graphNodeAriaLabel(node));
    const t = transformRef.current;
    const sx = node.x * t.k + t.x;
    const sy = node.y * t.k + t.y;
    if (sx < 40 || sx > width - 40 || sy < 40 || sy > height - 80) {
      viewTouchedRef.current = true;
      setTransform({ k: t.k, x: width / 2 - node.x * t.k, y: height / 2 - node.y * t.k }, true);
    }
    invalidate();
  };

  const onKeyDown = (event) => {
    const current = sceneRef.current;
    if (!current?.graph?.nodes.length) return;
    const nodes = current.graph.nodes;
    const active = current.nodesById.get(keyboardRef.current.id) || null;
    const center = { x: width / 2, y: height / 2 };
    const key = event.key;
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (active) latestRef.current.onNodeClick?.(active);
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      latestRef.current.onBackgroundClick?.();
      return;
    }
    if (key === '+' || key === '=') { event.preventDefault(); zoomAt(center, 1.35); return; }
    if (key === '-' || key === '_') { event.preventDefault(); zoomAt(center, 1 / 1.35); return; }
    if (key === '0') { event.preventDefault(); resetView(); return; }
    if (key === 'Home' || key === 'End') {
      event.preventDefault();
      const order = [...nodes].sort((a, b) => (current.ranks.get(a.id) ?? 0) - (current.ranks.get(b.id) ?? 0));
      focusKeyboardNode(key === 'Home' ? order[0] : order[order.length - 1]);
      return;
    }
    const dirs = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
    const dir = dirs[key];
    if (!dir) return;
    event.preventDefault();
    if (!active) { focusKeyboardNode(nodes[0]); return; }
    if (!keyboardRef.current.visible) { focusKeyboardNode(active); return; }
    let best = null;
    let bestScore = Infinity;
    for (const node of nodes) {
      if (node === active) continue;
      const dx = node.x - active.x;
      const dy = node.y - active.y;
      const along = dx * dir[0] + dy * dir[1];
      if (along <= 0) continue;
      const across = Math.abs(dx * dir[1] - dy * dir[0]);
      if (across > along * 1.6) continue;
      const score = along + across * 2.2;
      if (score < bestScore) { bestScore = score; best = node; }
    }
    if (best) focusKeyboardNode(best);
  };

  // ---- render ------------------------------------------------------------
  const failure = scene?.error || drawError;
  useEffect(() => {
    if (!failure) return;
    console.error('[Memory] graph render failed', failure);
    try {
      window.mobius?.signal?.('error', {
        phase: 'graph_layout',
        renderer: 'canvas',
        mode,
        node_count: Array.isArray(graphData?.nodes) ? graphData.nodes.length : 0,
        message: String(failure?.message || failure).slice(0, 300),
      });
    } catch {}
  }, [failure, graphData, mode]);

  if (failure) {
    return (
      <div style={S.graphError} role="alert" aria-live="polite">
        <div style={S.graphErrorTitle}>Graph unavailable</div>
        <div style={S.graphErrorText}>
          Switch to {local ? 'Text' : 'List'} to keep browsing, or
          try laying out the graph again.
        </div>
        <button
          type="button"
          style={S.graphRetryBtn}
          onClick={() => { setDrawError(null); setRetryKey((value) => value + 1); }}
        >
          Retry graph
        </button>
      </div>
    );
  }

  const nodeCount = scene?.graph?.nodes.length || 0;
  const zoomPercent = Math.round((zoomK / Math.max(0.001, fitK)) * 100);
  const label = local ? 'Local note graph' : 'Memory graph';

  return (
    <>
      <canvas
        ref={canvasRef}
        style={S.svgGraph}
        className="mg-graph-canvas"
        tabIndex={0}
        role="application"
        aria-roledescription="graph"
        aria-label={`${label}, ${nodeCount} notes. Arrow keys move between notes, Enter opens one, Escape closes it, plus and minus zoom.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
        onPointerLeave={onPointerLeave}
        onDoubleClick={(event) => zoomAt(pointFromClient(event.clientX, event.clientY), 1.6)}
        onKeyDown={onKeyDown}
        onFocus={() => invalidate()}
        onBlur={() => {
          keyboardRef.current.visible = false;
          if (!pointersRef.current.size) latestRef.current.onNodeHover?.(null);
          invalidate();
        }}
      />
      <div className="mg-sr-only" aria-live="polite">{announce}</div>
      <div className="mg-graph-controls" role="group" aria-label="Graph zoom controls">
        <button
          type="button"
          className="mg-graph-control"
          aria-label="Zoom out"
          title="Zoom out"
          onClick={() => zoomAt({ x: width / 2, y: height / 2 }, 1 / 1.35)}
          disabled={zoomK <= MIN_ZOOM + 0.001}
        >
          <Minus aria-hidden="true" />
        </button>
        <button
          type="button"
          className="mg-graph-control mg-graph-reset"
          aria-label={`Fit graph to view. Current zoom ${zoomPercent}%`}
          title="Fit to view"
          onClick={resetView}
        >
          {zoomPercent}%
        </button>
        <button
          type="button"
          className="mg-graph-control"
          aria-label="Zoom in"
          title="Zoom in"
          onClick={() => zoomAt({ x: width / 2, y: height / 2 }, 1.35)}
          disabled={zoomK >= MAX_ZOOM - 0.001}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

// ------------------------------------------------------------ pure helpers --

// Synchronous full layout; used by tests and anything that needs final
// positions without animation.
export function layoutRendererGraphData(graphData = {}, _width = 0, _height = 0, opts = {}) {
  const graph = normalizeRendererGraphData(graphData);
  if (graph.nodes.length < 1) return graph;
  const sim = createSimulation(graph.nodes, graph.links, {
    mode: opts.mode === 'local' ? 'local' : 'global',
    radius: (node) => safeRendererRadius(opts.radiusForNode, node),
    cached: opts.cached,
  });
  sim.run(opts.maxTicks ?? 400);
  return graph;
}

export function normalizeRendererGraphData(graphData = {}) {
  const rawNodes = Array.isArray(graphData.nodes) ? graphData.nodes : [];
  const rawLinks = Array.isArray(graphData.links) ? graphData.links : [];
  const seen = new Set();
  // Clone so layout coordinates never leak into the caller's graph; the
  // first occurrence of a duplicated id wins. Every node gets a finite start
  // so callers that read positions before a simulation runs never see NaN.
  const nodes = rawNodes
    .filter((node) => {
      if (!node?.id || seen.has(node.id)) return false;
      seen.add(node.id);
      return true;
    })
    .map((node) => ({
      ...node,
      x: Number.isFinite(node.x) ? node.x : 0,
      y: Number.isFinite(node.y) ? node.y : 0,
    }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const links = rawLinks
    .map((link) => {
      const sourceId = typeof link.source === 'object' ? link.source?.id : link.source;
      const targetId = typeof link.target === 'object' ? link.target?.id : link.target;
      const source = byId.get(sourceId);
      const target = byId.get(targetId);
      if (!source || !target) return null;
      return { ...link, source, target, sourceId, targetId };
    })
    .filter(Boolean);
  return { nodes, links };
}

export function computeRendererFitTransform(nodes = [], width = 0, height = 0, opts = {}) {
  const finiteNodes = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
  const padding = Number.isFinite(opts.padding) ? opts.padding : 64;
  const minScale = Number.isFinite(opts.minScale) ? opts.minScale : 0.35;
  const maxScale = Number.isFinite(opts.maxScale) ? opts.maxScale : 1.15;
  if (!finiteNodes.length || width <= 0 || height <= 0) {
    return { x: width / 2, y: height / 2, k: 1 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of finiteNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  const graphW = Math.max(1, maxX - minX);
  const graphH = Math.max(1, maxY - minY);
  const scale = clamp(
    Math.min(
      Math.max(1, width - padding * 2) / graphW,
      Math.max(1, height - padding * 2) / graphH,
    ),
    minScale,
    maxScale,
  );
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return {
    x: width / 2 - centerX * scale,
    y: height / 2 - centerY * scale,
    k: scale,
  };
}

function buildRendererNeighborMap(links = []) {
  const map = new Map();
  const add = (a, b) => {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a).add(b);
  };
  for (const link of links) {
    const source = link.sourceId ?? link.source?.id ?? link.source;
    const target = link.targetId ?? link.target?.id ?? link.target;
    if (!source || !target) continue;
    add(source, target);
    add(target, source);
  }
  return map;
}

function buildLabelRankMap(nodes = []) {
  const ranked = [...nodes]
    .map((node) => ({ node, score: labelScore(node) }))
    .sort((a, b) => b.score - a.score);
  return new Map(ranked.map(({ node }, index) => [node.id, index]));
}

function roundRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function safeRendererRadius(radiusForNode, node) {
  try {
    const radius = radiusForNode?.(node) ?? nodeRadius(node);
    return Number.isFinite(radius) ? clamp(radius, 3, 40) : nodeRadius(node);
  } catch {
    return nodeRadius(node);
  }
}

function safeRendererColor(colorForNode, node) {
  try {
    return colorForNode?.(node) || cssVar('--muted');
  } catch {
    return cssVar('--muted');
  }
}

function truncateGraphLabel(label) {
  const text = String(label || '');
  if (text.length <= 34) return text;
  return `${text.slice(0, 31).trimEnd()}…`;
}

export function graphNodeAriaLabel(node) {
  const title = String(node.title || node.id || 'Untitled note');
  if (node.type === 'moc') return `${title}, map of content`;
  if (node.localDepth === 0) return `${title}, current note`;
  return `${title}, memory note`;
}
