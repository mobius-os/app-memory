import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTopics, noModelAvailable, recentMemories, relatedMemories, runProblem, searchMemories } from '../ui/overview.js'

const nodes = [
  { id: 'hub-a', type: 'moc', title: 'Building apps' },
  { id: 'hub-b', type: 'moc', title: 'About the user' },
  { id: 'index', type: 'moc', title: 'Home' },
  { id: 'n1', type: 'note', title: 'User prefers calm UI', mocs: ['hub-b'], tags: ['design'], description: 'Restrained visuals', access_count: 9, updated: '2026-12-01' },
  { id: 'n2', type: 'note', title: 'Apps use the Möbius icon set', mocs: ['hub-a', 'hub-b'], tags: [], description: 'Interface icons', access_count: 3, updated: '2026-12-05' },
  { id: 'n3', type: 'note', title: 'Server restarts need approval', mocs: [], description: 'Never restart without asking', access_count: 0, updated: '' },
]

test('search requires every word, ranks title hits first and folds accents', () => {
  assert.deepEqual(searchMemories(nodes, 'mobius icon').map((n) => n.id), ['n2'])
  assert.deepEqual(searchMemories(nodes, 'calm').map((n) => n.id), ['n1'])
  assert.deepEqual(searchMemories(nodes, 'restart asking').map((n) => n.id), ['n3'])
  assert.deepEqual(searchMemories(nodes, 'design').map((n) => n.id), ['n1'])
  assert.deepEqual(searchMemories(nodes, '   '), [])
  assert.deepEqual(searchMemories(nodes, 'nonexistent'), [])
})

test('reads only break ties between equally matching notes', () => {
  const pool = [
    { id: 'title', title: 'Garden plan', description: '', access_count: 0 },
    { id: 'summary', title: 'Weekend notes', description: 'garden chores', access_count: 5000 },
    { id: 'title-read', title: 'Garden tools', description: '', access_count: 4 },
  ]
  assert.deepEqual(searchMemories(pool, 'gard').map((n) => n.id), ['title-read', 'title', 'summary'])
})

test('topics list filed notes by reads and drop empty index hubs', () => {
  const topics = buildTopics(nodes)
  assert.deepEqual(topics.map((t) => t.id), ['hub-b', 'hub-a'])
  assert.deepEqual(topics[0].notes.map((n) => n.id), ['n1', 'n2'])
  assert.equal(topics[0].latest, '2026-12-05')
})

test('recent memories skip hubs and undated notes', () => {
  assert.deepEqual(recentMemories(nodes).map((n) => n.id), ['n2', 'n1'])
})

test('related memories follow links in both directions', () => {
  const graph = { nodes, edges: [{ source: 'n1', target: 'n2' }, { source: 'n3', target: 'n1' }, { source: 'hub-b', target: 'n1' }] }
  assert.deepEqual(relatedMemories(graph, 'n1').map((n) => n.id), ['n2', 'n3'])
})

test('run problems explain unavailable models and stay quiet for healthy runs', () => {
  assert.equal(runProblem({ status: 'published' }), null)
  assert.match(runProblem({ status: 'degraded', attempted_agents: [{ skipped_reason: 'provider_unavailable' }] }), /No background model/)
  assert.match(runProblem({ status: 'failed' }), /stopped before finishing/)
})

test('the model button and message share one unavailable-model check', () => {
  const some = { status: 'degraded', attempted_agents: [{ skipped_reason: 'provider_unavailable' }, { skipped_reason: 'timeout' }] }
  assert.equal(noModelAvailable(some), false)
  assert.doesNotMatch(runProblem(some), /No background model/)
  assert.equal(noModelAvailable({ attempted_agents: [{ skipped_reason: 'provider_unavailable' }] }), true)
  assert.equal(noModelAvailable({ attempted_agents: [] }), false)
  assert.equal(noModelAvailable(null), false)
})
