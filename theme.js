export const CSS = `
/* The frame, header, tabs, search, buttons, rows, cards and messages come from
   @mobius/ui. This sheet holds what is Memory's own: the graph, the note
   reader, the list's columns, and the window or drawer around them. */
.mg-body { display: flex; flex-direction: column; overflow: hidden; }
.mg-view { flex: 1; min-height: 0; position: relative; overflow: hidden; }
.mg-center { position: absolute; inset: 0; margin: auto; }
.mg-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; }
.mg-empty .m-state { min-height: 0; padding-block: 16px 0; }
.mg-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
.mg-clip { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-quiet { margin: 0; max-width: 56ch; color: var(--muted); font-size: 14px; line-height: 1.5; }

/* mobius-ui:Focus v1 -- shared keyboard focus ring (WCAG 2.4.7); never bare outline:none */
:where(button,a,input,textarea,select,summary,[role="button"],[tabindex]:not([tabindex="-1"])):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
/* /mobius-ui:Focus */

.mg-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}

/* The graph fills the frame, so the header spans it too and keeps the views in
   its middle; a narrow frame gives them a row of their own. */
.mg-app-header.m-app-header { padding-block: calc(var(--mobius-safe-top, 0px)) 0; padding-inline: var(--m-pad-page, 16px); row-gap: 0; box-shadow: inset 0 -1px 0 var(--border-light, var(--border)); }
.mg-app-header .m-app-header__lead { min-height: 56px; }
.mg-app-header .m-app-header__below { align-self: stretch; padding-top: 0; }
.mg-app-header .m-app-header__actions { flex-basis: auto; }
.mg-app-header .m-app-header__actions > :last-child { margin-right: -9px; }
.mg-app-header .m-btn[aria-expanded="true"] { background: var(--sel-fill, var(--surface-2)); color: var(--text); }
.mg-tabs .m-tabs__list { box-shadow: none; margin-left: -12px; }
.mg-tabs .m-tabs__tab::after { bottom: 0 !important; }
@media (min-width: 641px) {
  .mg-app-header .m-app-header__below { flex: none; order: 1; display: flex; align-items: flex-end; }
  .mg-app-header .m-app-header__actions { flex: 1 1 0; order: 2; justify-content: flex-end; }
  .mg-app-header .mg-tabs .m-tabs__list { margin: 0; }
  .mg-app-header .m-tabs__tab { min-height: 56px; }
}

@keyframes mg-twinkle { 0%,100% { opacity: 0.35; } 50% { opacity: 1; } }
.mg-star { animation: mg-twinkle 2.8s ease-in-out infinite; }
.mg-star-hub { filter: drop-shadow(0 0 6px var(--accent)); }
@keyframes mg-pulse-ring {
  0% { transform: scale(0.8); opacity: 0.5; }
  70% { transform: scale(1.5); opacity: 0; }
  100% { opacity: 0; }
}
.mg-pulse { transform-origin: 66px 48px; animation: mg-pulse-ring 2.6s ease-out infinite; }


/* ---- Graph ---------------------------------------------------------------- */
.mg-graph { position: absolute; inset: 0; cursor: grab; }
.mg-graph:active { cursor: grabbing; }
.mg-graph-canvas {
  display: block; position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden;
  cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent; outline: none;
}
.mg-graph-hint {
  position: absolute; top: 12px; left: 50%; transform: translateX(-50%); max-width: 92%; padding: 3px 6px;
  background: var(--bg); color: var(--muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  opacity: 0.92; pointer-events: none; transition: opacity 0.35s ease, transform 0.35s ease;
}
.mg-graph-hint.is-dismissed { opacity: 0; transform: translate(-50%, -6px); }
.mg-hint-touch { display: none; }
@media (pointer: coarse), (max-width: 640px) {
  .mg-hint-pointer { display: none; }
  .mg-hint-touch { display: inline; }
}
.mg-graph-controls, .mg-legend {
  position: absolute; bottom: max(12px, var(--mobius-safe-bottom, 0px)); border: 1px solid var(--border);
  border-radius: var(--m-radius-control, 8px); background: var(--surface);
}
.mg-graph-controls { right: 12px; z-index: 2; display: flex; }
/* The shared graph brings plain buttons, drawn here as the kit's icon buttons. */
.mg-graph-control {
  position: relative; display: grid; place-items: center; width: var(--m-control-md, 36px); height: var(--m-control-md, 36px);
  padding: 0; border: 0; background: transparent; color: var(--muted); cursor: pointer; touch-action: manipulation;
}
.mg-graph-control svg { width: 18px; height: 18px; }
@media (hover: hover) { .mg-graph-control:hover { background: var(--hover-wash, var(--surface-2)); color: var(--text); } }
@media (pointer: coarse) { .mg-graph-control::after { position: absolute; inset: -4px; content: ""; } }
.mg-graph-controls > :first-child { border-radius: 7px 0 0 7px; }
.mg-graph-controls > :last-child { border-radius: 0 7px 7px 0; box-shadow: -1px 0 0 var(--border); }
.mg-graph-counts {
  position: absolute; bottom: calc(max(12px, var(--mobius-safe-bottom, 0px)) + 9px); right: 98px; padding: 2px 4px;
  background: var(--bg); color: var(--muted); font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; pointer-events: none;
}
.mg-legend { left: 12px; display: flex; flex-direction: column; max-width: min(360px, calc(100% - 250px)); max-height: 72%; cursor: default; }
.mg-legend.is-open {
  width: min(340px, 100% - 24px); max-width: none; overflow: hidden; border-color: var(--m-menu-line, var(--border));
  border-radius: var(--m-radius-menu, 12px); background: var(--m-menu-fill, var(--surface)); box-shadow: var(--m-menu-shadow, 0 14px 38px rgb(0 0 0 / 38%));
}
.mg-legend-toggle.m-btn { flex: none; justify-content: flex-start; min-height: 36px; }
.mg-legend.is-open .mg-legend-toggle { min-height: 44px; padding-inline: 14px; }
.mg-legend-toggle > span:first-of-type { flex: 1; min-width: 0; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mg-legend-count, .mg-legend-n { color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
.mg-legend :focus-visible { outline-offset: -2px; }
.mg-legend-body { overflow-y: auto; overscroll-behavior: contain; padding: 4px; border-top: 1px solid var(--border-light, var(--border)); }
.mg-legend:not(.is-open) .mg-legend-body { display: none; }
.mg-legend-row.is-active { background: var(--sel-fill, var(--surface-2)); font-weight: 600; }
.mg-legend-row:focus-visible { outline: 2px solid var(--accent); }
.mg-legend-label { flex: 1; min-width: 0; text-align: left; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .mg-legend.is-open { width: calc(100% - 24px); }
  .mg-graph:has(.mg-legend.is-open) :is(.mg-graph-controls, .mg-graph-counts) { display: none; }
}
@media (max-width: 330px) {
  .mg-legend:not(.is-open) { max-width: calc(100% - 118px); }
  .mg-graph-counts { display: none; }
}

/* mobius-ui:Scrollskin v2 — keep in sync; hidden by default, content stays scrollable. */
.mg-scroll,
.mg-md pre {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.mg-scroll::-webkit-scrollbar,
.mg-md pre::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
/* /mobius-ui:Scrollskin */

@keyframes mg-panel-in {
  from { transform: translateX(20px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}
@keyframes mg-scrim-in { from { opacity: 0; } to { opacity: 1; } }

/* ---- Head of Settings, Search and a note --------------------------------- */
.mg-head { flex: none; padding: max(12px, var(--mobius-safe-top, 0px)) 24px 0; }
.mg-head-row { display: flex; align-items: flex-start; gap: 12px; }
.mg-head .m-page-header { flex: 1; min-width: 0; margin: 4px 0 12px; }
.mg-head-row > .m-btn { margin-right: -9px; }
@media (max-width: 640px) {
  .mg-head { padding: max(8px, var(--mobius-safe-top, 0px)) 16px 0; }
}

/* ---- Settings ------------------------------------------------------------- */
.mg-settings-backdrop {
  position: absolute; inset: 0; z-index: 60; display: grid; place-items: center;
  padding: clamp(10px, 3vw, 32px); background: var(--m-backdrop, rgb(0 0 0 / 40%));
}
.mg-settings-deck {
  width: min(760px, 100%); height: min(620px, 100%); display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid var(--m-dialog-line, var(--border)); border-radius: var(--m-radius-dialog, 16px);
  background: var(--m-dialog-fill, var(--surface)); box-shadow: var(--m-dialog-shadow, 0 30px 80px -24px rgb(0 0 0 / 60%));
}
.mg-settings-layout { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.mg-settings-nav { flex: none; margin: 0 24px; box-shadow: inset 0 -1px 0 var(--border-light, var(--border)); }
.mg-settings-content { flex: 1; min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 20px 24px 24px; }
.mg-settings-foot {
  flex: none; display: flex; align-items: center; justify-content: flex-end; gap: 16px;
  padding: 12px 24px max(12px, var(--mobius-safe-bottom, 0px)); border-top: 1px solid var(--border-light, var(--border));
}
.mg-settings-message { margin-right: auto; color: var(--danger-text, var(--danger)); font-size: 13px; }
.mg-settings-message.is-ok { color: var(--green-text, var(--green)); }
.mg-agent-slot-label { margin: 0 0 7px 2px; color: var(--muted); font-size: 12px; line-height: 16px; font-weight: 500; }
.mg-schedule-card { display: flex; flex-direction: column; gap: 4px; }
/* Label at the left, picker at the right of one row; the label opens the picker. */
.mg-schedule-field {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; min-height: 44px;
}
.mg-schedule-field > label { flex: none; font-size: 14px; font-weight: 500; cursor: pointer; }
.mg-schedule-footnote { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
.mg-time24 { display: inline-flex; align-items: center; gap: 7px; font-variant-numeric: tabular-nums; }
.mg-time24 .mg-picker { width: 72px; }
@media (max-width: 640px) {
  .mg-settings-backdrop { padding: 0; place-items: stretch; }
  .mg-settings-deck { width: 100%; height: 100%; border: 0; border-radius: 0; background: var(--bg); box-shadow: none; }
  .mg-settings-nav { margin-inline: 16px; }
  .mg-settings-content { padding: 20px 16px 24px; }
  .mg-settings-foot { padding-inline: 16px; }
}
.mobius-agent-priority-list { display:flex; flex-direction:column; gap:6px; position:relative; }
.mobius-agent-priority-row {
  position:relative; display:grid; grid-template-columns:44px minmax(0,1fr);
  align-items:center; min-height:54px; padding:0; border:0; border-radius:9px;
  background:transparent; user-select:none; -webkit-user-select:none;
  -webkit-touch-callout:none; will-change:transform;
  transition:transform .18s cubic-bezier(.22,1,.36,1), background .15s ease,
    border-color .15s ease, box-shadow .15s ease, opacity .15s ease;
}
.mobius-agent-priority-list.is-committing .mobius-agent-priority-row { transition:none; }
.mobius-agent-priority-row.is-dragging { opacity:.96; }
.mobius-agent-priority-row.is-dragging .mobius-model-trigger,
.mobius-agent-priority-row.is-drop-target .mobius-model-trigger {
  border-color:color-mix(in srgb,var(--accent) 62%,var(--border));
  background:color-mix(in srgb,var(--accent) 7%,var(--surface));
  box-shadow:0 4px 8px rgb(0 0 0 / 18%);
}
.mobius-agent-priority-handle {
  align-self:stretch; min-width:44px; min-height:44px; display:grid; place-items:center;
  border:0; border-radius:7px; padding:0; color:var(--muted); background:transparent;
  font:inherit; cursor:grab; touch-action:none; -webkit-tap-highlight-color:transparent;
}
.mobius-agent-priority-handle:active,
.mobius-agent-priority-row.is-dragging .mobius-agent-priority-handle {
  cursor:grabbing; color:var(--accent);
  background:color-mix(in srgb,var(--accent) 10%,transparent);
}
.mobius-agent-priority-handle:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
.mobius-agent-priority-handle svg { display:block; }
.mobius-agent-priority-handle:disabled { cursor:not-allowed; opacity:.45; }
.mobius-agent-priority-body { min-width:0; }
.mobius-agent-priority-help { margin:0 0 2px; color:var(--muted); font-size:12px; line-height:1.4; }
.mobius-agent-priority-status {
  position:absolute; width:1px; height:1px; padding:0; margin:-1px;
  overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0;
}
@media (hover:hover) and (pointer:fine) {
  .mobius-agent-priority-handle:not(:disabled):hover { color:var(--text); background:var(--surface-2); }
}
@media (prefers-reduced-motion:reduce) { .mobius-agent-priority-row { transition:none; } }
.mobius-model-trigger {
  display:flex; align-items:center; gap:10px; width:100%; padding:8px 10px;
  border:1px solid var(--border); border-radius:9px; text-align:left;
  background:color-mix(in srgb,var(--bg) 60%,var(--surface)); color:var(--text);
  font:inherit; cursor:pointer; touch-action:manipulation;
}
.mobius-model-trigger__icon,.mobius-model-sheet__row-icon {
  display:grid; place-items:center; flex:none; color:var(--text);
  background:color-mix(in srgb,var(--surface) 82%,var(--bg)); border:1px solid var(--border);
}
.mobius-model-trigger__icon { width:26px; height:26px; border-radius:7px; }
.mobius-model-default {
  margin:4px 0 0; padding:4px 2px; border:0; background:none; color:var(--muted);
  font:inherit; font-size:12px; text-decoration:underline; text-underline-offset:2px; cursor:pointer;
}
.mobius-model-default:hover { color:var(--text); }
.mobius-model-default:focus-visible { outline:2px solid var(--accent); outline-offset:2px; border-radius:4px; }
@media (any-pointer: coarse) { .mobius-model-default { min-height:44px; } }
.mobius-model-trigger__icon svg { width:15px; height:15px; }
.mobius-model-trigger__main { flex:1; min-width:0; display:flex; flex-direction:column; }
.mobius-model-trigger__name,.mobius-model-trigger__id,.mobius-model-sheet__row-title,.mobius-model-sheet__row-id { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mobius-model-trigger__name { font-size:13.5px; font-weight:500; line-height:1.3; }
.mobius-model-trigger__id { font:11px/1.3 var(--mono); color:var(--muted); }
.mobius-model-sheet__backdrop {
  position:fixed; inset:0; z-index:1000; display:flex; align-items:flex-end; justify-content:center;
  box-sizing:border-box; background:var(--m-backdrop, rgba(0,0,0,.5)); overscroll-behavior:contain;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
}
.mobius-model-sheet {
  width:100%; max-width:440px; max-height:calc(100dvh - 16px); min-height:0;
  display:flex; flex-direction:column; overflow:hidden; background:var(--m-dialog-fill, var(--surface));
  border:1px solid var(--m-dialog-line, var(--border)); border-radius:var(--m-radius-dialog, 16px);
  box-shadow:var(--m-dialog-shadow, 0 30px 80px -24px rgba(0,0,0,.6)); animation:mobius-model-sheet-in .18s ease;
}
@keyframes mobius-model-sheet-in { from { transform:translateY(14px); opacity:.5; } }
.mobius-model-sheet__head { display:flex; align-items:center; justify-content:space-between; padding:14px 16px 8px; }
.mobius-model-sheet__title { color:var(--muted); font-size:13px; font-weight:500; }
.mobius-model-sheet__close { min-width:44px; min-height:44px; margin:-8px -8px -8px 0; padding:4px 6px; border:0; background:none; color:var(--text); font:500 14px var(--font); cursor:pointer; }
.mobius-model-sheet__body { min-height:0; overflow-y:auto; overscroll-behavior-y:contain; padding:0 8px 16px; }
.mobius-model-sheet__group-head { display:flex; align-items:center; gap:8px; padding:12px 10px 6px; color:var(--muted); font-size:11px; font-weight:600; }
.mobius-model-sheet__group-icon { width:18px; height:18px; display:grid; place-items:center; color:var(--text); }
.mobius-model-sheet__group-icon svg { width:15px; height:15px; }
.mobius-model-sheet__group-hint { font-weight:400; }
.mobius-model-sheet__row { display:flex; align-items:center; gap:12px; width:100%; padding:9px 10px; border:0; border-radius:9px; background:none; color:var(--text); font:inherit; text-align:left; cursor:pointer; }
.mobius-model-sheet__row.is-selected { background:var(--sel-fill, var(--surface-2)); }
.mobius-model-sheet__row:disabled { opacity:.45; cursor:not-allowed; }
.mobius-model-sheet__row-icon { width:30px; height:30px; border-radius:8px; }
.mobius-model-sheet__row-icon svg { width:16px; height:16px; }
.mobius-model-sheet__row-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:1px; }
.mobius-model-sheet__row-title { font-size:14px; font-weight:500; }
.mobius-model-sheet__row-id { color:var(--muted); font:12px var(--mono); }
.mobius-model-sheet__check { width:18px; height:18px; flex:none; position:relative; color:var(--text); }
.mobius-model-sheet__check::after { content:''; position:absolute; left:5px; top:2px; width:5px; height:9px; border:1.5px solid currentColor; border-top:0; border-left:0; transform:rotate(45deg); }
.mobius-model-sheet__empty { padding:16px 10px; color:var(--muted); font-size:13px; }
@media (hover:hover) and (pointer:fine) {
  .mobius-model-trigger:hover { border-color:color-mix(in srgb, var(--text) 25%, var(--border)); }
  .mobius-model-sheet__row:hover:not(:disabled):not(.is-selected) { background:var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); }
}
@media (min-width:620px) {
  .mobius-model-sheet__backdrop { align-items:center; padding:24px; }
}

/* ---- Note ------------------------------------------------------------------ */
.mg-scrim { position: absolute; inset: 0; z-index: 20; background: var(--m-backdrop, rgb(0 0 0 / 40%)); animation: mg-scrim-in 0.2s ease; }
.mg-panel {
  position: absolute; inset: 0 0 0 auto; z-index: 21; width: min(680px, max(440px, 45vw), 100%);
  display: flex; flex-direction: column; overflow: hidden;
  border-left: 1px solid var(--border); background: var(--surface); box-shadow: var(--m-dialog-shadow, 0 30px 80px -24px rgb(0 0 0 / 60%));
  animation: mg-panel-in 0.22s cubic-bezier(0.22,1,0.36,1);
}
/* A note opened from a recall card is the app destination, not a drawer over
   the graph. The ordinary graph/list drill-down keeps .mg-panel unchanged. */
.mg-panel.mg-panel--direct { inset: 0; width: 100%; border-left: 0; background: var(--bg); box-shadow: none; animation: none; }
.mg-panel--direct .mg-panel-foot { justify-content: center; }
.mg-direct-pending { position: absolute; inset: 0; z-index: 22; display: flex; flex-direction: column; align-items: center; justify-content: center; background: var(--bg); }
.mg-reader-tools {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 56px;
  padding: max(6px, var(--mobius-safe-top, 0px)) 15px 6px 24px;
}
.mg-reader-actions { flex: none; display: flex; align-items: center; gap: 8px; margin-left: auto; }
.mg-reader-actions .m-seg, .mg-detail-bar .m-seg { overflow: visible; }
.mg-local-title { flex: none; padding: 4px 24px 10px; font-size: 18px; line-height: 24px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mg-detail-bar {
  flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 24px 12px;
  color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; border-bottom: 1px solid var(--border-light, var(--border));
}
.mg-detail-bar .m-seg__item { min-width: 36px; }
.mg-detail-body { flex: 1; min-height: 0; position: relative; display: flex; flex-direction: column; }
.mg-local-graph { position: absolute; inset: 0; overflow: hidden; cursor: grab; background: var(--bg); }
.mg-local-graph:active { cursor: grabbing; }
.mg-panel-foot { flex: none; display: flex; justify-content: flex-end; padding: 12px 24px max(12px, var(--mobius-safe-bottom, 0px)); border-top: 1px solid var(--border-light, var(--border)); }
/* One reading measure for the whole note, set in the body's own font size. */
.mg-md {
  flex: 1; min-height: 0; overflow-y: auto; padding: 4px max(24px, (100% - 72ch) / 2) 24px;
  font-size: 15px; line-height: 1.6; overflow-wrap: anywhere;
}
.mg-reader-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.mg-topic-chip {
  position: relative; display: inline-flex; align-items: center; gap: 6px; min-height: 28px; padding: 0; border: 0; background: transparent;
  color: inherit; font: inherit; cursor: pointer; text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 2px;
}
.mg-topic-chip::after { content: ''; position: absolute; inset: -8px 0; }
.mg-topic-chip:hover { text-decoration-color: currentColor; color: var(--text); }
.mg-tag-row { display: flex; flex-wrap: wrap; gap: 6px; padding-bottom: 12px; }
.mg-note-loading { display: flex; flex-direction: column; gap: 11px; padding-top: 4px; }
.mg-merging { margin: 0 0 10px; }
.mg-plain { white-space: pre-wrap; word-break: break-word; font-family: var(--mono); font-size: 12.5px; }
/* A note description is its concise reader-facing summary. */
.mg-note-summary { margin: 4px 0 20px; padding-bottom: 16px; border-bottom: 1px solid var(--border-light, var(--border)); }
.mg-md .mg-note-summary h2 { margin: 0 0 4px; color: var(--muted); font-size: 12px; font-weight: 500; }
.mg-md .mg-note-summary p { margin: 0; }
.mg-related, .mg-supporting.m-section { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border-light, var(--border)); }
.mg-reader-length { margin-top: 16px; color: var(--muted); font-size: 12px; }
@media (max-width: 640px) {
  .mg-scrim { display: none; }
  .mg-panel { inset: 0; width: 100%; border-left: 0; background: var(--bg); box-shadow: none; animation-duration: 0.18s; }
  .mg-reader-tools { padding-left: 16px; padding-right: 16px; }
  .mg-reader-actions > .m-btn { margin-right: -9px; }
  .mg-local-title, .mg-detail-bar, .mg-panel-foot { padding-inline: 16px; }
  .mg-md { padding-inline: 16px; }
  .mg-tag-row { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
  .mg-tag-row > * { flex: none; }
}

.mg-md h1, .mg-md h2, .mg-md h3 { margin: 16px 0 7px; line-height: 1.25; font-weight: 700; letter-spacing: 0; }
.mg-md h1 { font-size: 19px; } .mg-md h2 { font-size: 17px; } .mg-md h3 { font-size: 15px; }
.mg-md h1:first-child, .mg-md h2:first-child, .mg-md h3:first-child { margin-top: 0; }
.mg-md p { margin: 9px 0; }
.mg-md ul, .mg-md ol { margin: 9px 0; padding-left: 22px; }
.mg-md li { margin: 4px 0; }
.mg-md li::marker { color: var(--muted); }
.mg-md a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.mg-md a:hover { text-decoration-thickness: 2px; }
.mg-md strong { color: var(--text); font-weight: 700; }
.mg-md code { background: var(--surface-2); border-radius: 5px; padding: 1px 5px; font-family: var(--mono); font-size: 0.85em; border: 1px solid var(--border-light, var(--border)); }
.mg-md pre { background: var(--surface-2); border: 1px solid var(--border); border-radius: 9px; padding: 13px; overflow-x: auto; margin: 11px 0; }
.mg-md pre code { background: none; padding: 0; border: none; }
.mg-md blockquote {
  margin: 11px 0; padding: 10px 13px;
  border-radius: 8px;
  background: var(--surface-2, var(--surface));
  color: var(--muted);
}
.mg-md table { border-collapse: collapse; margin: 11px 0; font-size: 13px; width: 100%; }
.mg-md th, .mg-md td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; }
.mg-md th { background: var(--surface-2); font-weight: 600; }
.mg-md img { max-width: 100%; border-radius: 8px; }
.mg-md hr { border: none; border-top: 1px solid var(--border); margin: 16px 0; }

.mg-md a[href^="#memory-node-"] { text-decoration-color: var(--muted); font-weight: 600; }
.mg-md .mg-reader-title h2 { margin: 2px 0 10px; font-size: 20px; line-height: 28px; font-weight: 600; text-wrap: balance; }
.mg-md .m-section__title { margin: 0; }
.mg-md .m-section__description { margin: 0; }
.mg-md .mg-rows { margin: 0 calc(-1 * var(--m-space-3, 12px)); padding: 0; }
.mg-md .mg-rows > li { margin-block: 0; }
.mg-related h3 { margin: 0 0 4px !important; font-weight: 600 !important; }

/* ---- Search ----------------------------------------------------------------- */
.mg-search { position: relative; }
.mg-search-kbd {
  position: absolute; right: 14px; top: 50%; transform: translateY(-50%); padding: 1px 7px; pointer-events: none;
  border: 1px solid var(--border); border-radius: 6px; color: var(--muted); font: 500 12px/18px var(--font);
}
@media (max-width: 640px) { .mg-search-kbd { display: none; } }
.mg-search + .m-section { margin-top: 20px; }
.mg-find {
  inset: 0 0 0 auto; margin: 0; width: min(480px, 100%); height: 100%; max-height: 100%; max-width: 100%;
  padding: 0; border: 0; border-left: 1px solid var(--border); background: var(--surface); color: var(--text);
}
.mg-find::backdrop { background: var(--m-backdrop, rgb(0 0 0 / 40%)); }
.mg-find-inner { height: 100%; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; }
.mg-find-inner > :not(.mg-head) { margin-inline: 24px; }
.mg-find .mg-search .m-search { background: var(--bg); }
@media (max-width: 640px) {
  .mg-find { border-left: 0; background: var(--bg); }
  .mg-find .mg-search .m-search { background: var(--surface); }
  .mg-find-inner > :not(.mg-head) { margin-inline: 16px; }
  .mg-find .mg-search { margin-top: 6px; }
}

/* ---- Rows: plain, a hairline between them, their dot on the title's edge --- */
.mg-rows { margin-inline: calc(-1 * var(--m-space-3, 12px)); }
.mg-rows > li { position: relative; }
.mg-rows > li + li::before {
  content: ''; position: absolute; top: 0; left: var(--m-space-3, 12px); right: var(--m-space-3, 12px);
  border-top: 1px solid var(--border-light, var(--border));
}
.mg-rows .m-row__title { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.mg-rows .m-row__trail { font-size: 12px; font-variant-numeric: tabular-nums; }
.mg-rows .m-row__lead svg { width: 16px; height: 16px; color: var(--muted); }
.m-section__title > svg { width: 16px; height: 16px; margin-right: 7px; vertical-align: -3px; }
.m-section__title > .m-badge { margin-left: 8px; vertical-align: 1px; }

/* ---- Home -------------------------------------------------------------------- */
.mg-home, .mg-list, .mg-act { position: absolute; inset: 0; overflow-y: auto; overscroll-behavior: contain; }
.mg-home .m-section__actions > .m-btn { margin-right: -12px; }
.mg-search + .mg-alert-link { margin-top: 16px; }
.mg-alert-link { width: 100%; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.mg-alert-link > .m-alert__text > span { display: block; }
.mg-alert-link > svg { flex: none; align-self: center; width: 16px; height: 16px; color: var(--muted); }
.mg-alert-link + .m-section { margin-top: 20px; }
@media (hover: hover) { .mg-alert-link:hover { background: color-mix(in srgb, var(--surface) 92%, var(--text)); } }
.mg-topic-strip { display: flex; flex-wrap: wrap; gap: 8px; }
.mg-topic-strip > .m-btn { max-width: 100%; }
@media (pointer: coarse) { .mg-topic-strip { row-gap: 12px; } }
.mg-topic-card.m-card { position: relative; padding: 0; }
.mg-topic-open {
  display: flex; flex-direction: column; gap: 4px; width: 100%; height: 100%; padding: 14px 48px 14px 16px;
  border: 0; border-radius: inherit; background: transparent; color: var(--text); text-align: left; cursor: pointer; font: inherit;
}
@media (hover: hover) { .mg-topic-open:hover { background: var(--hover-wash, var(--surface-2)); } }
.mg-topic-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.mg-topic-title { font-size: 14px; font-weight: 600; line-height: 20px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.mg-topic-meta { font-size: 12px; line-height: 16px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mg-topic-notes { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; font-size: 13px; line-height: 20px; }
.mg-topic-notes span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-topic-map.m-btn { position: absolute; top: 6px; right: 6px; }

/* ---- List -------------------------------------------------------------------- */
.mg-list > .m-container { padding-top: 0; }
.mg-list-bar { position: sticky; top: 0; z-index: 2; display: flex; gap: 12px; align-items: center; padding: 16px 0 12px; background: var(--bg); }
.mg-list-bar .m-search { flex: 1; }
/* Sort bubbles: they change the list below. The chosen one is filled with the
   text colour; the row's padding keeps focus rings and touch areas unclipped. */
.mg-seg { display: flex; flex: none; margin: -7px -4px; padding: 7px 4px; gap: 8px; }
.mg-seg-btn {
  position: relative; flex: none; height: 32px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: transparent;
  color: var(--muted); font: 500 13px var(--font); cursor: pointer; white-space: nowrap;
}
@media (any-pointer: coarse) { .mg-seg-btn::after { content: ''; position: absolute; inset: -7px 0; } }
@media (hover: hover) { .mg-seg-btn:not(:disabled):hover { color: var(--text); } }
.mg-seg-btn.is-on, .mg-seg-btn.is-on:not(:disabled):hover { border-color: var(--text); background: var(--text); color: var(--bg); }
.mg-seg-btn:disabled { opacity: .45; cursor: default; }
.mg-list-head {
  display: flex; align-items: center; gap: 12px; padding: 4px 0 8px; color: var(--muted); font-size: 12px; line-height: 16px;
  border-bottom: 1px solid var(--border-light, var(--border));
}
.mg-list-head > span:first-child { flex: 1; }
.mg-list .m-row__title { display: block; white-space: nowrap; }
.mg-list .m-row__trail { gap: 12px; }
.mg-list .m-row__title .m-badge { margin-left: 8px; }
.mg-col-topic { flex: none; width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-col-num { flex: none; width: 48px; text-align: right; }
.mg-col-date { flex: none; width: 72px; text-align: right; }
.mg-list-group { margin-top: 20px; }
.mg-list-group-head { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font-size: 15px; line-height: 24px; font-weight: 600; }
.mg-list-group-head button { position: relative; display: inline-flex; align-items: center; gap: 8px; border: 0; background: transparent; color: var(--text); font: inherit; cursor: pointer; padding: 4px 0; text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 3px; }
.mg-list-group-head button::after { content: ''; position: absolute; inset: -6px 0; }
.mg-list-group-head button:hover { text-decoration-color: currentColor; }
.mg-list-group-n { font-size: 12px; font-weight: 400; color: var(--muted); }
.mg-list .mg-quiet { margin-top: 16px; }
@media (max-width: 760px) {
  .mg-list-bar { flex-direction: column; align-items: stretch; }
  .mg-list-bar .m-search { flex: none; }
  .mg-seg { overflow-x: auto; scrollbar-width: none; }
  .mg-seg::-webkit-scrollbar { display: none; }
  .mg-col-topic, .mg-col-date { display: none; }
  .mg-col-num { width: auto; min-width: 24px; }
}

/* ---- Activity ------------------------------------------------------------------ */
.mg-act-hero { margin-bottom: 24px; }
.mg-act-hero .m-page-header { margin-bottom: 12px; }
.mg-act-kicker { display: flex; align-items: center; gap: 6px; margin: 0 0 4px; color: var(--muted); font-size: 12px; line-height: 16px; }
.mg-act-kicker svg { width: 15px; height: 15px; }
.mg-act-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.mg-act-stat.m-card { gap: 0; padding: 10px 14px; }
.mg-act-stat strong { font-size: 18px; line-height: 24px; font-weight: 600; font-variant-numeric: tabular-nums; }
.mg-act-stat span { color: var(--muted); font-size: 12px; line-height: 16px; }
.mg-act .m-row__subtitle { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.mg-act-retired .m-row__title { color: var(--muted); font-weight: 400; }
.mg-act-capture.m-row { align-items: flex-start; }
.mg-act-capture .m-row__lead { padding-top: 2px; }
.mg-act-capture .m-row__title { display: block; font-weight: 400; }
.mg-act-capture .m-row__subtitle { margin-top: 2px; }
.mg-act-meter { display: grid; gap: 6px; }
.mg-act-meter-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 14px; }
.mg-act-meter-head strong { font-weight: 600; font-variant-numeric: tabular-nums; }
.mg-act-meter p { margin: 0; color: var(--muted); font-size: 12px; line-height: 16px; }
.mg-act-meter .m-progress__bar { background: var(--text); }

/* ---- Picker (replaces native select) ------------------------------------ */
.mg-picker { position: relative; }
.mg-tz-picker { min-width: 0; max-width: min(280px, 100%); }
.mg-picker-btn {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;
  height: var(--m-control-md, 36px); padding: 0 8px 0 10px; border: 1px solid var(--border);
  border-radius: var(--m-radius-control, 8px); background: var(--bg);
  color: var(--text); font: 500 13px var(--font); font-variant-numeric: tabular-nums; cursor: pointer; text-align: left;
}
@media (hover: hover) { .mg-picker-btn:hover { border-color: color-mix(in srgb, var(--text) 25%, var(--border)); } }
.mg-picker-btn[aria-expanded="true"] { border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }
.mg-picker-btn svg { width: 16px; height: 16px; color: var(--muted); flex: none; }
.mg-picker-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-picker-pop {
  position: absolute; z-index: 40; top: calc(100% + 6px); right: 0; min-width: 100%; width: max-content; max-width: min(320px, 90vw);
  padding: 4px; border: 1px solid var(--m-menu-line, var(--border-light, var(--border))); border-radius: var(--m-radius-menu, 12px);
  background: var(--m-menu-fill, var(--surface)); box-shadow: var(--m-menu-shadow, 0 14px 38px rgb(0 0 0 / 38%));
}
.mg-picker-search { display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 8px; margin-bottom: 4px; border-bottom: 1px solid var(--border); }
.mg-picker-search svg { width: 15px; height: 15px; color: var(--muted); }
.mg-picker-search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text); font: 500 16px var(--font); }
.mg-picker-list { max-height: 260px; overflow-y: auto; outline: none; }
.mg-picker-opt {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px;
  padding: 0 10px; border-radius: 8px; font-size: 13px; font-variant-numeric: tabular-nums; cursor: pointer; color: var(--text);
}
.mg-picker-opt.is-active { background: var(--hover-wash, var(--surface-2)); }
.mg-picker-opt.is-selected { font-weight: 650; }
.mg-picker-opt svg { width: 15px; height: 15px; }
.mg-picker-empty { padding: 10px; font-size: 13px; color: var(--muted); }
@media (pointer: coarse) { .mg-picker-opt { min-height: 44px; } }

@media (prefers-reduced-motion: reduce) {
  .mg-star, .mg-pulse, .mg-panel, .mg-scrim, .mg-star-hub { animation: none; }
  .mg-graph-hint { transition: none; }
}
`;
