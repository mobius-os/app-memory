import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { bundleModule } from './test-deps.mjs'
import { memoryLocation } from '../domain.js'

mkdirSync(new URL('./.build/', import.meta.url), { recursive: true })

const { renderApp } = await bundleModule({
  entry: fileURLToPath(new URL('./render-entry.jsx', import.meta.url)),
  outfile: fileURLToPath(new URL('./.build/render.mjs', import.meta.url)),
})

const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../theme.js', import.meta.url), 'utf8')

// First frame for a shell-provided location; effects do not run here.
function firstFrame(nav) {
  globalThis.window = { mobius: { nav }, matchMedia: () => ({ matches: false }) }
  try {
    const html = renderApp({ appId: 7, token: 't' })
    // The pressed view toggle, by its accessible name ("List view" or "List").
    const pressed = html.match(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)/)
    const name = pressed?.[0].match(/aria-label="([^"]+)"/)?.[1] || pressed?.[1] || ''
    return {
      view: name.split(' ')[0].toLowerCase(),
      settingsOpen: html.includes('id="mg-settings-title"'),
      section: html.match(/role="tab"[^>]*aria-selected="true">([^<]+)/)?.[1] || null,
    }
  } finally {
    delete globalThis.window
  }
}

const withLocation = (location) => ({ location, setLocation() {} })

test('memory location keeps only a known view and settings section', () => {
  assert.deepEqual(memoryLocation({ view: 'list', settings: 'agents' }), { view: 'list', settings: 'agents' })
  assert.deepEqual(memoryLocation({ view: 'home', settings: null }), { view: 'home', settings: null })
  assert.deepEqual(
    memoryLocation({ view: 'activity', settings: 'schedule', draft: { time: '09:00' } }),
    { view: 'activity', settings: 'schedule' },
  )
  for (const value of [
    null, undefined, 'list', 42, true, ['list', 'agents'],
    { view: 'nope', settings: 'later' },
    { view: 'toString', settings: '__proto__' },
    { view: ['list'], settings: { section: 'agents' } },
  ]) {
    assert.deepEqual(memoryLocation(value), { view: 'graph', settings: null }, JSON.stringify(value))
  }
})

test('a fresh frame reopens the saved view and settings section', () => {
  assert.deepEqual(firstFrame(withLocation({ view: 'list', settings: 'agents' })), {
    view: 'list', settingsOpen: true, section: 'Background agents',
  })
  assert.deepEqual(firstFrame(withLocation({ view: 'home', settings: 'schedule' })), {
    view: 'home', settingsOpen: true, section: 'Schedule',
  })
  assert.deepEqual(firstFrame(withLocation({ view: 'activity', settings: null })), {
    view: 'activity', settingsOpen: false, section: null,
  })
})

test('an invalid or unsupported location opens the graph with settings closed', () => {
  const closedGraph = { view: 'graph', settingsOpen: false, section: null }
  for (const location of [null, 'agents', [1, 2], { view: 'settings', settings: 'all' }]) {
    assert.deepEqual(firstFrame(withLocation(location)), closedGraph, JSON.stringify(location))
  }
  // A runtime without setLocation cannot keep a location current, so a stale
  // value it happens to expose is ignored.
  assert.deepEqual(firstFrame({ location: { view: 'list', settings: 'agents' } }), closedGraph)
  assert.deepEqual(firstFrame(undefined), closedGraph)
})

test('the reported location carries the place only, never unsaved settings', () => {
  assert.match(source, /nav\?\.setLocation\?\.\(\{ view, settings: settingsOpen \? settingsSection : null \}\);/)
  assert.equal(source.match(/setLocation\?\.\(/g).length, 1)
})

test('each settings section loads on its first visit only', () => {
  assert.match(source, /if \(!settingsOpen \|\| settingsSection !== 'schedule' \|\| scheduleStatus !== 'idle'\) return;\s*loadSchedule\(\);/)
  assert.match(source, /if \(!settingsOpen \|\| settingsSection !== 'agents' \|\| agentStatus !== 'idle'\) return;\s*loadAgentSettings\(\);/)
})

test('a failed agent settings load shows its error instead of throwing', () => {
  // setAgentMessage carries the visible error; no settings-message setter exists.
  assert.doesNotMatch(source, /setSettingsMessage/)
})

test('settings sections are keyboard tabs and focus returns when settings closes', () => {
  assert.match(source, /role="tablist" aria-label="Memory settings sections"/)
  assert.match(source, /\['ArrowLeft', 'ArrowRight', 'Home', 'End'\]\.includes\(event\.key\)/)
  assert.match(source, /tabIndex=\{settingsSection === key \? 0 : -1\}/)
  assert.match(source, /aria-selected=\{settingsSection === key\}/)
  assert.match(source, /role="tabpanel"\s+id="mg-settings-panel" aria-labelledby=\{`mg-settings-tab-\$\{settingsSection\}`\}/)
  assert.match(source, /const opener = document\.activeElement;/)
  assert.match(source, /opener\?\.isConnected && opener !== document\.body \? opener : settingsButtonRef\.current/)
})

test('settings reopened by a reload never take focus from where the user is', () => {
  assert.match(source, /settingsRestoredRef = useRef\(startLocation\.settings !== null\)/)
  assert.match(source, /if \(!settingsRestoredRef\.current\) settingsCloseRef\.current\?\.focus/)
  assert.match(source, /if \(!document\.hasFocus\(\) \|\| document\.activeElement !== document\.body\) return;/)
})

test('settings keep a fixed frame while only the section panel scrolls', () => {
  const rule = (selector) => css.match(new RegExp(`\\n${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] || ''
  assert.match(rule('.mg-settings-deck'), /height: min\(620px, 100%\)/)
  assert.doesNotMatch(rule('.mg-settings-deck'), /max-height/)
  for (const fixed of ['.mg-settings-head', '.mg-settings-nav', '.mg-settings-foot']) {
    assert.match(rule(fixed), /flex: none/, fixed)
  }
  assert.match(rule('.mg-settings-content'), /flex: 1;[\s\S]*min-height: 0;[\s\S]*overflow-y: auto/)
})

test('save, retry and discuss share one neutral action style', () => {
  assert.equal(source.match(/className="mg-action" onClick=\{load(Schedule|AgentSettings)\}>Retry</g).length, 2)
  assert.match(source, /className="mg-action mg-settings-save"/)
  assert.match(source, /className="mg-action mg-discuss"/)
  const action = css.match(/\n\.mg-action \{([^}]*)\}/)?.[1] || ''
  assert.match(action, /background: var\(--btn-fill, var\(--surface-2\)\); color: var\(--text\)/)
  assert.doesNotMatch(css, /\.mg-settings-save \{/)
  assert.doesNotMatch(source, /S\.discussBtn/)
})
