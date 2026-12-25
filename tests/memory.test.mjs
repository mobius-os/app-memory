import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bundleModule } from './test-deps.mjs'
import { canReorderAgentSlots, reorderAgentSlots } from '../ui/backgroundAgentOrder.js'
import { createSimulation, graphSignature } from '../graph/simulation.mjs'
import { readerSections } from '../domain.js'

mkdirSync(new URL('./.build/', import.meta.url), { recursive: true })

test('Memory tunes recall without asking the user to manage search limits', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))
  assert.doesNotMatch(source, /Audited reads|Miss rate|Overreach|Host overrides/)
  assert.doesNotMatch(source, /Advanced search limits|Live reads|Nightly replay/)
  assert.doesNotMatch(source, /\['retrieval', 'Recall'/)
  assert.doesNotMatch(source, /live_depth:\s*policyNumber|night_breadth:\s*policyNumber|night_depth:\s*policyNumber/)
  assert.deepEqual(
    Object.keys(manifest.storage_seeds['settings.json']).sort(),
    ['fallback_model', 'fallback_provider', 'model', 'primary_agent_mode', 'provider', 'secondary_agent_mode'],
  )
  assert.match(source, /if \(!settingsLoaded\)[\s\S]*setSettingsStatus\('error'\)/)
})

test('agent settings follow the canonical configured provider status', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(
    source,
    /\.filter\(\(\[, value\]\) => value && value\.configured\)/,
  )
  assert.doesNotMatch(source, /\bvalue\.authenticated\b/)
})

test('graph maintenance diagnostics stay internal instead of posing as owner actions', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  const constants = readFileSync(new URL('../constants.js', import.meta.url), 'utf8')
  const runner = readFileSync(new URL('../memory_runner.py', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /Graph health|showHealth|healthBadge/)
  assert.doesNotMatch(constants, /healthBadge|healthPanel|sevWarn|sevErr/)
  assert.match(runner, /def _maintenance_diagnostics\(staging: Path\)/)
  assert.match(runner, /def _maintenance_flags\(staging: Path\)/)
})

test('note summaries are visible once while supporting chats stay provenance-only', () => {
  const source = readFileSync(new URL('../ui/SupportingChats.jsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))

  assert.match(source, /Supporting chats/)
  assert.match(source, /Chats used as evidence for this memory\./)
  assert.match(source, /Last activity/)
  assert.match(source, /Open chat/)
  assert.doesNotMatch(source, /Contributed|contribution|snapshot|message\.text|excerpt/i)
  assert.match(app, /mg-note-summary/)
  assert.match(app, /selected\?\.description/)
  assert.doesNotMatch(app, /contribution=\{selected\?\.description\}/)
  assert.ok(manifest.source_files.includes('ui/SupportingChats.jsx'))
  assert.ok(!manifest.source_files.includes('ui/SourceContext.jsx'))
})

const {
  buildLocalGraphData,
  computeRendererFitTransform,
  layoutRendererGraphData,
  normalizeRendererGraphData,
  shouldShowScreenLabel,
  renderWikiLinks,
  nodeRadius,
  safeMemoryPath,
  neutralizeMemoryMarkdown,
  parseDailyCronTime,
  timeToDailyCron,
  MEMORY_SANITIZE_OPTIONS,
  effectiveReadCount,
  makeSharedMemoryStore,
  memoryNoteIntent,
  sortMemoryNodes,
  buildAgentGroups,
  stepBackThroughNodeVisits,
} = await bundleModule({
  entry: fileURLToPath(new URL('../index.jsx', import.meta.url)),
  outfile: fileURLToPath(new URL('./.build/index.mjs', import.meta.url)),
})

test('nodeRadius uses observed reads and ignores legacy importance metadata', () => {
  assert.equal(nodeRadius({ access_count: 0 }), 3.88)
  assert.equal(nodeRadius({ importance: 99, access_count: 0 }), 3.88)
  assert.ok(Math.abs(nodeRadius({ access_count: 7 }) - 7.72) < 1e-9)
})

test('nodeRadius applies the MOC multiplier', () => {
  assert.ok(Math.abs(nodeRadius({ type: 'moc', access_count: 0 }) - 5.1216) < 1e-9)
})

test('nodeRadius guards sparse and malformed node data', () => {
  assert.equal(nodeRadius(), 3.88)
  assert.equal(nodeRadius({ access_count: -2 }), 3.88)
  assert.equal(nodeRadius({ access_count: Infinity }), 3.88)
})

test('effectiveReadCount uses the newest valid cumulative counter', () => {
  assert.equal(effectiveReadCount({ id: 'a', access_count: 2 }, { a: 7 }), 7)
  assert.equal(effectiveReadCount({ id: 'a', access_count: 4 }, { a: -1 }), 4)
  assert.equal(effectiveReadCount({ id: 'a', access_count: 'bad' }, { a: '9' }), 0)
  assert.equal(effectiveReadCount({ id: 'a', access_count: 5 }, { a: 2 }), 5)
})

test('viewer follows the live usage ledger without replacing its graph revision', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(source, /store\.subscribe\('app-state\/usage\.json'/)
  assert.match(source, /usageCountsRef\.current = usageCounts/)
  assert.doesNotMatch(source, /displayGraph|setGraph\([^)]*usage/i)
})

test('Memory list sorts the canonical graph byte field', () => {
  const rows = sortMemoryNodes([
    { id: 'small', title: 'Small', bytes: 900 },
    { id: 'large', title: 'Large', bytes: 2400 },
  ], 'bytes', 'desc')
  assert.deepEqual(rows.map((row) => row.id), ['large', 'small'])
})

test('daily cron helpers round-trip Memory schedule times', () => {
  assert.equal(parseDailyCronTime('30 5 * * *'), '05:30')
  assert.equal(parseDailyCronTime('0 23 * * *'), '23:00')
  assert.equal(timeToDailyCron('05:30'), '30 5 * * *')
  assert.equal(timeToDailyCron('23:00'), '0 23 * * *')
})

test('daily cron helpers reject custom or malformed schedules', () => {
  assert.equal(parseDailyCronTime('*/15 * * * *'), null)
  assert.equal(parseDailyCronTime('30 5 * * 1'), null)
  assert.equal(parseDailyCronTime('60 5 * * *'), null)
  assert.equal(timeToDailyCron('5:30'), null)
  assert.equal(timeToDailyCron('25:00'), null)
})

test('memory note intents accept only one bounded graph node id', () => {
  assert.equal(memoryNoteIntent('note:quiet-ui'), 'quiet-ui')
  assert.equal(memoryNoteIntent(' note:node_2.1 '), 'node_2.1')
  for (const value of [
    null,
    '',
    'setup',
    'note:',
    'note:../secret',
    'note:two words',
    `note:${'x'.repeat(129)}`,
  ]) {
    assert.equal(memoryNoteIntent(value), null)
  }
})

test('a shell note intent opens the node without adding a second Back entry', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(source, /event\.source !== window\.parent/)
  assert.match(source, /event\.data\?\.type !== 'moebius:app-intent'/)
  assert.match(source, /memoryNoteIntent\(event\.data\.intent\)/)
  assert.match(source, /nodesById\.get\(pendingIntentId\)/)
  assert.match(source, /ownBackEntry:\s*false/)
  assert.match(source, /opts\.ownBackEntry !== false/)
})

test('fetch wrapper passes app id into the Memory runner gate', () => {
  const wrapper = readFileSync(new URL('../fetch.sh', import.meta.url), 'utf8')
  assert.match(wrapper, /MEMORY_APP_ID="\$APP_ID"/)
  assert.match(wrapper, /python3 "\$RUNNER" "\$APP_ID"/)
  assert.match(wrapper, /APP_TOKEN/)
  assert.match(wrapper, /refusing symlinked shared memory root/)
  assert.doesNotMatch(wrapper, /service-token|SERVICE_TOKEN|AGENT_TOKEN/)
})

test('manifest activates Memory only through a system prompt contribution', () => {
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.version, manifest.version)
  // Ignored since the platform retired system apps (mobius#1460), but still
  // required by older platforms before they accept a system_prompt fragment.
  assert.equal(manifest.system_app, true)
  assert.equal(manifest.system_prompt, 'memory-core.md')
  assert.deepEqual(manifest.skills, ['memory.md'])
  assert.equal('extensions' in manifest, false)
  assert.equal(manifest.permissions.shared_memory, 'write')
  assert.equal(manifest.permissions.chat_log_access, 'summary_with_deleted')
  assert.equal('job_authority' in manifest.permissions, false)
  assert.equal(manifest.schedule.initialize_on_install, true)
  assert.equal(manifest.embeds_agent, false)
  // A search result is only usable through read, and agents skip saving a
  // correction when they must first go and find the tool.
  for (const name of ['search', 'read', 'remember']) {
    assert.equal(manifest.tools.find((tool) => tool.name === name).always_load, true)
  }
  for (const file of [
    'memory-core.md', 'memory.md', 'memory_search.py', 'memory_index.py', 'memory_read.py', 'memory_runner.py',
    'memory_store.py', 'memory_graph.py', 'memory_text_provider.py',
    'personalization_profile.py', 'remember.py', 'service.py',
  ]) {
    assert.ok(manifest.source_files.includes(file), file)
  }
  assert.deepEqual(manifest.runtime.imports, [
    'react', 'react-dom', 'marked', 'dompurify',
    '@openai/apps-sdk-ui/components/Icon', '@mobius/ui',
  ])
  assert.equal('esm_deps' in manifest.runtime, false)
})

test('reader returns a bounded catalogue then verified pinned body pages', () => {
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))
  const reader = readFileSync(new URL('../memory_search.py', import.meta.url), 'utf8')
  const expander = readFileSync(new URL('../memory_read.py', import.meta.url), 'utf8')
  const corePrompt = readFileSync(new URL('../memory-core.md', import.meta.url), 'utf8')
  const provider = readFileSync(new URL('../memory_text_provider.py', import.meta.url), 'utf8')
  assert.doesNotMatch(reader, /FILES:/)
  assert.match(reader, /MOBIUS_APP_ACTIVITY_V1:/)
  assert.deepEqual(manifest.agent_activities['memory-read'], {
    tool: 'read', running_label: 'Reading',
  })
  assert.match(corePrompt, /Memory's `read`\s+tool \(`memory_read`/)
  assert.match(reader, /ready_pointer\(\)/)
  assert.match(reader, /ranked, others, titles_complete = catalogue\(commit, question\)/)
  assert.match(reader, /node_id in allowed and node_id not in ids/)
  assert.match(reader, /search shortlist, then one pick/)
  assert.match(reader, /MOBIUS_RUN_TOKEN/)
  assert.match(reader, /recall_execution\(request\.lookup_id\)/)
  assert.match(expander, /load_recall_manifest\(lookup_id\)/)
  assert.match(expander, /read_revision_file\(commit, note\["path"\]/)
  assert.match(expander, /byte_start/)
  assert.match(expander, /next_cursor/)
  // Paging guidance travels with the read tool, so it loads when the tool is used.
  const readTool = manifest.tools.find((tool) => tool.name === 'read').description
  assert.match(corePrompt, /`read` tool \(`memory_read`\); its\s+description\s+explains\s+paging/)
  assert.match(readTool, /Read every catalogue page with Memory's `read`[\s\S]*?before\s+deciding/)
  assert.match(readTool, /repeat `read` with the exact same lookup\s+id and selection and that cursor/)
  assert.match(readTool, /never repeat `search` merely because a catalogue or body/)
  assert.match(corePrompt, /Never start the same search again while it is still running/)
  assert.match(provider, /"--tools", ""/)
  assert.match(provider, /"--sandbox", "read-only"/)
  for (const feature of [
    'shell_tool', 'apps', 'browser_use', 'computer_use', 'multi_agent',
    'image_generation', 'goals',
  ]) {
    assert.ok(provider.includes(`"${feature}"`), feature)
  }
  assert.doesNotMatch(provider, /\bGlob\b|\bGrep\b/)
})

test('viewer pins graph and notes to the validated ready commit', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(source, /store\.subscribe\('\.ready'/)
  assert.match(source, /COMMIT_RE\.test/)
  assert.match(source, /store\.subscribe\('graph\.json'/)
  assert.match(source, /revision/)
  assert.doesNotMatch(source, /generations\/\$\{/)
  // No published pointer is an empty Memory, never a blocking wait.
  assert.doesNotMatch(source, /initializing/)
  assert.match(source, /if \(!present \|\| body == null\) \{\s*setRevision\(null\);\s*showEmptyMemory\(\);/)
  assert.match(source, /const showEmptyMemory = \(\) => \{[\s\S]{0,200}?signalEmpty\(\);/)
})

test('note and local-graph tabs use roving focus and a labelled tab panel', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  // The kit's Tabs bring the arrow keys, Home, End and the roving tab stop.
  assert.match(source, /<Tabs variant="segmented" label="Note or local graph" idPrefix="mg-detail" value=\{detailTab\} onChange=\{selectDetailTab\}>/)
  assert.match(source, /id=\{`mg-detail-panel-\$\{detailTab\}`\}[\s\S]*?role="tabpanel"[\s\S]*?aria-labelledby=\{`mg-detail-tab-\$\{detailTab\}`\}/)
})

test('node detail drawer exposes and enforces a modal focus contract', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(source, /role="dialog"/)
  assert.match(source, /aria-modal="true"/)
  assert.match(source, /aria-labelledby="mg-panel-title"/)
  assert.match(source, /panelCloseRef\.current\?\.focus/)
  assert.match(source, /e\.key !== 'Tab'/)
  assert.match(source, /panelOpenerRef\.current/)
})

test('node visit history steps back to the latest node that still exists', () => {
  const nodes = new Map([
    ['a', { id: 'a', title: 'A' }],
    ['b', { id: 'b', title: 'B' }],
  ])
  const visits = [
    { id: 'a', detailTab: 'text', localDepth: 1 },
    { id: 'missing', detailTab: 'graph', localDepth: 3 },
    { id: 'b', detailTab: 'graph', localDepth: 2 },
  ]

  const first = stepBackThroughNodeVisits(visits, nodes)
  assert.equal(first.node.id, 'b')
  assert.equal(first.visit.detailTab, 'graph')
  assert.deepEqual(first.remaining, visits.slice(0, 2))

  const second = stepBackThroughNodeVisits(first.remaining, nodes)
  assert.equal(second.node.id, 'a')
  assert.deepEqual(second.remaining, [])
})

test('runner liveness is tied to the live app row, not a generic extension', () => {
  const runner = readFileSync(new URL('../memory_runner.py', import.meta.url), 'utf8')
  const provider = readFileSync(new URL('../memory_text_provider.py', import.meta.url), 'utf8')
  assert.match(runner, /\/api\/apps\/\{app_id\}/)
  assert.match(runner, /\/api\/apps\/\{app_id\}\/job-context/)
  assert.match(runner, /\/api\/chat-logs/)
  assert.doesNotMatch(runner, /app_extensions|extensions\.memory_graph/)
  assert.doesNotMatch(runner, /app\.background_agents|codex_sdk_runner|service-token|SERVICE_TOKEN|AGENT_TOKEN/)
  assert.match(provider, /"--tools", ""/)
})

test('settings expose app-level background agent overrides', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  const runner = readFileSync(new URL('../memory_runner.py', import.meta.url), 'utf8')
  const priorityList = readFileSync(new URL('../ui/BackgroundAgentList.jsx', import.meta.url), 'utf8')
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))
  assert.match(source, /primary_agent_mode/)
  assert.match(source, /secondary_agent_mode/)
  assert.match(source, /primaryAgentMode === 'app' \? 'app' : 'system'/)
  assert.match(source, /secondaryAgentMode === 'app' \? 'app' : 'system'/)
  assert.match(source, /Background agents/)
  assert.match(source, /<ModelPicker/)
  assert.match(source, /useSettingsDefault=\{primaryAgentMode === 'system'\}/)
  assert.match(source, /useSettingsDefault=\{secondaryAgentMode === 'system'\}/)
  assert.match(source, /onSettingsDefault=\{\(\) => setPrimaryAgentModeChoice\('system'\)\}/)
  assert.match(source, /onSettingsDefault=\{\(\) => setSecondaryAgentModeChoice\('system'\)\}/)
  assert.match(source, /setPrimaryAgentModeChoice\('app'\)/)
  assert.match(source, /setSecondaryAgentModeChoice\('app'\)/)
  assert.match(source, /<BackgroundAgentList/)
  assert.match(source, /onMove=\{reorderAgents\}/)
  assert.match(source, /reorderDisabled=\{!canReorderAgents\}/)
  assert.match(priorityList, /mobius-agent-priority-handle/)
  assert.match(priorityList, /onPointerDown/)
  assert.match(priorityList, /event\.key === 'ArrowUp'/)
  assert.match(priorityList, /itemLabels/)
  assert.match(priorityList, /aria-live="polite"/)
  assert.ok(manifest.source_files.includes('ui/BackgroundAgentList.jsx'))
  assert.ok(manifest.source_files.includes('ui/backgroundAgentOrder.js'))
  assert.ok(source.indexOf("{ key: 'claude', label: 'Claude Code' }")
    < source.indexOf("{ key: 'codex', label: 'OpenAI Codex' }"))
  assert.match(source, /Boolean\(providerValue \|\| modelValue\)/)
  assert.match(source, /Boolean\(fallbackProviderValue \|\| fallbackModelValue\)/)
  assert.match(source, /effort: null/)
  assert.match(source, /fallback_effort: null/)
  assert.doesNotMatch(source, /EffortStepper|EFFORT_LEVELS|agentEffort/)
  const picker = readFileSync(new URL('../ui/ModelPicker.jsx', import.meta.url), 'utf8')
  const theme = readFileSync(new URL('../theme.js', import.meta.url), 'utf8')
  assert.match(picker, /role="dialog"/)
  assert.match(picker, /aria-modal="true"/)
  assert.match(picker, /event\.key !== 'Tab'/)
  assert.match(picker, /function ClaudeLogo/)
  assert.match(picker, /function OpenAILogo/)
  assert.doesNotMatch(picker, /effort/i)
  assert.match(picker, /Default from settings/)
  assert.match(picker, /aria-label=\{triggerLabel\}/)
  assert.match(picker, /aria-pressed=\{useSettingsDefault\}/)
  assert.match(picker, /aria-pressed=\{selected\}/)
  assert.match(picker, /\{open && createPortal\([\s\S]*document\.body,\s*\)\}/)
  assert.match(picker, /event\.target === event\.currentTarget\) closeSheet\(\)/)
  assert.match(picker, /mobius-model-sheet__close" onClick=\{closeSheet\}/)
  assert.match(picker, /closeRef\.current\?\.focus\?\.\(\)/)
  assert.match(picker, /triggerRef\.current\?\.focus\?\.\(\)/)
  assert.match(theme, /\.mobius-model-sheet__backdrop\s*\{[\s\S]*position:fixed[\s\S]*z-index:1000/)
  assert.match(runner, /primary_agent_mode.*in \("custom", "app"\)/)
  assert.match(runner, /secondary_agent_mode.*in \("custom", "app"\)/)
  assert.match(runner, /def _settings/)
  assert.match(runner, /def _agent_choices/)
  assert.match(runner, /job-context/)
})

test('agent order swaps exact overrides and refuses inherited positional rows', () => {
  const primary = { mode: 'app', provider: 'claude', model: 'claude-primary' }
  const fallback = { mode: 'app', provider: 'codex', model: 'codex-fallback' }
  const before = [primary, fallback]
  const after = reorderAgentSlots(before, 1, 0)
  assert.equal(canReorderAgentSlots(before), true)
  assert.deepEqual(after, [fallback, primary])
  assert.notEqual(after[0], fallback)

  const inherited = [{ mode: 'system' }, fallback]
  assert.equal(canReorderAgentSlots(inherited), false)
  assert.equal(reorderAgentSlots(inherited, 0, 1), inherited)
})

test('live model groups deduplicate ids without a stale app-local registry', () => {
  assert.deepEqual(buildAgentGroups({
    claude: [
      { id: 'claude-current', name: 'Current' },
      { id: 'claude-current', name: 'Duplicate' },
      { id: '  claude-current  ', name: '  Duplicate after normalization  ' },
      { id: '   ', name: 'Empty id' },
    ],
    codex: [{ id: ' codex-current ', name: '  ' }],
  }), [
    { key: 'claude', label: 'Claude Code', models: [{ id: 'claude-current', name: 'Current' }] },
    { key: 'codex', label: 'OpenAI Codex', models: [{ id: 'codex-current', name: 'codex-current' }] },
  ])
  assert.deepEqual(buildAgentGroups(null), [])
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /FALLBACK_AGENT_GROUPS|claude-opus-4-8|gpt-5\.5/)
  assert.match(source, /Could not load available models/)
})

test('renderWikiLinks replaces slugs with note titles and keeps aliases', () => {
  const md = 'See [[abc]] and [[def|custom label]] and [[missing]].'
  const out = renderWikiLinks(md, [
    { id: 'abc', title: 'Alpha Beta' },
    { id: 'def', title: 'Delta Echo' },
  ])
  assert.equal(
    out,
    'See [Alpha Beta](#memory-node-abc) and [custom label](#memory-node-def) and [missing](#memory-node-missing).',
  )
})

test('buildLocalGraphData returns a depth-limited neighborhood', () => {
  const graph = {
    nodes: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
      { id: 'd', title: 'D' },
      { id: 'e', title: 'E' },
      { id: 'f', title: 'F' },
    ],
    edges: [
      { source: 'a', target: 'b', kind: 'link' },
      { source: 'b', target: 'c', kind: 'link' },
      { source: 'c', target: 'd', kind: 'link' },
      { source: 'd', target: 'e', kind: 'link' },
      { source: 'e', target: 'f', kind: 'link' },
    ],
  }
  const oneHop = buildLocalGraphData(graph, 'a', 1)
  assert.deepEqual(oneHop.nodes.map((n) => n.id).sort(), ['a', 'b'])
  assert.equal(oneHop.nodes.find((n) => n.id === 'a').localDepth, 0)
  assert.equal(oneHop.nodes.find((n) => n.id === 'b').localDepth, 1)
  assert.equal(oneHop.nodes.every((n) => n.showLabelAlways), true)
  assert.deepEqual(oneHop.links.map((e) => `${e.source}-${e.target}`), ['a-b'])

  const capped = buildLocalGraphData(graph, 'a', 99)
  assert.deepEqual(capped.nodes.map((n) => n.id).sort(), ['a', 'b', 'c', 'd', 'e'])
  assert.equal(capped.links.length, 4)
})

test('screen labels keep global graph selective at low zoom', () => {
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc' }, 0.2, 0, { mode: 'global', compact: true }), true)
  // Topic names may all show once zoom reaches the readable floor: the
  // renderer drops any label that would overlap another.
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc' }, 0.2, 1, { mode: 'global', compact: true }), true)
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc' }, 0.15, 1, { mode: 'global', compact: true }), false)
  assert.equal(shouldShowScreenLabel({ id: 'plain' }, 0.89, 0, { mode: 'global' }), false)
  assert.equal(shouldShowScreenLabel({ id: 'plain' }, 1.1, 5, { mode: 'global' }), true)
  assert.equal(shouldShowScreenLabel({ id: 'plain' }, 1.1, 6, { mode: 'global' }), false)
  assert.equal(shouldShowScreenLabel({ id: 'plain' }, 1.1, 1, { mode: 'global', compact: true }), true)
  assert.equal(shouldShowScreenLabel({ id: 'plain' }, 1.1, 2, { mode: 'global', compact: true }), false)
})

test('screen labels show local center and nearby nodes before distant nodes', () => {
  assert.equal(shouldShowScreenLabel({ id: 'center', localDepth: 0 }, 0.1, 99, { mode: 'local' }), true)
  assert.equal(shouldShowScreenLabel({ id: 'near', localDepth: 1 }, 0.72, 99, { mode: 'local' }), true)
  assert.equal(shouldShowScreenLabel({ id: 'far', localDepth: 2 }, 1.14, 0, { mode: 'local' }), false)
  assert.equal(shouldShowScreenLabel({ id: 'far', localDepth: 2 }, 1.15, 0, { mode: 'local' }), true)
})

test('screen labels keep local hubs labelled as navigation anchors when zoomed out', () => {
  // Below every local distance threshold (0.72 / 1.15 / 1.7) and outranked,
  // so only the hub guarantee can keep these labels on screen.
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc', localDepth: 1 }, 0.5, 99, { mode: 'local' }), true)
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc', localDepth: 2 }, 1.1, 99, { mode: 'local' }), true)
  assert.equal(shouldShowScreenLabel({ id: 'hub', type: 'moc', localDepth: 4 }, 0.2, 99, { mode: 'local', compact: true }), true)
  // Non-hubs at the same distance and zoom stay suppressed.
  assert.equal(shouldShowScreenLabel({ id: 'plain', localDepth: 1 }, 0.5, 99, { mode: 'local' }), false)
  assert.equal(shouldShowScreenLabel({ id: 'plain', localDepth: 4 }, 0.2, 99, { mode: 'local', compact: true }), false)
})

test('normalizeRendererGraphData clones nodes and drops dangling links', () => {
  const out = normalizeRendererGraphData({
    nodes: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B', x: 12, y: -3 },
    ],
    links: [
      { source: 'a', target: 'b', kind: 'link' },
      { source: 'a', target: 'missing', kind: 'link' },
    ],
  }, 400, 300)

  assert.equal(out.nodes.length, 2)
  assert.equal(out.links.length, 1)
  assert.equal(out.links[0].source.id, 'a')
  assert.equal(out.links[0].target.id, 'b')
  assert.equal(out.nodes.find((n) => n.id === 'b').x, 12)
  assert.equal(Number.isFinite(out.nodes.find((n) => n.id === 'a').x), true)
})

test('computeRendererFitTransform centers finite graph bounds within limits', () => {
  const fit = computeRendererFitTransform([
    { id: 'a', x: -100, y: -50 },
    { id: 'b', x: 100, y: 50 },
  ], 400, 300, { padding: 40, minScale: 0.5, maxScale: 1.2 })

  assert.equal(fit.k <= 1.2, true)
  assert.equal(fit.k >= 0.5, true)
  assert.equal(Math.round(fit.x), 200)
  assert.equal(Math.round(fit.y), 150)
})

test('SVG graph layout is deterministic, finite, and does not mutate input', () => {
  const input = {
    nodes: Array.from({ length: 60 }, (_, index) => ({
      id: `node-${index}`,
      title: `Node ${index}`,
      type: index % 15 === 0 ? 'moc' : 'note',
      access_count: index % 10,
    })),
    links: Array.from({ length: 59 }, (_, index) => ({
      source: `node-${index}`,
      target: `node-${index + 1}`,
      kind: index % 8 === 0 ? 'moc' : 'link',
    })),
  }
  const snapshot = structuredClone(input)
  const first = layoutRendererGraphData(input, 960, 640, { mode: 'global' })
  const second = layoutRendererGraphData(input, 960, 640, { mode: 'global' })

  assert.deepEqual(input, snapshot)
  assert.equal(first.nodes.length, 60)
  assert.equal(first.links.length, 59)
  assert.deepEqual(
    first.nodes.map(({ x, y }) => [x, y]),
    second.nodes.map(({ x, y }) => [x, y]),
  )
  for (const node of first.nodes) {
    assert.equal(Number.isFinite(node.x), true, `${node.id} x`)
    assert.equal(Number.isFinite(node.y), true, `${node.id} y`)
  }
})

test('graph layout separates topics: members sit nearer their own topic than any other', () => {
  const topics = ['alpha', 'beta', 'gamma', 'delta']
  const nodes = []
  const links = []
  for (const topic of topics) {
    nodes.push({ id: topic, title: topic, type: 'moc' })
    for (let i = 0; i < 40; i += 1) {
      const id = `${topic}-${i}`
      nodes.push({ id, title: id, type: 'note', mocs: [topic] })
      links.push({ source: id, target: topic, kind: 'moc' })
      if (i) links.push({ source: id, target: `${topic}-${i - 1}`, kind: 'link' })
    }
  }
  // Cross-topic links that would collapse a naive layout into one ball.
  for (let i = 0; i < 40; i += 3) {
    links.push({ source: `alpha-${i}`, target: `beta-${i}`, kind: 'link' })
    links.push({ source: `gamma-${i}`, target: `delta-${i}`, kind: 'link' })
    links.push({ source: `beta-${i}`, target: `gamma-${(i + 7) % 40}`, kind: 'link' })
  }
  const out = layoutRendererGraphData({ nodes, links }, 960, 640, { mode: 'global' })
  const centroid = (topic) => {
    const members = out.nodes.filter((node) => (node.mocs?.[0] || node.id) === topic)
    return {
      x: members.reduce((sum, node) => sum + node.x, 0) / members.length,
      y: members.reduce((sum, node) => sum + node.y, 0) / members.length,
    }
  }
  const centers = Object.fromEntries(topics.map((topic) => [topic, centroid(topic)]))
  let nearestOwn = 0
  for (const node of out.nodes) {
    const own = node.mocs?.[0] || node.id
    const distance = (topic) => Math.hypot(node.x - centers[topic].x, node.y - centers[topic].y)
    if (topics.every((topic) => topic === own || distance(own) < distance(topic))) nearestOwn += 1
  }
  assert.ok(nearestOwn / out.nodes.length > 0.97, `only ${nearestOwn}/${out.nodes.length} nodes sit with their topic`)
})

test('graph layout scales to large graphs and reuses cached positions', () => {
  const nodes = Array.from({ length: 1500 }, (_, index) => ({
    id: `n${index}`,
    type: index % 100 === 0 ? 'moc' : 'note',
    mocs: index % 100 === 0 ? [] : [`n${Math.floor(index / 100) * 100}`],
  }))
  const links = nodes.slice(1).map((node, index) => ({ source: node.id, target: `n${index}`, kind: 'link' }))
  const started = performance.now()
  const graph = normalizeRendererGraphData({ nodes, links })
  const sim = createSimulation(graph.nodes, graph.links, { mode: 'global' })
  sim.tick(20)
  const perTick = (performance.now() - started) / 20
  assert.ok(perTick < 60, `tick took ${perTick.toFixed(1)}ms`)

  sim.run(400)
  const cached = sim.positions()
  const warm = createSimulation(normalizeRendererGraphData({ nodes, links }).nodes, graph.links, { mode: 'global', cached })
  assert.equal(warm.alpha, 0, 'an unchanged graph starts settled from the cache')
  assert.equal(warm.nodes[7].x, cached.get('n7').x)

  const grown = normalizeRendererGraphData({ nodes: [...nodes, { id: 'new', mocs: ['n0'] }], links })
  const partial = createSimulation(grown.nodes, grown.links, { mode: 'global', cached })
  assert.ok(partial.alpha > 0 && partial.alpha < 0.5, 'a new note warm-starts instead of a full re-layout')
  assert.equal(graphSignature(graph.nodes, graph.links), graphSignature(warm.nodes, graph.links))
  assert.notEqual(graphSignature(graph.nodes, graph.links), graphSignature(grown.nodes, grown.links))
})

test('graph normalization drops duplicate ids and their ambiguous links', () => {
  const graph = normalizeRendererGraphData({
    nodes: [
      { id: 'stable', title: 'First' },
      { id: 'stable', title: 'Duplicate' },
      { id: 'other', title: 'Other' },
    ],
    links: [
      { source: 'stable', target: 'other' },
      { source: 'missing', target: 'other' },
    ],
  }, 800, 600)

  assert.deepEqual(graph.nodes.map((node) => node.title), ['First', 'Other'])
  assert.equal(graph.links.length, 1)
})

test('graph renderer draws on an accessible canvas without global runtime script loading', () => {
  const source = readFileSync(new URL('../graph/render.jsx', import.meta.url), 'utf8')
  const entry = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  const constants = readFileSync(new URL('../constants.js', import.meta.url), 'utf8')

  assert.match(source, /<canvas/)
  assert.match(source, /role="application"/)
  assert.match(source, /aria-live="polite"/)
  assert.match(source, /key === 'Enter'/)
  assert.match(source, /key === 'Escape'/)
  assert.match(source, /Retry graph/)
  assert.match(source, /signal\?\.\('error', \{\s*phase: 'graph_layout'/)
  assert.match(source, /requestAnimationFrame/)
  assert.match(source, /onVisibilityChange/)
  assert.doesNotMatch(source, /PIXI|WebGL|loadScriptOnce/)
  assert.doesNotMatch(entry, /graphRuntime|loadScriptOnce|D3_URL|PIXI_URL/)
  assert.doesNotMatch(constants, /d3@|pixi\.js@/)
})

test('safeMemoryPath accepts normal markdown note paths and encodes segments', () => {
  assert.equal(safeMemoryPath('notes/about me.md'), 'notes/about%20me.md')
  assert.equal(safeMemoryPath('mocs/platform.md'), 'mocs/platform.md')
})

test('safeMemoryPath rejects traversal, absolute, empty, and non-markdown paths', () => {
  const bad = [
    null,
    undefined,
    '',
    '   ',
    '/etc/passwd',
    '..\\notes\\x.md',
    'notes/../../service-token.txt',
    'notes/./x.md',
    'notes//x.md',
    'notes/x.md?inline=1',
    'notes/x.md#frag',
    'notes/x.txt',
  ]
  for (const path of bad) {
    assert.equal(safeMemoryPath(path), null, String(path))
  }
})

test('neutralizeMemoryMarkdown keeps labels but removes urls before rendering', () => {
  const md = [
    '![remote pixel](https://example.test/track.png)',
    '[source](https://example.test/page)',
    '[local](notes/idea.md)',
  ].join('\n')
  const out = neutralizeMemoryMarkdown(md)

  assert.ok(out.includes('remote pixel'))
  assert.ok(out.includes('source'))
  assert.ok(out.includes('local'))
  assert.ok(!out.includes('https://'))
  assert.ok(!out.includes('notes/idea.md'))
})

test('neutralizeMemoryMarkdown leaves wikilink syntax for renderWikiLinks', () => {
  const md = 'See [[some-note]] and [[other|alias]] but not [ext](https://evil.test/x).'
  const out = renderWikiLinks(neutralizeMemoryMarkdown(md), [
    { id: 'some-note', title: 'Some Note' },
  ])
  assert.ok(out.includes('[Some Note](#memory-node-some-note)'))
  assert.ok(out.includes('[alias](#memory-node-other)'))
  assert.ok(!out.includes('https://evil.test'))
})

test('memory sanitizer forbids network-bearing tags and attributes', () => {
  assert.ok(MEMORY_SANITIZE_OPTIONS.FORBID_TAGS.includes('img'))
  assert.ok(MEMORY_SANITIZE_OPTIONS.FORBID_TAGS.includes('iframe'))
  assert.ok(MEMORY_SANITIZE_OPTIONS.FORBID_TAGS.includes('form'))
  assert.ok(MEMORY_SANITIZE_OPTIONS.FORBID_ATTR.includes('src'))
  assert.ok(MEMORY_SANITIZE_OPTIONS.FORBID_ATTR.includes('srcset'))
  // href is deliberately NOT forbidden — wikilink anchors need it; the
  // restrictNoteHtml pass strips every non-#memory-node- href instead.
  assert.ok(!MEMORY_SANITIZE_OPTIONS.FORBID_ATTR.includes('href'))
})

// ── makeSharedMemoryStore: offline read-through + subscribe repaint ──────────
// A fake cache (plain Map) and a controllable fetch let these run with no
// network and no browser caches — the same shape the offline harness drives.
function makeFakeCache() {
  const m = new Map()
  return {
    map: m,
    read: async (k) => (m.has(k) ? m.get(k) : null),
    write: async (k, e) => { m.set(k, e) },
  }
}

test('store getJSON caches the graph then serves it offline', async () => {
  const cacheStore = makeFakeCache()
  let online = true
  const graph = JSON.stringify({ nodes: [{ id: 'a' }], edges: [], problems: [] })
  const fetchImpl = async () => {
    if (!online) throw new TypeError('Failed to fetch')
    return { ok: true, status: 200, text: async () => graph }
  }
  const store = makeSharedMemoryStore({ getToken: () => 't', fetchImpl, cacheStore, pollMs: 0 })

  const first = await store.getJSON('graph.json')
  assert.equal(first.present, true)
  assert.deepEqual(first.value.nodes, [{ id: 'a' }])

  // Network goes down; the read-through cache still answers from the mirror.
  online = false
  const offlineRead = await store.getJSON('graph.json')
  assert.equal(offlineRead.present, true, 'cached graph served offline')
  assert.deepEqual(offlineRead.value.nodes, [{ id: 'a' }])
  assert.equal(offlineRead.error, null)
})

test('store reads graph blobs from an exact Git revision', async () => {
  const seen = []
  const commit = '0123456789abcdef0123456789abcdef01234567'
  const fetchImpl = async (url) => {
    seen.push(url)
    return { ok: true, status: 200, text: async () => '{"nodes":[]}' }
  }
  const store = makeSharedMemoryStore({
    getToken: () => 't', fetchImpl, cacheStore: makeFakeCache(), pollMs: 0,
  })

  await store.getJSON('graph.json', { revision: commit })

  const parsed = new URL(seen[0], 'https://mobius.local')
  assert.equal(parsed.pathname, '/api/storage/shared-git/memory/repository')
  assert.equal(parsed.searchParams.get('revision'), commit)
  assert.equal(parsed.searchParams.get('file'), 'graph.json')
})

test('store getText with no cache and offline reports an error, not a crash', async () => {
  const cacheStore = makeFakeCache()
  const fetchImpl = async () => { throw new TypeError('Failed to fetch') }
  const store = makeSharedMemoryStore({ getToken: () => 't', fetchImpl, cacheStore, pollMs: 0 })
  const r = await store.getText('notes/x.md')
  assert.equal(r.present, false)
  assert.equal(r.value, null)
  assert.ok(r.error, 'no cache + offline surfaces an error to render the error state')
})

test('store falls back when a sandbox throws on Cache Storage access', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    get() { throw new DOMException('sandboxed', 'SecurityError') },
  })
  try {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      text: async () => '{"schema":2,"commit":"0123456789abcdef0123456789abcdef01234567"}',
    })
    const store = makeSharedMemoryStore({
      getToken: () => 't', fetchImpl, pollMs: 0,
    })
    const result = await store.getText('.ready')
    assert.equal(result.present, true)
    assert.match(result.value, /0123456789abcdef0123456789abcdef01234567/)
    assert.equal(result.error, null)
  } finally {
    if (prior) Object.defineProperty(globalThis, 'caches', prior)
    else delete globalThis.caches
  }
})

test('store persists warmed shared data across opaque-frame reloads through app storage', async () => {
  const records = new Map()
  const runtimeStorage = {
    async get(path) { return records.get(path) ?? null },
    async set(path, value) { records.set(path, value); return { synced: true } },
  }
  const revision = '0123456789abcdef0123456789abcdef01234567'
  const graph = JSON.stringify({ nodes: [{ id: 'persisted' }], edges: [], problems: [] })
  let online = true
  const fetchImpl = async () => {
    if (!online) throw new TypeError('Failed to fetch')
    return { ok: true, status: 200, text: async () => graph }
  }

  const firstFrame = makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    getToken: () => 't', fetchImpl, runtimeStorage, pollMs: 0,
  })
  assert.equal((await firstFrame.getJSON('graph.json', { revision })).value.nodes[0].id, 'persisted')
  assert.equal(records.size, 1, 'the warmed graph was copied into private app storage')

  online = false
  const reloadedOpaqueFrame = makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    getToken: () => 't', fetchImpl, runtimeStorage, pollMs: 0,
  })
  const offline = await reloadedOpaqueFrame.getJSON('graph.json', { revision })
  assert.equal(offline.error, null)
  assert.equal(offline.present, true)
  assert.equal(offline.value.nodes[0].id, 'persisted')
})

test('app-storage cache keeps one exact revision per logical Memory file', async () => {
  const records = new Map()
  let writeCount = 0
  const runtimeStorage = {
    async get(path) { return records.get(path) ?? null },
    async set(path, value) { writeCount += 1; records.set(path, value); return { synced: true } },
  }
  let online = true
  let body = '{"revision":1}'
  const fetchImpl = async () => {
    if (!online) throw new TypeError('offline')
    return { ok: true, status: 200, text: async () => body }
  }
  const rev1 = '1111111111111111111111111111111111111111'
  const rev2 = '2222222222222222222222222222222222222222'
  const store = makeSharedMemoryStore({
    authoritativeVersionedReads: true, fetchImpl, runtimeStorage, pollMs: 0 })
  await store.getJSON('graph.json', { revision: rev1 })
  body = '{"revision":2}'
  await store.getJSON('graph.json', { revision: rev2 })
  assert.equal(records.size, 1, 'new graph revisions replace the same bounded logical slot')
  assert.equal(writeCount, 2)

  // A cached read revalidates in the background. The unchanged network body
  // must not become a write every poll interval.
  await store.getJSON('graph.json', { revision: rev2 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(writeCount, 2, 'unchanged revalidation does not rewrite app storage')

  online = false
  assert.equal((await store.getJSON('graph.json', { revision: rev2 })).value.revision, 2)
  const old = await store.getJSON('graph.json', { revision: rev1 })
  assert.equal(old.present, false, 'the rev2 body is never mislabeled as the requested rev1 body')
  assert.ok(old.error)
})

test('a late old revision cannot evict a newer offline graph revision', async () => {
  const records = new Map()
  const runtimeStorage = {
    async get(path) { return records.get(path) ?? null },
    async set(path, value) { records.set(path, value); return { synced: true } },
  }
  let online = true
  let releaseOld
  let markOldStarted
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  const oldStarted = new Promise((resolve) => { markOldStarted = resolve })
  const oldRevision = '1111111111111111111111111111111111111111'
  const newRevision = '2222222222222222222222222222222222222222'
  const fetchImpl = async (requestUrl) => {
    if (!online) throw new TypeError('offline')
    const isOld = requestUrl.includes(oldRevision)
    if (isOld) {
      markOldStarted()
      await oldGate
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ revision: isOld ? 1 : 2 }),
    }
  }
  const store = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage, fetchImpl, pollMs: 0 })
  const pendingOld = store.getJSON('graph.json', { revision: oldRevision })
  await oldStarted
  assert.equal((await store.getJSON('graph.json', { revision: newRevision })).value.revision, 2)
  releaseOld()
  await pendingOld

  online = false
  const reloaded = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage, fetchImpl, pollMs: 0 })
  const result = await reloaded.getJSON('graph.json', { revision: newRevision })
  assert.equal(result.error, null)
  assert.equal(result.value.revision, 2)
})

test('detaching a retired subscription prevents its late response from replacing the current revision', async () => {
  const records = new Map()
  let resolveCurrent
  const currentSaved = new Promise((resolve) => { resolveCurrent = resolve })
  const runtimeStorage = {
    async get(path) { return records.get(path) ?? null },
    async set(path, value) { records.set(path, value); resolveCurrent(); return { synced: true } },
  }
  let online = true
  let releaseOld
  let markOldStarted
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  const oldStarted = new Promise((resolve) => { markOldStarted = resolve })
  const oldRevision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const newRevision = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const fetchImpl = async (requestUrl) => {
    if (!online) throw new TypeError('offline')
    const isOld = requestUrl.includes(oldRevision)
    if (isOld) {
      markOldStarted()
      await oldGate
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ revision: isOld ? 1 : 2 }),
    }
  }
  const store = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage, fetchImpl, pollMs: 0 })
  const detachOld = store.subscribe('graph.json', () => {}, { revision: oldRevision })
  await oldStarted
  detachOld()
  const detachCurrent = store.subscribe('graph.json', () => {}, { revision: newRevision })
  await currentSaved
  releaseOld()
  await new Promise((resolve) => setTimeout(resolve, 20))
  detachCurrent()

  online = false
  const reloaded = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage, fetchImpl, pollMs: 0 })
  const result = await reloaded.getJSON('graph.json', { revision: newRevision })
  assert.equal(result.error, null)
  assert.equal(result.value.revision, 2)
})

test('cache commit rechecks ownership after a delayed bridge read across store instances', async () => {
  const records = new Map()
  let reads = 0
  let releaseDelayedRead
  let markDelayedRead
  const delayedReadGate = new Promise((resolve) => { releaseDelayedRead = resolve })
  const delayedReadStarted = new Promise((resolve) => { markDelayedRead = resolve })
  const runtimeStorage = {
    async get(path) {
      const captured = records.get(path) ?? null
      reads += 1
      if (reads === 2) {
        markDelayedRead()
        await delayedReadGate
      }
      return captured
    },
    async set(path, value) { records.set(path, value) },
  }
  let online = true
  const oldRevision = '1111111111111111111111111111111111111111'
  const newRevision = '2222222222222222222222222222222222222222'
  const fetchImpl = async (requestUrl) => {
    if (!online) throw new TypeError('offline')
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ revision: requestUrl.includes(oldRevision) ? 1 : 2 }),
    }
  }
  const options = { runtimeStorage, fetchImpl, pollMs: 0 }
  const oldStore = makeSharedMemoryStore(options)
  const newStore = makeSharedMemoryStore(options)
  const pendingOld = oldStore.getJSON('graph.json', { revision: oldRevision })
  await delayedReadStarted
  assert.equal((await newStore.getJSON('graph.json', { revision: newRevision })).value.revision, 2)
  releaseDelayedRead()
  await pendingOld

  online = false
  const reloaded = makeSharedMemoryStore(options)
  const result = await reloaded.getJSON('graph.json', { revision: newRevision })
  assert.equal(result.error, null)
  assert.equal(result.value.revision, 2)
})

test('versioned app-storage commit prevents cross-frame stale cache overwrite', async () => {
  let record = null
  let version = 0
  let blockOld = true
  let releaseOld
  let markOldStarted
  const oldGate = new Promise((resolve) => { releaseOld = resolve })
  const oldStarted = new Promise((resolve) => { markOldStarted = resolve })
  const makeBridge = () => ({
    async get() { return record },
    async set(_path, value) { record = value },
    async getWithVersion() {
      const captured = { value: record, version: version ? `"${version}"` : null }
      if (blockOld) {
        blockOld = false
        markOldStarted()
        await oldGate
      }
      return captured
    },
    async durableWrite(_path, value, condition) {
      const expected = version ? `"${version}"` : null
      const accepted = condition.ifNoneMatch ? version === 0 : condition.ifMatch === expected
      if (!accepted) {
        const error = new Error('conflict')
        error.code = 'conflict'
        throw error
      }
      record = value
      version += 1
      return { durability: 'synced', version: `"${version}"` }
    },
  })
  let online = true
  const oldRevision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const newRevision = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const fetchImpl = async (requestUrl) => {
    if (!online) throw new TypeError('offline')
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ revision: requestUrl.includes(oldRevision) ? 1 : 2 }),
    }
  }
  const oldStore = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(), fetchImpl, pollMs: 0 })
  const newStore = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(), fetchImpl, pollMs: 0 })
  const pendingOld = oldStore.getJSON('graph.json', { revision: oldRevision })
  await oldStarted
  assert.equal((await newStore.getJSON('graph.json', { revision: newRevision })).value.revision, 2)
  releaseOld()
  await pendingOld

  online = false
  const reloaded = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(), fetchImpl, pollMs: 0 })
  const result = await reloaded.getJSON('graph.json', { revision: newRevision })
  assert.equal(result.error, null)
  assert.equal(result.value.revision, 2)
})

test('newer mutable body retries a lost cross-frame cache commit once the older body lands', async () => {
  let record = null
  let version = 0
  let releaseOldFetch
  let markOldFetchStarted
  let releaseNewRead
  let markNewReadStarted
  const oldFetchGate = new Promise((resolve) => { releaseOldFetch = resolve })
  const oldFetchStarted = new Promise((resolve) => { markOldFetchStarted = resolve })
  const newReadGate = new Promise((resolve) => { releaseNewRead = resolve })
  const newReadStarted = new Promise((resolve) => { markNewReadStarted = resolve })
  const makeBridge = (blockVersionedRead = false) => ({
    async get() { return record },
    async set(_path, value) { record = value; version += 1 },
    async getWithVersion() {
      const captured = { value: record, version: version ? `"${version}"` : null }
      if (blockVersionedRead) {
        blockVersionedRead = false
        markNewReadStarted()
        await newReadGate
      }
      return captured
    },
    async durableWrite(_path, value, condition) {
      const expected = version ? `"${version}"` : null
      const accepted = condition.ifNoneMatch ? version === 0 : condition.ifMatch === expected
      if (!accepted) {
        const error = new Error('conflict')
        error.code = 'conflict'
        throw error
      }
      record = value
      version += 1
      return { durability: 'synced', version: `"${version}"` }
    },
  })
  let online = true
  const oldFetch = async () => {
    if (!online) throw new TypeError('offline')
    markOldFetchStarted()
    await oldFetchGate
    return { ok: true, status: 200, text: async () => 'old-ready-body' }
  }
  const newFetch = async () => {
    if (!online) throw new TypeError('offline')
    return { ok: true, status: 200, text: async () => 'new-ready-body' }
  }
  const oldStore = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(), fetchImpl: oldFetch, pollMs: 0 })
  const newStore = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(true), fetchImpl: newFetch, pollMs: 0 })
  const pendingOld = oldStore.getText('.ready')
  await oldFetchStarted
  const pendingNew = newStore.getText('.ready')
  await newReadStarted
  releaseOldFetch()
  assert.equal((await pendingOld).value, 'old-ready-body')
  releaseNewRead()
  assert.equal((await pendingNew).value, 'new-ready-body')

  online = false
  const reloaded = makeSharedMemoryStore({
    authoritativeVersionedReads: true, runtimeStorage: makeBridge(), fetchImpl: newFetch, pollMs: 0 })
  const result = await reloaded.getText('.ready')
  assert.equal(result.error, null)
  assert.equal(result.value, 'new-ready-body')
})

test('cache CAS retry stays bounded under continuous contention', async () => {
  let attempts = 0
  const runtimeStorage = {
    async get() { return null },
    async set() {},
    async getWithVersion() { return { value: null, version: null } },
    async durableWrite() {
      attempts += 1
      const error = new Error('conflict')
      error.code = 'conflict'
      throw error
    },
  }
  const store = makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    runtimeStorage,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{"live":true}' }),
    pollMs: 0,
  })
  assert.deepEqual((await store.getJSON('graph.json')).value, { live: true })
  assert.equal(attempts, 3)
})

test('older runtimes keep Memory cache writes on the non-CAS compatibility path', async () => {
  let installed = false
  let casRead = false
  let casWrite = false
  let stored = null
  const runtimeStorage = {
    onConflict() { installed = true; return () => {} },
    async get() { return stored },
    async set(_path, value) { stored = value },
    async getWithVersion() { casRead = true; return { value: stored, version: null } },
    async durableWrite() { casWrite = true; return { durability: 'synced' } },
  }
  const store = makeSharedMemoryStore({
    runtimeStorage,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{"live":true}' }),
    pollMs: 0,
  })
  assert.deepEqual((await store.getJSON('graph.json')).value, { live: true })
  assert.equal(installed, false)
  assert.equal(casRead, false)
  assert.equal(casWrite, false)
  assert.equal(stored.entry.body, '{"live":true}')
})

test('a delayed cache conflict commits the refused fresher revision before acknowledgment', async () => {
  let listener
  let record = {
    requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=old',
    entry: { body: '{"revision":1}', present: true },
    cacheStartedAt: 1,
  }
  let version = 1
  let firstRecovery = true
  const runtimeStorage = {
    onConflict(cb) { listener = cb; return () => {} },
    async get() { return record },
    async set(_path, value) { record = value },
    async getWithVersion() { return { value: record, version: `"${version}"` } },
    async durableWrite(_path, value) {
      if (firstRecovery) {
        firstRecovery = false
        return { durability: 'queued' }
      }
      record = value
      version += 1
      return { durability: 'synced', version: `"${version}"` }
    },
  }
  // Opening the cache installs the bridge-level conflict handler.
  await makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    runtimeStorage,
    fetchImpl: async () => { throw new TypeError('offline') },
    pollMs: 0,
  }).getJSON('graph.json', { revision: 'missing' })

  const fresher = {
    requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=new',
    entry: { body: '{"revision":2}', present: true },
    cacheStartedAt: 2,
  }
  const conflict = { path: 'offline-cache/slot.json', refusedValue: fresher }
  assert.equal(await listener(conflict), false, 'queued recovery remains unacknowledged')
  assert.equal(await listener(conflict), true, 'accepted replay acknowledges the conflict')
  assert.deepEqual(record, fresher)
})

test('a queued cache recovery remains unacknowledged until its value is authoritative', async () => {
  let listener
  const old = {
    requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=old',
    entry: { body: '{"revision":1}', present: true },
    cacheStartedAt: 1,
  }
  const candidate = {
    requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=new',
    entry: { body: '{"revision":2}', present: true },
    cacheStartedAt: 2,
  }
  let authoritative = old
  let writes = 0
  const runtimeStorage = {
    onConflict(cb) { listener = cb; return () => {} },
    async get() { return authoritative },
    async set() {},
    async getWithVersion() { return { value: authoritative, version: '"1"' } },
    async durableWrite() { writes += 1; return { durability: 'queued' } },
  }
  await makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    runtimeStorage,
    fetchImpl: async () => { throw new TypeError('offline') },
    pollMs: 0,
  }).getJSON('graph.json', { revision: 'missing' })

  const conflict = { path: 'offline-cache/slot.json', refusedValue: candidate }
  assert.equal(await listener(conflict), false)
  assert.equal(await listener(conflict), false, 'a replay cannot acknowledge a pending overlay')
  assert.equal(writes, 2)

  authoritative = candidate
  assert.equal(await listener(conflict), true, 'the server-confirmed candidate is acknowledged')
  assert.equal(writes, 2)
})

test('an offline cache overlay never confirms a conflict', async () => {
  let listener
  const candidate = {
    requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=new',
    entry: { body: '{"revision":2}', present: true },
    cacheStartedAt: 2,
  }
  let writes = 0
  const runtimeStorage = {
    onConflict(cb) { listener = cb; return () => {} },
    async get() { return candidate },
    async set() {},
    async getWithVersion() { return { value: candidate, version: '"1"', offline: true } },
    async durableWrite() { writes += 1; return { durability: 'queued' } },
  }
  await makeSharedMemoryStore({
    authoritativeVersionedReads: true,
    runtimeStorage,
    fetchImpl: async () => { throw new TypeError('offline') },
    pollMs: 0,
  }).getJSON('graph.json', { revision: 'missing' })

  assert.equal(await listener({ path: 'offline-cache/slot.json', refusedValue: candidate }), false)
  assert.equal(writes, 0)
})

test('cache conflicts acknowledge stale and identical candidates without rewriting', async () => {
  const cases = [
    {
      name: 'stale candidate',
      current: {
        requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=new',
        entry: { body: '{"revision":2}', present: true },
        cacheStartedAt: 3,
      },
      candidate: {
        requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=old',
        entry: { body: '{"revision":1}', present: true },
        cacheStartedAt: 2,
      },
    },
    {
      name: 'identical candidate',
      current: {
        requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=same',
        entry: { body: '{"revision":2}', present: true },
        cacheStartedAt: 1,
      },
      candidate: {
        requestKey: '/api/storage/shared/memory/git?file=graph.json&revision=same',
        entry: { body: '{"revision":2}', present: true },
        cacheStartedAt: 2,
      },
    },
  ]

  for (const { name, current, candidate } of cases) {
    let listener
    let writes = 0
    const runtimeStorage = {
      onConflict(cb) { listener = cb; return () => {} },
      async get() { return current },
      async set() {},
      async getWithVersion() { return { value: current, version: '"1"' } },
      async durableWrite() { writes += 1; return { durability: 'synced' } },
    }
    await makeSharedMemoryStore({
    authoritativeVersionedReads: true,
      runtimeStorage,
      fetchImpl: async () => { throw new TypeError('offline') },
      pollMs: 0,
    }).getJSON('graph.json', { revision: 'missing' })

    assert.equal(await listener({
      path: 'offline-cache/slot.json',
      refusedValue: candidate,
    }), true, `${name} is acknowledged`)
    assert.equal(writes, 0, `${name} does not rewrite the current slot`)
  }
})

test('store getText caches a note then serves it offline', async () => {
  const cacheStore = makeFakeCache()
  let online = true
  let body = '# hello\nworld'
  const fetchImpl = async () => {
    if (!online) throw new TypeError('offline')
    return { ok: true, status: 200, text: async () => body }
  }
  const store = makeSharedMemoryStore({ getToken: () => 't', fetchImpl, cacheStore, pollMs: 0 })
  const first = await store.getText('notes/n.md')
  assert.equal(first.value, '# hello\nworld')
  online = false
  const offline = await store.getText('notes/n.md')
  assert.equal(offline.value, '# hello\nworld', 'cached note served offline')
})

test('store subscribe repaints when an external write changes the body, and brackets revalidation', async () => {
  const cacheStore = makeFakeCache()
  let body = 'v1'
  let visible = true
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => body })
  const store = makeSharedMemoryStore({
    getToken: () => 't', fetchImpl, cacheStore, pollMs: 5,
    isVisible: () => visible,
  })

  const bodies = []
  const reval = []
  const unsub = store.subscribe(
    'notes/n.md',
    ({ body }) => bodies.push(body),
    { onRevalidate: (b) => reval.push(b) },
  )

  // Let the initial read + first revalidation settle.
  await new Promise((r) => setTimeout(r, 30))
  assert.ok(bodies.includes('v1'), 'initial body delivered')
  assert.ok(reval.includes(true) && reval.includes(false), 'revalidation brackets fired (true then false)')

  // Simulate an external (agent/cron) write to this path, then a poll tick.
  body = 'v2-agent-wrote-this'
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(bodies[bodies.length - 1], 'v2-agent-wrote-this', 'view repainted on external write')

  // No change => no extra repaint (dedupe).
  const countBefore = bodies.length
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(bodies.length, countBefore, 'no repaint when body is unchanged')

  unsub()
})

test('store subscribe paints cached value first when offline, before any network', async () => {
  const cacheStore = makeFakeCache()
  // Pre-seed the cache as if a previous online session had stored the graph.
  const graphUrl = '/api/storage/shared/memory/graph.json'
  cacheStore.map.set(graphUrl, { body: JSON.stringify({ nodes: [{ id: 'seed' }] }), present: true })
  const fetchImpl = async () => { throw new TypeError('offline') }
  const store = makeSharedMemoryStore({ getToken: () => 't', fetchImpl, cacheStore, pollMs: 0 })

  const seen = []
  const unsub = store.subscribe('graph.json', ({ body }) => seen.push(body))
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(seen.length >= 1, 'cached value painted even though network is down')
  assert.match(seen[0], /seed/)
  unsub()
})

test('reader suppresses only complete duplicate text and keeps linked content', () => {
  assert.deepEqual(readerSections('Coffee', 'Coffee', 'Coffee\n'), { summary: '', showBody: false })
  assert.deepEqual(readerSections('Coffee', 'Dark roast', 'Dark roast'), { summary: '', showBody: true })
  assert.deepEqual(readerSections('Coffee', 'Dark roast', 'Dark roast on weekdays'), { summary: 'Dark roast', showBody: true })
  assert.equal(readerSections('[[Coffee]]', '', '[[Coffee]]').showBody, true)
})

test('every ui and graph module ships in source_files', () => {
  const manifest = JSON.parse(readFileSync(new URL('../mobius.json', import.meta.url), 'utf8'))
  for (const dir of ['ui', 'graph']) {
    for (const name of readdirSync(new URL(`../${dir}/`, import.meta.url))) {
      if (/\.(m?js|jsx)$/.test(name)) assert.ok(manifest.source_files.includes(`${dir}/${name}`), `${dir}/${name}`)
    }
  }
})
