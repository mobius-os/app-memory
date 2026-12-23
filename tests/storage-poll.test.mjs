import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSharedMemoryStore } from '../storage.js'

const turn = () => new Promise(resolve => setImmediate(resolve))
async function until(condition) {
  const deadline = Date.now() + 2000
  while (!condition()) {
    assert.ok(Date.now() < deadline, `never reached: ${condition}`)
    await turn()
  }
}

test('the first cached refresh settles before the next poll can start', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen = []
  let finish
  let calls = 0
  const store = makeSharedMemoryStore({
    cacheStore: {
      read: async () => ({ present: true, body: 'cached' }),
      write: async () => {},
    },
    fetchImpl: async () => {
      if (++calls === 1) return new Promise(resolve => { finish = resolve })
      return new Response('newer')
    },
    pollMs: 10,
  })
  const stop = store.subscribe('.ready', entry => seen.push(entry.body))
  t.after(stop)
  await turn()
  assert.deepEqual(seen, ['cached'])
  t.mock.timers.tick(10)
  await turn()
  finish(new Response('first'))
  await turn()
  assert.equal(calls, 1)
  t.mock.timers.tick(10)
  await turn()
  assert.deepEqual(seen, ['cached', 'first', 'newer'])
})

test('a confirmed missing file clears an initial offline error exactly once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let online = false
  const store = makeSharedMemoryStore({
    cacheStore: { read: async () => null, write: async () => {} },
    fetchImpl: async () => {
      if (!online) throw new Error('offline')
      return new Response(null, { status: 404 })
    },
    pollMs: 10,
  })
  const seen = []
  t.after(store.subscribe('.ready', entry => seen.push(entry)))
  await turn()
  online = true
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(10)
    await turn()
  }
  assert.equal(seen[0].error.message, 'offline')
  assert.deepEqual(seen.slice(1), [{ body: null, present: false, error: null }])
})

test('a failed cache lookup falls back to the live file', async () => {
  const store = makeSharedMemoryStore({
    cacheStore: {
      read: async () => { throw new Error('cache unavailable') },
      write: async () => {},
    },
    fetchImpl: async () => new Response('current'),
  })
  assert.deepEqual(await store.getText('.ready'), { value: 'current', present: true, error: null })
})

test('unsubscribing during the first refresh discards a late response and stops polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish
  let signal
  let calls = 0
  const seen = []
  const store = makeSharedMemoryStore({
    cacheStore: {
      read: async () => ({ present: true, body: 'cached' }),
      write: async () => {},
    },
    fetchImpl: async (_url, options) => {
      calls++
      signal = options.signal
      return new Promise(resolve => { finish = resolve })
    },
    pollMs: 10,
  })
  const stop = store.subscribe('.ready', entry => seen.push(entry.body))
  await turn()
  stop()
  assert.equal(signal.aborted, true)
  finish(new Response('late'))
  await turn()
  t.mock.timers.tick(20)
  await turn()
  assert.equal(calls, 1)
  assert.deepEqual(seen, ['cached'])
})

for (const cached of [{ present: true, body: 'cached' }, null]) {
  test(`a first refresh that never completes does not stop later polls (${cached ? 'warm' : 'empty'} cache)`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const seen = []
    const signals = []
    let finishBody
    const store = makeSharedMemoryStore({
      cacheStore: { read: async () => cached, write: async () => {} },
      fetchImpl: async (_url, { signal }) => {
        signals.push(signal)
        if (signals.length > 1) return new Response('newer')
        return { ok: true, status: 200, text: () => new Promise(resolve => { finishBody = resolve }) }
      },
      pollMs: 10,
      refreshTimeoutMs: 100,
    })
    t.after(store.subscribe('.ready', ({ body, error }) => seen.push(error ? error.message : body)))
    await until(() => finishBody)
    t.mock.timers.tick(100)
    await turn()
    assert.equal(signals[0].aborted, true)
    t.mock.timers.tick(10)
    await turn()
    finishBody('stale')
    await turn()
    assert.deepEqual(seen, [cached ? 'cached' : 'Memory took too long to respond.', 'newer'])
  })
}

test('a cache write that never completes delays neither delivery nor later polls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen = []
  let calls = 0
  let writes = 0
  const store = makeSharedMemoryStore({
    cacheStore: { read: async () => null, write: () => { writes++; return new Promise(() => {}) } },
    fetchImpl: async () => new Response(`body ${++calls}`),
    pollMs: 10,
  })
  t.after(store.subscribe('.ready', entry => seen.push(entry.body)))
  await turn()
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(10)
    await turn()
  }
  assert.deepEqual(seen, ['body 1', 'body 2', 'body 3'])
  assert.equal(writes, 1, 'later polls do not pile up writes behind a stuck one')
})

// A bridge that holds the first cache write at its last read before committing.
function slowSaveBridge() {
  const saved = []
  let reads = 0
  const bridge = {
    saved,
    release: null,
    get: async () => {
      if (++reads === 2) await new Promise(resolve => { bridge.release = resolve })
      return null
    },
    set: async (_path, record) => { saved.push(record.entry.body) },
  }
  return bridge
}

test('a slow cache write still lands, and the next poll saves the newer body', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runtimeStorage = slowSaveBridge()
  const seen = []
  let live = 'first'
  const store = makeSharedMemoryStore({
    runtimeStorage, fetchImpl: async () => new Response(live), pollMs: 10,
  })
  t.after(store.subscribe('.ready', entry => seen.push(entry.body)))
  await until(() => runtimeStorage.release)
  live = 'newer'
  t.mock.timers.tick(10)
  await until(() => seen.length === 2)
  runtimeStorage.release()
  await until(() => runtimeStorage.saved.length === 1)
  await turn()
  t.mock.timers.tick(10)
  await until(() => runtimeStorage.saved.length === 2)
  assert.deepEqual(seen, ['first', 'newer'])
  assert.deepEqual(runtimeStorage.saved, ['first', 'newer'])
})

test('unsubscribing during a cache write cancels the write and stops polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runtimeStorage = slowSaveBridge()
  const seen = []
  let calls = 0
  const store = makeSharedMemoryStore({
    runtimeStorage, fetchImpl: async () => new Response(`body ${++calls}`), pollMs: 10,
  })
  const stop = store.subscribe('.ready', entry => seen.push(entry.body))
  await until(() => runtimeStorage.release)
  stop()
  runtimeStorage.release()
  t.mock.timers.tick(20)
  await turn()
  assert.deepEqual(seen, ['body 1'])
  assert.equal(calls, 1)
  assert.deepEqual(runtimeStorage.saved, [])
})

test('a failed pinned read retries until it succeeds, then never polls again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen = []
  let calls = 0
  const store = makeSharedMemoryStore({
    cacheStore: { read: async () => null, write: async () => {} },
    fetchImpl: async () => {
      if (++calls < 3) throw new Error('offline')
      return new Response('graph')
    },
    pollMs: 10,
  })
  t.after(store.subscribe('graph.json', ({ body, error }) => seen.push(error ? error.message : body), { revision: 'a'.repeat(40) }))
  await turn()
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(10)
    await turn()
  }
  assert.deepEqual(seen, ['offline', 'graph'])
  assert.equal(calls, 3)
})
