import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTopics, recentMemories, relatedMemories, runProblem, searchMemories } from '../ui/overview.js'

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
