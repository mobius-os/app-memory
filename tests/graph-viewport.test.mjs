import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_ZOOM,
  MIN_ZOOM,
  overviewProjection,
  topicTransforms,
  projectNodes,
  overviewBridges,
  noteDetailLevels,
  detailOpacity,
  topicCaption,
  pinchRendererTransform,
  scaleRendererTransformAt,
} from '../graph/viewport.mjs'

test('anchored zoom keeps the graph point under the chosen screen point', () => {
  const start = { x: 40, y: -10, k: 0.5 }
  const anchor = { x: 140, y: 90 }
  const next = scaleRendererTransformAt(start, anchor, 1.25)

  assert.equal((anchor.x - start.x) / start.k, (anchor.x - next.x) / next.k)
  assert.equal((anchor.y - start.y) / start.k, (anchor.y - next.y) / next.k)
})

test('pinch zoom follows both finger spread and moving centroid', () => {
  const next = pinchRendererTransform(
    { x: 0, y: 0, k: 1 },
    { x: 100, y: 100 },
    { x: 120, y: 90 },
    2,
  )

  assert.deepEqual(next, { x: -80, y: -110, k: 2 })
})

test('pinch zoom remains inside the graph zoom range', () => {
  const center = { x: 0, y: 0 }
  assert.equal(pinchRendererTransform({ x: 0, y: 0, k: 1 }, center, center, 100).k, MAX_ZOOM)
  assert.equal(pinchRendererTransform({ x: 0, y: 0, k: 1 }, center, center, 0).k, MIN_ZOOM)
})

test('overview adapts to a tall or wide pane without changing stored positions', () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({ x: i * 100, y: -i * 100 }))
  const phone = overviewProjection(nodes, 400, 760, 20)
  const wide = overviewProjection(nodes, 1000, 500, 20)
  assert.equal(phone.x, 1)
  assert.ok(phone.y > 1.7)
  assert.ok(wide.x > 2)
  assert.equal(wide.y, 1)
  assert.deepEqual(nodes.at(-1), { x: 900, y: -900 })
  assert.deepEqual(overviewProjection(nodes.slice(0, 2), 400, 760, 20), { x: 1, y: 1 })
})

test('overview bridges prefer well-connected notes, bounding dense pairs in both directions', () => {
  const a = { id: 'a', topic: 'A' }
  const b = id => ({ id, topic: 'B' })
  const links = [{ s: a, t: b('b1') }, { s: a, t: b('b2') }, { s: b('b3'), t: a },
    { s: a, t: a, sameCluster: true }, { s: a, t: { id: 'c', topic: 'C' } }]
  const degree = { b1: 1, b2: 3, b3: 5 }
  const bridges = overviewBridges(links, node => node.topic, new Map(), id => degree[id] || 0)
  assert.deepEqual([...bridges], [links[2], links[1], links[4]])
  assert.equal(links.length, 5)
})

test('overview captions keep complete phrases and short names', () => {
  assert.equal(topicCaption('Reading'), 'Reading')
  assert.equal(topicCaption('The weekly garden log'), 'Weekly garden log')
  assert.equal(topicCaption('Cooking & baking basics'), 'Cooking')
  assert.equal(topicCaption('Repairing old bikes'), 'Repairing old bikes')
  assert.equal(topicCaption('Garden planning for vegetable beds'), 'Garden planning')
})

test('wide, portrait and short panes spread topics without flattening their shapes', () => {
  const square = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 0, y: 80 }, { x: 80, y: 80 }]
  const nodes = [...square, ...square.map(({ x, y }) => ({ x: x + 1200, y: y + 1200 }))]
  const sim = { nodes, clusterKeys: ['a', 'b'], clusterOf: [0, 0, 0, 0, 1, 1, 1, 1] }
  const graph = { nodes: nodes.map(node => ({ ...node })) }
  for (const [width, height] of [[1318, 614], [390, 708], [844, 279]]) {
    const transforms = topicTransforms(sim, width, height, 20)
    projectNodes({ sim, graph, transforms })
    const [a, b, c, , d] = graph.nodes
    assert.ok(Math.abs((b.x - a.x) - (c.y - a.y)) < 1e-8)
    assert.equal(b.y, a.y)
    assert.equal(c.x, a.x)
    assert.equal(d.x - a.x > d.y - a.y, width > height)
    assert.deepEqual(nodes[4], { x: 1200, y: 1200 })
  }
})

test('the overview keeps each topic and its largest notes, then reveals smaller notes on zoom', () => {
  const sim = {
    nodes: Array.from({ length: 11 }, (_, i) => ({ id: i, type: i === 0 ? 'moc' : 'note' })),
    radii: [3, 4, 5, 6, 8, 8, 9, 10, 11, 12, 3],
    clusterOf: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
    clusterKeys: ['large', 'small'],
  }
  const levels = noteDetailLevels(sim, new Map([[5, new Set([0, 8])]]))
  const visible = zoom => sim.nodes.filter(n => detailOpacity(levels.get(n.id), zoom)).map(n => n.id)
  assert.deepEqual(visible(1), [0, 5, 6, 7, 8, 9, 10])
  assert.ok(visible(1.6).length > visible(1).length)
  assert.ok(visible(1.6).length < visible(2.6).length)
  assert.equal(visible(2.6).length, sim.nodes.length)
  assert.equal(detailOpacity(levels.get(1), 0.8), 0)
  const halfway = detailOpacity(levels.get(1), levels.get(1) + 0.1)
  assert.ok(halfway > 0 && halfway < 1)
  assert.equal(detailOpacity(levels.get(1), 1.4, true), 1)
  assert.equal(detailOpacity(levels.get(1), 1, true), 0)
})

test('cross-topic links favour endpoints available without zooming', () => {
  const hub = { topic: 'A', id: 'a' }
  const links = [1, 2, 3].map(id => ({ s: hub, t: { id, topic: 'B' } }))
  const bridges = overviewBridges(links, n => n.topic, new Map([[1, 1.8], [2, 1.4]]))
  assert.deepEqual([...bridges], [links[2], links[1]])
})
