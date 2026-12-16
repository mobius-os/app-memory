import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSharedMemoryStore } from '../storage.js'

const turn = () => new Promise(resolve => setImmediate(resolve))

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
  let calls = 0
  const seen = []
  const store = makeSharedMemoryStore({
    cacheStore: {
      read: async () => ({ present: true, body: 'cached' }),
      write: async () => {},
    },
    fetchImpl: async () => {
      calls++
      return new Promise(resolve => { finish = resolve })
    },
    pollMs: 10,
  })
  const stop = store.subscribe('.ready', entry => seen.push(entry.body))
  await turn()
  stop()
  finish(new Response('late'))
  await turn()
  t.mock.timers.tick(20)
  await turn()
  assert.equal(calls, 1)
  assert.deepEqual(seen, ['cached'])
})
