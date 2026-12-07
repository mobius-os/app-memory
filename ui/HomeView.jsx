import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Compass, Search, Warning, X } from '@openai/apps-sdk-ui/components/Icon'
import { effectiveReadCount, relDate } from '../domain.js'
import {
  buildTopics,
  mostReadMemories,
  recentMemories,
  runProblem,
  SEARCH_LIMIT,
  searchMemories,
} from './overview.js'

// Memory's front door. It answers three questions in order: can I find what
// it knows (search), is anything wrong (an exception line only when a run did
// not finish), and what does it know (recent notes, topics, most relied on).

function useSharedJson(store, path) {
  const [value, setValue] = useState(null)
  useEffect(() => store.subscribe(path, ({ body, present, error }) => {
    if (error && body == null) return
    if (!present || body == null) { setValue(null); return }
    try { setValue(JSON.parse(body)) } catch { setValue(null) }
  }), [store, path])
  return value
}

function useSharedLineCount(store, path) {
  const [count, setCount] = useState(0)
  useEffect(() => store.subscribe(path, ({ body, present, error }) => {
    if (error && body == null) return
    setCount(present && body ? body.split('\n').filter(Boolean).length : 0)
  }), [store, path])
  return count
}

function NoteRow({ node, color, meta, onOpen }) {
  return (
    <button type="button" className="mg-home-row" onClick={() => onOpen(node)}>
      <span className="mg-home-dot" style={{ background: color }} aria-hidden="true" />
      <span className="mg-home-row-main">
        <span className="mg-home-row-title">{node.title || node.id}</span>
        {node.description ? <span className="mg-home-row-sub">{node.description}</span> : null}
      </span>
      {meta ? <span className="mg-home-row-meta">{meta}</span> : null}
    </button>
  )
}

export function HomeView({
  store,
  graph,
  usageCounts,
  colorForNode,
  topicColor,
  onOpenNode,
  onShowTopic,
  onOpenActivity,
}) {
  const [query, setQuery] = useState('')
  const inputRef = useRef(null)
  const readsOf = (node) => effectiveReadCount(node, usageCounts)
  const run = useSharedJson(store, 'app-state/run-status.json')
  const waiting = useSharedLineCount(store, 'app-state/captures.jsonl')

  const topics = useMemo(() => buildTopics(graph.nodes, { readsOf }), [graph, usageCounts]) // eslint-disable-line react-hooks/exhaustive-deps
  const recent = useMemo(() => recentMemories(graph.nodes, 6), [graph])
  const relied = useMemo(() => mostReadMemories(graph.nodes, 5, readsOf), [graph, usageCounts]) // eslint-disable-line react-hooks/exhaustive-deps
  const results = useMemo(
    () => searchMemories(graph.nodes, query, { readsOf }),
    [graph, query, usageCounts], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const problem = runProblem(run)
  const searching = query.trim().length > 0
  const noteCount = graph.nodes.filter((n) => n.type !== 'moc').length

  // "/" focuses search from anywhere on the page, like most modern tools.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return
      const tag = event.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || event.target?.isContentEditable) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="mg-home mg-scroll">
      <div className="mg-home-col">
        <section className="mg-home-hero" aria-labelledby="mg-home-title">
          <h2 id="mg-home-title">What Möbius remembers</h2>
          <p>
            {noteCount.toLocaleString()} memories across {topics.length} topics
            {run?.finished_at ? `, last reviewed ${relDate(run.finished_at)}` : ''}.
          </p>
          <label className="mg-search">
            <Search className="mg-search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              placeholder="Search memories"
              aria-label="Search memories"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) { event.preventDefault(); setQuery('') }
                if (event.key === 'Enter' && results[0]) onOpenNode(results[0])
              }}
            />
            {searching ? (
              <button type="button" className="mg-search-clear" onClick={() => { setQuery(''); inputRef.current?.focus() }} aria-label="Clear search">
                <X aria-hidden="true" />
              </button>
            ) : <kbd className="mg-search-kbd" aria-hidden="true">/</kbd>}
          </label>
        </section>

        {searching ? (
          <section className="mg-home-section" aria-live="polite" aria-label="Search results">
            <div className="mg-home-section-head">
              <h3>{results.length ? `${results.length}${results.length === SEARCH_LIMIT ? '+' : ''} matches` : 'No matches'}</h3>
            </div>
            {results.length ? (
              <div className="mg-home-list">
                {results.map((node) => (
                  <NoteRow
                    key={node.id}
                    node={node}
                    color={colorForNode(node)}
                    meta={node.type === 'moc' ? 'Topic' : `${readsOf(node)} reads`}
                    onOpen={onOpenNode}
                  />
                ))}
              </div>
            ) : (
              <p className="mg-home-empty">Nothing matches “{query.trim()}”. Try fewer or different words.</p>
            )}
          </section>
        ) : (
          <>
            {problem && (
              <button type="button" className="mg-home-alert" onClick={onOpenActivity}>
                <Warning className="mg-home-alert-icon" aria-hidden="true" />
                <span className="mg-home-alert-main">
                  <strong>Last night’s review didn’t finish</strong>
                  <span>
                    {problem}
                    {waiting ? ` ${waiting} new ${waiting === 1 ? 'memory is' : 'memories are'} waiting.` : ''}
                  </span>
                </span>
                <ArrowRight className="mg-home-alert-go" aria-hidden="true" />
              </button>
            )}

            {recent.length > 0 && (
              <section className="mg-home-section" aria-labelledby="mg-recent-title">
                <div className="mg-home-section-head"><h3 id="mg-recent-title">Recently learned</h3></div>
                <div className="mg-home-list">
                  {recent.map((node) => (
                    <NoteRow key={node.id} node={node} color={colorForNode(node)} meta={relDate(node.updated)} onOpen={onOpenNode} />
                  ))}
                </div>
              </section>
            )}

            {topics.length > 0 && (
              <section className="mg-home-section" aria-labelledby="mg-topics-title">
                <div className="mg-home-section-head">
                  <h3 id="mg-topics-title">Topics</h3>
                  <span>{topics.length}</span>
                </div>
                <div className="mg-topic-grid">
                  {topics.map((topic) => (
                    <article key={topic.id} className="mg-topic-card" style={{ '--topic': topicColor(topic.id) }}>
                      <button type="button" className="mg-topic-open" onClick={() => onOpenNode(topic.hub)}>
                        <span className="mg-topic-head">
                          <span className="mg-topic-swatch" aria-hidden="true" />
                          <span className="mg-topic-title">{topic.title}</span>
                        </span>
                        <span className="mg-topic-meta">
                          {topic.count} {topic.count === 1 ? 'memory' : 'memories'}
                          {topic.latest ? ` · updated ${relDate(topic.latest)}` : ''}
                        </span>
                        <span className="mg-topic-notes">
                          {topic.notes.slice(0, 3).map((n) => <span key={n.id}>{n.title || n.id}</span>)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="mg-topic-map"
                        onClick={() => onShowTopic(topic)}
                        aria-label={`Show ${topic.title} on the graph`}
                        title="Show on graph"
                      >
                        <Compass aria-hidden="true" />
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {relied.length > 0 && (
              <section className="mg-home-section" aria-labelledby="mg-relied-title">
                <div className="mg-home-section-head"><h3 id="mg-relied-title">Most relied on</h3></div>
                <div className="mg-home-list">
                  {relied.map((node) => (
                    <NoteRow key={node.id} node={node} color={colorForNode(node)} meta={`${readsOf(node)} reads`} onOpen={onOpenNode} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}
