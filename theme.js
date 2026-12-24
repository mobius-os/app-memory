export const CSS = `
/* mobius-ui:Root v1 — keep in sync; library candidate. Memory still owns
   most layout through S.* inline constants, so this block is the shared
   platform floor rather than a full rewrite. */
.mg-root {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  max-width: 100%;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font);
  -webkit-font-smoothing: antialiased;
  -webkit-tap-highlight-color: transparent;
}
/* /mobius-ui:Root */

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

@keyframes mg-orbit-spin { to { transform: rotate(360deg); } }
.mg-orbit {
  position: relative; width: 46px; height: 46px;
  animation: mg-orbit-spin 2.4s linear infinite;
}
.mg-orbit span {
  position: absolute; width: 8px; height: 8px; border-radius: 50%;
  background: var(--accent); top: 50%; left: 50%; margin: -4px;
}
.mg-orbit span:nth-child(1) { transform: rotate(0deg) translateX(18px); opacity: 1; }
.mg-orbit span:nth-child(2) { transform: rotate(120deg) translateX(18px); opacity: 0.6; }
.mg-orbit span:nth-child(3) { transform: rotate(240deg) translateX(18px); opacity: 0.3; }

@keyframes mg-twinkle { 0%,100% { opacity: 0.35; } 50% { opacity: 1; } }
.mg-star { animation: mg-twinkle 2.8s ease-in-out infinite; }
.mg-star-hub { filter: drop-shadow(0 0 6px var(--accent)); }
@keyframes mg-pulse-ring {
  0% { transform: scale(0.8); opacity: 0.5; }
  70% { transform: scale(1.5); opacity: 0; }
  100% { opacity: 0; }
}
.mg-pulse { transform-origin: 66px 48px; animation: mg-pulse-ring 2.6s ease-out infinite; }

.mg-graph { cursor: grab; }
.mg-graph:active { cursor: grabbing; }
.mg-hint-touch { display: none; }
.mg-graph-hint { transition: opacity 0.35s ease, transform 0.35s ease; }
.mg-graph-hint.is-dismissed { opacity: 0 !important; transform: translate(-50%, -6px) !important; }
@media (prefers-reduced-motion: reduce) { .mg-graph-hint { transition: none; } }
@media (pointer: coarse), (max-width: 640px) {
  .mg-hint-pointer { display: none; }
  .mg-hint-touch { display: inline; }
}

.mg-app-header {
  display:grid; grid-template-columns:1fr auto 1fr; align-items:center;
  flex:none; background:var(--bg); box-shadow:inset 0 -1px 0 var(--border);
  padding:max(4px,var(--mobius-safe-top,0px)) max(10px,var(--mobius-safe-right,0px)) 0 max(14px,var(--mobius-safe-left,0px));
}
.mg-brand, .mg-view-toggle, .mg-header-right { display:flex; align-items:center; }
.mg-brand { justify-self:start; gap:7px; }
.mg-brand h1 { margin:0; font-size:15px; font-weight:600; letter-spacing:-.02em; }
.mg-header-right { justify-self:end; }
.mg-header-right button, .mg-reader-tools .mg-close {
  min-height:44px; min-width:44px; display:grid; place-items:center; cursor:pointer;
  background:transparent; color:var(--muted); border:0; padding:0;
  position:relative; isolation:isolate; border-radius:8px;
}
.mg-header-right svg, .mg-reader-tools svg { width:18px; height:18px; }
.mg-header-right button::before, .mg-reader-tools .mg-close::before {
  content:""; position:absolute; inset:6px; border-radius:7px; z-index:-1;
}
.mg-header-right [aria-expanded=true] { color:var(--text); font-weight:600; }
.mg-header-right [aria-expanded=true]::before { background:var(--sel-fill,var(--surface-2)); }
@media (hover:hover) {
  .mg-header-right button:hover, .mg-reader-tools .mg-close:hover { color:var(--text); }
  .mg-header-right button:not([aria-expanded=true]):hover::before, .mg-reader-tools .mg-close:hover::before {
    background:var(--hover-wash,var(--surface-2));
  }
}
/* Views, note/graph and settings sections share News's tabs: plain text on
   a hairline, the selected one underlined in the text colour. Weight never
   changes, so switching moves nothing. */
.mg-view-toggle { align-self:stretch; gap:6px; overflow-x:auto; scrollbar-width:none; }
.mg-view-toggle::-webkit-scrollbar { display:none; }
.mg-tgl, .mg-tab, .mg-settings-nav-item {
  position:relative; flex:none; min-height:48px; padding:0 8px; border:0; border-radius:0;
  background:transparent; color:var(--muted); font:600 14px var(--font); white-space:nowrap;
  cursor:pointer; transition:color .15s; touch-action:manipulation; user-select:none;
}
.mg-tgl::after, .mg-tab::after, .mg-settings-nav-item::after {
  content:''; position:absolute; left:8px; right:8px; bottom:0; z-index:1;
  height:2px; border-radius:2px 2px 0 0;
}
.mg-tgl[aria-pressed=true], .mg-tab[aria-selected=true], .mg-settings-nav-item.is-active { color:var(--text); }
.mg-tgl[aria-pressed=true]::after, .mg-tab[aria-selected=true]::after, .mg-settings-nav-item.is-active::after { background:var(--text); }
.mg-tgl:focus-visible, .mg-tab:focus-visible, .mg-settings-nav-item:focus-visible { outline-offset:-4px; border-radius:8px; }
@media (hover:hover) {
  .mg-tgl:hover, .mg-tab:hover, .mg-settings-nav-item:hover { color:var(--text); }
}
@media (prefers-reduced-motion:reduce) { .mg-tgl, .mg-tab, .mg-settings-nav-item { transition:none; } }
@media (max-width:620px) {
  .mg-app-header { grid-template-columns:1fr auto; padding:var(--mobius-safe-top,0px) 10px 0; }
  .mg-view-toggle { grid-row:2; grid-column:1/-1; justify-self:stretch; margin-left:-8px; }
}
.mg-graph-canvas {
  display: block;
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-tap-highlight-color: transparent;
  outline: none;
}
.mg-graph-controls {
  position: absolute;
  right: 12px;
  bottom: max(9px, var(--mobius-safe-bottom, 0px));
  z-index: 2;
  display: flex;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  box-shadow: 0 8px 28px rgb(0 0 0 / 24%);
  backdrop-filter: blur(7px);
}
.mg-graph-control {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-right: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  cursor: pointer;
  touch-action: manipulation;
}
.mg-graph-control:last-child { border-right: 0; }
.mg-graph-control svg { width: 18px; height: 18px; }
@media (hover: hover) { .mg-graph-control:hover { background: var(--surface-2); } }
.mg-graph-counts {
  position:absolute; bottom:calc(15px + max(9px,var(--mobius-safe-bottom,0px))); right:112px;
  font-size:11.5px; font-variant-numeric:tabular-nums; color:var(--muted); pointer-events:none;
  background:var(--bg); padding:2px 4px;
}
.mg-legend {
  position:absolute; left:12px; bottom:max(9px,var(--mobius-safe-bottom,0px));
  display:flex; flex-direction:column; max-width:calc(100% - 32px); max-height:72%;
  background:var(--surface); border:1px solid var(--border); border-radius:9px;
  overflow:hidden; cursor:default;
}
.mg-legend.is-open { width:min(340px,100%); box-shadow:0 8px 26px rgb(0 0 0 / 16%); }
.mg-legend-toggle {
  display:flex; flex:none; align-items:center; gap:7px; padding:0 11px; min-height:44px;
  border:none; background:none; color:var(--text); font:500 13px var(--font); cursor:pointer;
}
.mg-legend :focus-visible { outline-offset:-2px; }
.mg-legend-toggle > span:first-of-type { flex:1; text-align:left; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.mg-legend-count { color:var(--muted); font-size:12px; }
.mg-legend-toggle > svg { width:16px; height:16px; flex:none; }
.mg-legend-body { overflow-y:auto; overscroll-behavior:contain; padding:4px 10px 8px; border-top:1px solid var(--border); }
.mg-legend:not(.is-open) .mg-legend-body { display:none; }
.mg-legend:not(.is-open) { max-width:min(360px,calc(100% - 250px)); }
@media (max-width:620px) {
  .mg-legend.is-open { width:100%; }
  .mg-graph-counts { font-size:11px; }
  .mg-graph:has(.mg-legend.is-open) :is(.mg-graph-controls, .mg-graph-counts) { display:none; }
}
@media (max-width:330px) {
  .mg-legend:not(.is-open) { max-width:calc(100% - 128px); }
  .mg-graph-counts { display:none; }
}

@media (hover: hover) {
  .mg-legend-row:hover { background: var(--surface-2); }
  .mg-node-back:hover { background: var(--border); }
}
.mg-node-back svg { width: 18px; height: 18px; }
.mg-discuss { margin-left: auto; }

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

@keyframes mg-skel-pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 1; } }
@keyframes mg-pulse { 0%,100% { opacity: 0.4; } 50% { opacity: 1; } }
.mg-skel {
  height: 13px; border-radius: 5px;
  background: linear-gradient(90deg, var(--surface-2), var(--border), var(--surface-2));
  animation: mg-skel-pulse 1.4s ease-in-out infinite;
}

@keyframes mg-panel-in {
  from { transform: translateX(20px); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}
@keyframes mg-scrim-in { from { opacity: 0; } to { opacity: 1; } }
.mg-panel { inset: 0 0 0 auto; width: min(680px, max(440px, 45vw), 100%); animation: mg-panel-in 0.22s cubic-bezier(0.22,1,0.36,1); }
.mg-scrim { animation: mg-scrim-in 0.2s ease; }
/* A note opened from a recall card is the app destination, not a drawer over
   the graph. The ordinary graph/list drill-down keeps .mg-panel unchanged. */
.mg-panel.mg-panel--direct {
  inset: 0;
  width: 100%;
  height: 100%;
  border-left: 0;
  box-shadow: none;
  animation: none;
}
.mg-panel--direct .mg-panel-foot { justify-content: center; }
.mg-direct-pending {
  position: absolute;
  inset: 0;
  z-index: 22;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 28px;
  text-align: center;
  background: var(--surface);
}
.mg-direct-back {
  min-height: 44px;
  padding: 9px 14px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-2);
  color: var(--text);
  font: 650 13px var(--font);
  cursor: pointer;
}
.mg-local-graph { cursor: grab; background: var(--bg); }
.mg-local-graph:active { cursor: grabbing; }
.mg-md a[href^="#memory-node-"] {
  text-decoration-color:var(--muted);
  font-weight: 600;
}
.mg-settings-backdrop {
  position: absolute; inset: 0; z-index: 60;
  display: grid; place-items: center;
  padding: clamp(10px, 3vw, 32px);
  background: color-mix(in srgb, #000 62%, transparent);
}
.mg-settings-deck {
  width: min(760px, 100%); height: min(620px, 100%);
  box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid var(--border); border-radius: 16px;
  background: var(--surface); box-shadow: 0 18px 48px rgb(0 0 0 / 30%);
}
.mg-settings-head {
  flex: none; display: flex; align-items: flex-start; justify-content: space-between;
  gap: 12px; padding: 18px 24px 12px;
}
.mg-settings-head h2, .mg-section-intro h3 { margin: 0; color: var(--text); letter-spacing: -.02em; }
.mg-settings-head h2 { font-size: 22px; line-height: 1.2; }
.mg-settings-head p { margin: 5px 0 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
.mg-settings-close {
  width: 44px; height: 44px; flex: none; border: 0; border-radius: 9px;
  background: transparent; color: var(--muted); cursor: pointer;
}
.mg-settings-close svg { width: 18px; height: 18px; }
.mg-settings-close svg, .mg-close svg { display: block; margin: auto; }
.mg-settings-layout { display: flex; flex-direction: column; min-height: 0; flex: 1; }
/* Starts 8px early so the first label meets the content edge without clipping its focus ring; the hairline does not. */
.mg-settings-nav {
  flex: none; display: flex; gap: 6px; margin: 0 24px 0 16px; overflow-x: auto; scrollbar-width: none;
  background: linear-gradient(var(--border), var(--border)) 8px 100% / calc(100% - 8px) 1px no-repeat;
}
.mg-settings-nav::-webkit-scrollbar { display: none; }
.mg-settings-content {
  flex: 1; min-width: 0; min-height: 0; overflow-y: auto;
  overscroll-behavior: contain; padding: 20px 24px 26px;
}
.mg-settings-section { display: grid; gap: 22px; }
.mg-agent-slot-label {
  margin: 0 0 7px 2px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 720;
  letter-spacing: .01em;
}
.mg-act {
  position: absolute;
  inset: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.mg-act-col {
  max-width: 720px;
  margin: 0 auto;
  padding: 36px 24px 56px;
  display: grid;
  gap: 36px;
}
.mg-act-kicker {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 650;
}
.mg-act-kicker svg, .mg-act-section h3 svg { width: 15px; height: 15px; }
.mg-act-hero h2 {
  margin: 0;
  color: var(--text);
  font-size: 26px;
  line-height: 1.2;
  font-weight: 720;
  letter-spacing: -0.015em;
}
.mg-act-sub { margin: 6px 0 0; color: var(--muted); font-size: 13.5px; }
.mg-act-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 20px;
}
.mg-act-stat {
  display: grid;
  gap: 2px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.mg-act-stat strong {
  color: var(--text);
  font-size: 24px;
  font-weight: 720;
  font-variant-numeric: tabular-nums;
}
.mg-act-stat span { color: var(--muted); font-size: 12.5px; line-height: 1.3; }
.mg-act-section { display: grid; gap: 12px; }
.mg-act-section h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
}
.mg-act-count {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 12px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.mg-act-rows, .mg-act-cards {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.mg-act-rows {
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  overflow: hidden;
}
.mg-act-rows > li + li { border-top: 1px solid var(--border); }
.mg-act-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  min-height: 56px;
  padding: 13px 16px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mg-act-row:hover { background: color-mix(in srgb, var(--text) 4%, transparent); }
.mg-act-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.mg-act-dot {
  width: 9px;
  height: 9px;
  margin-top: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.mg-act-row-text { display: grid; gap: 3px; min-width: 0; }
.mg-act-row-text strong { color: var(--text); font-size: 14px; font-weight: 650; line-height: 1.35; }
.mg-act-row-text span {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.mg-act-retired {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  color: var(--muted);
  font-size: 13px;
}
.mg-act-retired svg { width: 14px; height: 14px; flex-shrink: 0; }
.mg-act-cards { gap: 8px; }
.mg-act-cards li {
  display: flex;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--border);
}
.mg-act-cards li > svg { width: 16px; height: 16px; margin-top: 2px; color: var(--muted); flex-shrink: 0; }
.mg-act-cards p { margin: 0; color: var(--text); font-size: 14px; line-height: 1.5; }
.mg-act-cards small { display: block; margin-top: 4px; color: var(--muted); font-size: 12px; }
.mg-act-empty { margin: 0; color: var(--muted); font-size: 14px; line-height: 1.5; max-width: 56ch; }
.mg-act-meter { display: grid; gap: 8px; }
.mg-act-meter-head { display: flex; justify-content: space-between; align-items: baseline; }
.mg-act-meter-head span { color: var(--text); font-size: 14px; font-weight: 600; }
.mg-act-meter-head strong {
  color: var(--text);
  font-size: 20px;
  font-weight: 720;
  font-variant-numeric: tabular-nums;
}
.mg-act-bar {
  height: 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 9%, transparent);
  overflow: hidden;
}
.mg-act-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
}
.mg-act-meter p { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.45; }
@media (max-width: 560px) {
  .mg-act-col { padding: 24px 16px 40px; gap: 28px; }
  .mg-act-hero h2 { font-size: 22px; }
  .mg-act-stat { padding: 12px; }
  .mg-act-stat strong { font-size: 20px; }
}
@media (prefers-reduced-motion: reduce) {
  .mg-act-bar span { transition: none; }
}
.mg-section-intro h3 { margin: 0 0 5px; font-size: 17px; line-height: 1.25; }
.mg-section-intro p { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
.mg-schedule-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
/* Label at the left, picker at the right of one row; the label opens the picker. */
.mg-schedule-field {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-width: 0; min-height: 44px;
}
.mg-schedule-field > label { flex: none; color: var(--text); font-size: 13px; font-weight: 650; cursor: pointer; }
.mg-schedule-footnote {
  flex-basis: 100%; color: var(--muted); font-size: 12px; line-height: 1.5; margin: 0;
}
.mg-time24 { display: inline-flex; align-items: center; gap: 7px; font-variant-numeric: tabular-nums; }
.mg-time24 .mg-picker { width: 72px; }
.mg-settings-loading,
.mg-settings-callout {
  min-height: 76px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  border: 1px dashed var(--border);
  border-radius: 13px;
  color: var(--muted);
  font-size: 12px;
}
.mg-settings-callout { justify-content: space-between; gap: 12px; }
.mg-settings-callout.is-error { color: var(--danger-text, var(--danger)); border-color: color-mix(in srgb, var(--danger) 35%, var(--border)); }
.mg-settings-foot {
  box-sizing: border-box; flex: none; min-height: 65px;
  display: flex; align-items: center; justify-content: flex-end; gap: 15px;
  padding: 12px 24px max(12px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--border); background: var(--surface);
}
.mg-settings-message { margin-right: auto; color: var(--danger-text, var(--danger)); font-size: 12px; font-weight: 620; }
.mg-settings-message.is-ok { color: var(--green-text, var(--green)); }
.mg-action {
  position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  width: fit-content; min-width: var(--card-action-min-width, 104px);
  min-height: var(--card-action-height, 36px);
  padding: 0 var(--card-action-pad, 16px);
  border: 1px solid var(--btn-edge, color-mix(in srgb, var(--text) 12%, transparent));
  border-radius: var(--card-action-radius, 9px);
  background: var(--btn-fill, var(--surface-2)); color: var(--text);
  font: 600 var(--card-action-font, 14px)/1.2 var(--font); white-space: nowrap;
  cursor: pointer; touch-action: manipulation;
  transition: background .15s, opacity .15s;
}
.mg-action:disabled { color: var(--muted); opacity: .6; cursor: default; }
.mg-action:not(:disabled):active { opacity: .8; }
.mg-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (hover: hover) {
  .mg-settings-close:hover {
    color: var(--text); background: var(--surface-2);
  }
  .mg-action:not(:disabled):hover { background: var(--btn-fill-hover, color-mix(in srgb, var(--text) 12%, var(--surface-2))); }
}
/* 36px buttons keep a 44px touch target without growing. */
@media (any-pointer: coarse) { .mg-action::after, .mg-supporting-item > button::after { content: ''; position: absolute; inset: -5px 0; } }
@media (prefers-reduced-motion: reduce) { .mg-action { transition: none; } }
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
  box-sizing:border-box; background:rgba(0,0,0,.5); overscroll-behavior:contain;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
}
.mobius-model-sheet {
  width:100%; max-width:440px; max-height:calc(100dvh - 16px); min-height:0;
  display:flex; flex-direction:column; overflow:hidden; background:var(--surface);
  border:1px solid var(--border); border-radius:16px 16px 0 0;
  box-shadow:0 -4px 8px rgba(0,0,0,.24); animation:mobius-model-sheet-in .18s ease;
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
.mobius-model-sheet__check { width:18px; height:18px; flex:none; position:relative; border-radius:50%; background:var(--accent); border:1.5px solid var(--accent); }
.mobius-model-sheet__check::after { content:''; position:absolute; left:5px; top:2px; width:5px; height:9px; border:1.5px solid var(--accent-fg); border-top:0; border-left:0; transform:rotate(45deg); }
.mobius-model-sheet__empty { padding:16px 10px; color:var(--muted); font-size:13px; }
@media (hover:hover) and (pointer:fine) {
  .mobius-model-trigger:hover { border-color:color-mix(in srgb, var(--text) 25%, var(--border)); }
  .mobius-model-sheet__row:hover:not(:disabled):not(.is-selected) { background:var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent)); }
}
@media (min-width:620px) {
  .mobius-model-sheet__backdrop { align-items:center; padding:24px; }
  .mobius-model-sheet { border-radius:16px; }
}

/* A note description is its concise reader-facing summary. */
.mg-note-summary { margin:4px 0 22px; padding-bottom:18px; border-bottom:1px solid var(--border); }
.mg-note-summary h2 {
  margin:0 0 4px !important; color:var(--muted); font-size:12px !important;
  line-height:1.3; font-weight:650;
}
.mg-note-summary p {
  max-width:72ch; margin:0 !important; color:var(--text);
  font-size:14.5px; line-height:1.6;
}
/* One reading measure for the whole note, set in the body's own font size. */
.mg-md { padding-inline: max(24px, (100% - 72ch) / 2); overflow-wrap:anywhere; }
.mg-reader-length { margin-top:20px; font-size:12px; color:var(--muted); }
.mg-reader-tools, .mg-find-head {
  display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:max(4px,var(--mobius-safe-top,0px)) 14px 0; flex:none;
}
.mg-reader-tools > :last-child { margin-left:auto; }
.mg-node-back, .mg-find .mg-close, .mg-home-section-head button {
  display:flex; align-items:center; justify-content:center; gap:6px; cursor:pointer;
  background:transparent; color:var(--muted); border:0; border-radius:8px;
  font:500 14px var(--font); min-height:44px; min-width:44px;
}
.mg-reader-title { padding-bottom:9px; overflow-wrap:anywhere; }
.mg-md .mg-reader-title h2 { margin:5px 0 0; font-size:clamp(17px,3vw,19px); font-weight:600; letter-spacing:-.018em; line-height:1.32; text-wrap:balance; }
.mg-local-title { padding:6px 16px 10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:16px; font-weight:600; }
.mg-find {
  inset:0 0 0 auto; margin:0; width:min(480px,100%); height:100%; max-height:100%; max-width:100%;
  padding:0; border:none; border-left:1px solid var(--border); color:var(--text); background:var(--surface);
}
.mg-find::backdrop { background:rgb(0 0 0 / 28%); }
.mg-find-inner { height:100%; box-sizing:border-box; overflow:auto; overscroll-behavior:contain; padding:0 20px 24px; }
.mg-find-head { padding-inline:0; margin-bottom:12px; }
.mg-find-head h2 { font-size:19px; margin:0; }
.mg-find .mg-search { background:var(--bg); }
.mg-find .mg-home-section { margin-top:22px; }
.mg-find .mg-close svg { width:20px; height:20px; }
@media (max-width:640px) {
  .mg-reader-tools { padding-inline:12px; }
  .mg-find-inner { padding-inline:16px; }
}
@media (max-height:460px) {
  .mg-reader-tools { padding-block:2px; }
}

.mg-topic-chip {
  display:inline-flex; align-items:center; gap:6px; min-height:44px; padding:0; border:0; background:transparent;
  color:inherit; font:inherit; cursor:pointer; text-decoration:underline; text-decoration-color:transparent; text-underline-offset:2px;
}
.mg-topic-chip:hover { text-decoration-color: currentColor; color: var(--text); }
.mg-topic-chip i { width:8px; height:8px; border-radius:50%; display:inline-block; }
.mg-related { margin-top:28px; padding-top:18px; border-top:1px solid var(--border); max-width:72ch; }
.mg-related h3 { margin:0 0 6px !important; font-size:13px !important; font-weight:650; color:var(--muted); }
.mg-related .mg-home-row { padding-left:6px; padding-right:6px; }

/* Supporting chats are provenance, not a second transcript reader. */
.mg-supporting { margin-top:26px; padding-top:18px; border-top:1px solid var(--border); }
.mg-supporting-heading {
  display:flex; align-items:center; justify-content:space-between;
  gap:12px; margin-bottom:7px;
}
.mg-supporting-heading strong { color:var(--text); font-size:13px; line-height:1.3; }
.mg-supporting-heading > span {
  color:var(--muted); font-size:11px; font-variant-numeric:tabular-nums;
}
.mg-supporting-help {
  margin:0 0 7px !important; color:var(--muted); font-size:11.5px; line-height:1.5;
}
.mg-supporting-list { margin:0 !important; padding:0 !important; list-style:none; }
.mg-supporting-item {
  display:flex; align-items:flex-start; gap:16px; padding:13px 0;
  border-top:1px solid var(--border);
}
.mg-supporting-main { min-width:0; flex:1; display:flex; flex-direction:column; gap:3px; }
.mg-supporting-main > strong {
  overflow:hidden; color:var(--text); font-size:12.5px; line-height:1.35;
  text-overflow:ellipsis; white-space:nowrap;
}
.mg-supporting-main > span { color:var(--muted); font-size:10.75px; line-height:1.4; }
.mg-supporting-item > button {
  position:relative; flex:0 0 auto; min-height:var(--card-action-height, 36px); padding:0 var(--card-action-pad, 16px);
  border:1px solid var(--border); border-radius:var(--card-action-radius, 9px); background:transparent; color:var(--text);
  cursor:pointer; font:600 var(--card-action-font, 14px)/1.2 var(--font); white-space:nowrap;
  transition:border-color .15s ease, background .15s ease;
}
.mg-supporting-item > button:focus-visible {
  outline:2px solid var(--accent); outline-offset:2px;
}
@media (hover:hover) and (pointer:fine) {
  .mg-supporting-item > button:hover {
    border-color:color-mix(in srgb, var(--text) 25%, var(--border));
    background:var(--hover-wash, color-mix(in srgb, var(--text) 6%, transparent));
  }
}

@media (max-width: 640px) {
  .mg-graph-hint { top: 10px !important; }
  .mg-settings-backdrop { padding: 0; place-items: stretch; }
  .mg-settings-deck { width: 100%; height: 100%; border: 0; border-radius: 0; box-shadow: none; }
  .mg-settings-head { padding: max(14px, env(safe-area-inset-top)) 16px 10px; }
  .mg-settings-nav { margin-inline: 8px 16px; }
  .mg-settings-content { padding: 18px 16px 24px; }
  .mg-settings-section { gap: 16px; }
  .mg-settings-foot { min-height: 62px; padding: 8px 16px max(8px, env(safe-area-inset-bottom)); }
  .mg-scrim { display: none; }
  .mg-panel {
    inset: 0; width: 100%; height: 100%; border-left: none;
    border-top: none; border-radius: 0; box-shadow: none;
    animation: mg-panel-in 0.18s cubic-bezier(0.22,1,0.36,1);
  }
  .mg-panel .mg-tag-row {
    flex-wrap: nowrap !important; overflow-x: auto; padding: 0 0 7px !important;
    scrollbar-width: none;
  }
  .mg-panel .mg-tag-row::-webkit-scrollbar { display: none; }
  .mg-md {
    padding: 2px 18px 18px !important;
    font-size: 15px !important;
    line-height: 1.6 !important;
  }
  .mg-md p { margin: 8px 0 !important; }
  .mg-md ul, .mg-md ol { margin: 8px 0 !important; }
  .mg-md code { font-size: 0.82em !important; }
}
/* mobius-ui:ReducedMotion v1 — keep in sync; library candidate. Diverge below the marker only. */
@media (prefers-reduced-motion: reduce) {
  .mg-orbit, .mg-star, .mg-pulse, .mg-skel, .mg-panel, .mg-scrim, .mg-star-hub, .mg-settings-deck, .mg-settings-backdrop { animation: none !important; }
}
/* /mobius-ui:ReducedMotion */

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

/* ---- Home overview ----------------------------------------------------- */
.mg-home { position: absolute; inset: 0; overflow-y: auto; }
.mg-home-col { max-width: 760px; margin: 0 auto; padding: 30px 24px 64px; }
.mg-home-hero h2 { margin: 0; font-size: 22px; line-height: 1.2; font-weight: 600; letter-spacing: -0.02em; }
.mg-home-hero p { margin: 6px 0 20px; color: var(--muted); font-size: 14px; }
.mg-search {
  position: relative; display: flex; align-items: center; gap: 10px;
  height: 44px; padding: 0 12px 0 14px;
  border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface);
  transition: border-color 160ms ease, box-shadow 160ms ease;
}
.mg-search:focus-within { border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); box-shadow: 0 0 0 1px var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }
.mg-search-icon { width: 18px; height: 18px; color: var(--muted); flex: none; }
.mg-search input {
  flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: transparent;
  color: var(--text); font: 500 16px var(--font);
}
.mg-search input::-webkit-search-cancel-button { display: none; }
.mg-search input::placeholder { color: var(--muted); }
.mg-search input:focus-visible { outline:none; }
.mg-search-kbd {
  font: 600 12px var(--font); color: var(--muted);
  border: 1px solid var(--border); border-radius: 6px; padding: 2px 7px;
}
.mg-search-clear {
  width: 44px; height: 44px; display: grid; place-items: center; border: 0; border-radius: 8px;
  background: transparent; color: var(--muted); cursor: pointer;
}
.mg-search-clear svg { width: 16px; height: 16px; }
.mg-search-clear:hover { background: var(--surface-2); color: var(--text); }

.mg-home-section { margin-top:26px; }
.mg-home-section-head { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; padding: 0 4px; }
.mg-home-section-head h3 { margin: 0; font-size: 15px; font-weight: 650; color: var(--text); }
.mg-home-section-head button { margin-left:auto; font-size:13px; }
.mg-home-section-head button svg { width:16px; height:16px; }
.mg-topic-strip { display:flex; flex-wrap:wrap; gap:0 6px; }
.mg-topic-strip button {
  max-width:100%; min-height:44px; padding:4px 9px; display:flex; align-items:center; gap:6px;
  border:solid transparent; border-width:5px 0; background:var(--surface) padding-box; color:var(--text); cursor:pointer; font:500 12px var(--font);
  text-align:left; overflow-wrap:anywhere; border-radius:9px;
}
@media (hover:hover) {
  .mg-topic-strip button:hover, .mg-find .mg-close:hover, .mg-home-section-head button:hover,
  .mg-find .mg-home-row:hover { background-color:var(--surface-2); color:var(--text); }
}
.mg-home-list { display: flex; flex-direction: column; }
.mg-home-row {
  display: flex; align-items: center; gap: 12px; width: 100%; min-height: 52px;
  padding: 9px 5px; border: 0; border-radius: 8px; background: transparent;
  color: var(--text); text-align: left; cursor: pointer; font: inherit;
}
.mg-home-row + .mg-home-row { border-top:1px solid var(--border); border-radius:0; }
.mg-home-row:hover { background: var(--surface); }
.mg-home-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.mg-home-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mg-home-row-title { font-size: 14px; font-weight: 550; line-height: 1.35; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.mg-home-row-sub { font-size: 13px; color: var(--muted); line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-home-row-meta { flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mg-home-empty { color: var(--muted); font-size: 14px; padding: 8px 4px; }

.mg-home-alert {
  display: flex; align-items: center; gap: 12px; width: 100%; margin-top: 28px;
  padding: 14px 16px; border-radius: 12px; cursor: pointer; text-align: left; font: inherit; color: var(--text);
  border: 1px solid color-mix(in srgb, var(--warning) 45%, var(--border));
  background: color-mix(in srgb, var(--warning) 8%, var(--surface));
}
@media (hover: hover) { .mg-home-alert:hover { background: color-mix(in srgb, var(--warning) 12%, var(--surface)); } }
.mg-home-alert-icon { width: 20px; height: 20px; color: var(--warning); flex: none; }
.mg-home-alert-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.mg-home-alert-main strong { font-size: 14px; font-weight: 650; }
.mg-home-alert-main span { font-size: 13px; color: var(--muted); line-height: 1.45; }
.mg-home-alert-go { width: 16px; height: 16px; color: var(--muted); flex: none; }

.mg-topic-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: 10px; }
.mg-topic-card {
  position: relative; min-width: 0; border: 1px solid var(--border); border-radius: 12px; background: var(--surface);
  transition: border-color 160ms ease, transform 160ms ease;
}
.mg-topic-card:hover { border-color: color-mix(in srgb, var(--topic) 55%, var(--border)); }
.mg-topic-open {
  display: flex; flex-direction: column; gap: 6px; width: 100%; height: 100%; padding: 14px 48px 14px 14px;
  border: 0; background: transparent; color: var(--text); text-align: left; cursor: pointer; font: inherit; border-radius: 12px;
}
.mg-topic-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.mg-topic-head .mg-topic-swatch { transform: translateY(1px); }
.mg-topic-swatch { width: 10px; height: 10px; border-radius: 3px; background: var(--topic); flex: none; }
.mg-topic-title { font-size: 14px; font-weight: 650; line-height: 1.3; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.mg-topic-meta { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mg-topic-notes { display: flex; flex-direction: column; gap: 3px; margin-top: 4px; }
.mg-topic-notes span { font-size: 12.5px; color: color-mix(in srgb, var(--text) 78%, var(--muted)); line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-topic-map {
  position: absolute; top: 4px; right: 4px; width: 44px; height: 44px; display: grid; place-items: center;
  border: 0; border-radius: 9px; background: transparent; color: var(--muted); cursor: pointer;
}
.mg-topic-map svg { width: 18px; height: 18px; }
.mg-topic-map:hover { background: var(--surface-2); color: var(--text); }
.mg-legend-row.is-active { background: var(--sel-fill, var(--surface-2)); font-weight: 650; }
.mg-legend-n { margin-left: auto; padding-left: 8px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mg-legend-clear svg { width: 14px; height: 14px; color: var(--muted); }
@media (max-width: 640px) {
  .mg-home-col { padding: 18px 16px 56px; }
  .mg-home-hero h2 { font-size: 19px; }
  .mg-home-section { margin-top: 18px; }
  .mg-topic-grid { grid-template-columns: minmax(0, 1fr); }
  .mg-search-kbd { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .mg-search, .mg-topic-card { transition: none; }
}

/* ---- List ---------------------------------------------------------------- */
.mg-list { position: absolute; inset: 0; overflow-y: auto; }
.mg-list-col { max-width: 1040px; margin: 0 auto; padding: 20px 24px 64px; }
.mg-list-bar { position: sticky; top: 0; z-index: 2; display: flex; gap: 10px; align-items: center; padding: 12px 0; background: var(--bg); }
.mg-search--compact { flex: 1; height: 42px; }
/* Sort bubbles: they change the list below. The chosen one is filled with the
   text colour; the row's padding keeps focus rings and touch areas unclipped. */
.mg-seg { display: flex; flex: none; margin: -5px -4px; padding: 5px 4px; gap: 8px; }
.mg-seg-btn {
  position: relative; flex: none; height: 36px; padding: 0 14px; border: 1px solid var(--border); border-radius: 999px; background: transparent;
  color: var(--muted); font: 600 14px var(--font); cursor: pointer; white-space: nowrap;
}
@media (any-pointer: coarse) { .mg-seg-btn::after { content: ''; position: absolute; inset: -5px 0; } }
@media (hover: hover) { .mg-seg-btn:not(:disabled):hover { color: var(--text); } }
.mg-seg-btn.is-on, .mg-seg-btn.is-on:not(:disabled):hover { border-color: var(--text); background: var(--text); color: var(--bg); }
.mg-seg-btn:disabled { opacity: .45; cursor: default; }
.mg-list-head {
  display: flex; align-items: center; gap: 14px; padding: 8px 10px 6px;
  font-size: 12px; font-weight: 600; color: var(--muted);
  border-bottom: 1px solid var(--border);
}
.mg-list-head > span:first-child { flex: 1; }
.mg-lrow {
  display: flex; align-items: center; gap: 14px; width: 100%; min-height: 56px; padding: 8px 10px;
  border: 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  background: transparent; color: var(--text); text-align: left; font: inherit; cursor: pointer;
}
.mg-lrow:hover { background: var(--surface); }
.mg-lrow-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mg-lrow-title { font-size: 15px; font-weight: 550; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-lrow-badge { margin-left: 8px; padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 650; color: var(--muted); border: 1px solid var(--border); vertical-align: 1px; }
.mg-lrow-sub { font-size: 13px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-lrow-topic { flex: none; width: 180px; font-size: 12.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-lrow-num { flex: none; width: 48px; text-align: right; font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mg-lrow-date { flex: none; width: 72px; text-align: right; font-size: 12.5px; color: var(--muted); }
.mg-list-group { margin-top: 18px; }
.mg-list-group-head { display: flex; align-items: center; gap: 8px; margin: 0; padding: 6px 10px; font-size: 13px; font-weight: 650; }
.mg-list-group-head button { display: inline-flex; align-items: center; gap: 8px; border: 0; background: transparent; color: var(--text); font: inherit; cursor: pointer; padding: 4px 0; text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 3px; }
.mg-list-group-head button:hover { text-decoration-color: currentColor; }
.mg-list-group-n { font-size: 12px; font-weight: 500; color: var(--muted); }
@media (max-width: 760px) {
  .mg-list-col { padding: 8px 16px 56px; }
  .mg-list-bar { flex-direction: column; align-items: stretch; }
  .mg-search--compact { flex: none; }
  .mg-seg { overflow-x: auto; scrollbar-width: none; }
  .mg-seg::-webkit-scrollbar { display: none; }
  .mg-lrow-topic, .mg-lrow-date, .mg-list-head .mg-lrow-topic, .mg-list-head .mg-lrow-date { display: none; }
}

.mg-act-problem {
  display: flex; gap: 12px; margin-top: 16px; padding: 14px 16px; border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 45%, var(--border));
  background: color-mix(in srgb, var(--warning) 8%, var(--surface));
}
.mg-act-problem > svg { width: 20px; height: 20px; flex: none; color: var(--warning); margin-top: 1px; }
.mg-act-problem p { margin: 0; font-size: 14px; line-height: 1.5; color: var(--text); }
.mg-act-problem .mg-action { margin-top: 10px; }

/* ---- Picker (replaces native select) ------------------------------------ */
.mg-picker { position: relative; }
.mg-tz-picker { min-width: 0; max-width: min(280px, 100%); }
.mg-picker-btn {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;
  height: var(--card-action-height, 36px); padding: 0 8px 0 10px; border: 1px solid var(--border);
  border-radius: var(--card-action-radius, 9px); background: var(--bg);
  color: var(--text); font: 500 13px var(--font); font-variant-numeric: tabular-nums; cursor: pointer; text-align: left;
}
@media (hover: hover) { .mg-picker-btn:hover { border-color: color-mix(in srgb, var(--text) 25%, var(--border)); } }
.mg-picker-btn[aria-expanded="true"] { border-color: var(--focus-edge, color-mix(in srgb, var(--text) 40%, var(--border))); }
.mg-picker-btn svg { width: 16px; height: 16px; color: var(--muted); flex: none; }
.mg-picker-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mg-picker-pop {
  position: absolute; z-index: 40; top: calc(100% + 6px); right: 0; min-width: 100%; width: max-content; max-width: min(320px, 90vw);
  padding: 6px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface);
  box-shadow: 0 14px 40px rgb(0 0 0 / 32%);
}
.mg-picker-search { display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 8px; margin-bottom: 4px; border-bottom: 1px solid var(--border); }
.mg-picker-search svg { width: 15px; height: 15px; color: var(--muted); }
.mg-picker-search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text); font: 500 16px var(--font); }
.mg-picker-list { max-height: 260px; overflow-y: auto; outline: none; }
.mg-picker-opt {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px;
  padding: 0 10px; border-radius: 8px; font-size: 13px; font-variant-numeric: tabular-nums; cursor: pointer; color: var(--text);
}
.mg-picker-opt.is-active { background: var(--surface-2); }
.mg-picker-opt.is-selected { font-weight: 650; }
.mg-picker-opt svg { width: 15px; height: 15px; color: var(--accent); }
.mg-picker-empty { padding: 10px; font-size: 13px; color: var(--muted); }
@media (pointer: coarse) { .mg-picker-opt { min-height: 44px; } }
`;
