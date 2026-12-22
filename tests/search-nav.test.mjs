import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openSearchEntry } from '../ui/searchNav.js'

// A fake window.mobius.nav: open() returns a handle whose outcome the test
// settles (or never settles), and keeps the Back/Forward handlers.
function fakeNav() {
  const nav = { calls: [] }
  nav.open = (label, handlers) => {
    let settle
    const handle = { label, handlers, closed: false, outcome: new Promise((resolve) => { settle = resolve }) }
    handle.settle = (status) => settle({ status })
    handle.close = () => { handle.closed = true; settle({ status: 'cancelled' }) }
    nav.calls.push(handle)
    return handle
  }
  return nav
}

function drawer() {
  const state = { open: false, ref: { current: null } }
  state.setOpen = (value) => { state.open = value }
  return state
}

test('search opens at once and drops the entry when the shell refuses it', async () => {
  const nav = fakeNav()
  const s = drawer()
  const settled = openSearchEntry(nav, s.ref, s.setOpen)
  assert.equal(s.open, true)
  assert.equal(nav.calls[0].label, 'memory-search')
  nav.calls[0].settle('rejected')
  await settled
  assert.equal(s.open, true)
  assert.equal(s.ref.current, null)
})

test('search stays open while the shell never answers', async () => {
  const nav = fakeNav()
  const s = drawer()
  openSearchEntry(nav, s.ref, s.setOpen)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(s.open, true)
  assert.equal(s.ref.current, nav.calls[0])
})

test('an owned entry closes on Back and reopens on Forward', async () => {
  const nav = fakeNav()
  const s = drawer()
  const settled = openSearchEntry(nav, s.ref, s.setOpen)
  const handle = nav.calls[0]
  handle.settle('owned')
  await settled
  assert.equal(s.ref.current, handle)
  handle.handlers.onBack()
  assert.equal(s.open, false)
  assert.equal(s.ref.current, null)
  handle.handlers.onForward()
  assert.equal(s.open, true)
  assert.equal(s.ref.current, handle)
})

test('dismissing before the shell answers cancels the entry without reopening', async () => {
  const nav = fakeNav()
  const s = drawer()
  const settled = openSearchEntry(nav, s.ref, s.setOpen)
  // What the app's dismiss does: close the handle, forget it, close the drawer.
  s.ref.current.close()
  s.ref.current = null
  s.setOpen(false)
  await settled
  assert.equal(nav.calls[0].closed, true)
  assert.equal(s.open, false)
  assert.equal(s.ref.current, null)
})

test('search still opens outside the shell', async () => {
  const s = drawer()
  await openSearchEntry(undefined, s.ref, s.setOpen)
  assert.equal(s.open, true)
  assert.equal(s.ref.current, null)
})

test('the app opens search only through the shared entry helper', () => {
  const source = readFileSync(new URL('../index.jsx', import.meta.url), 'utf8')
  assert.match(source, /openSearchEntry\(window\.mobius\?\.nav, searchNav, setSearchOpen\)/)
  assert.doesNotMatch(source, /nav\.open\('memory-search'/)
})
