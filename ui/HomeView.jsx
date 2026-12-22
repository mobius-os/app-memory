import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Compass, Search, Warning, X } from '@openai/apps-sdk-ui/components/Icon'
import { effectiveReadCount, relDate } from '../domain.js'
import {
  mostReadMemories,
  recentMemories,
  runProblem,
  SEARCH_LIMIT,
  searchMemories,
} from './overview.js'
import { parseLines, useShared } from './useShared.js'

// Memory's front door. It answers three questions in order: can I find what
// it knows (search), is anything wrong (an exception line only when a run did
// not finish), and what does it know (recent notes, topics, most recalled).
// The search drawer reuses the same search block over a short recent list.

export function NoteRow({ node, color, meta, onOpen }) {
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

function MemorySearch({ graph, usageCounts, colorForNode, onOpenNode, inputRef, children }) {
  const [query, setQuery] = useState('')
  const readsOf = (node) => effectiveReadCount(node, usageCounts)
  const searching = query.trim().length > 0
  const results = useMemo(
    () => searchMemories(graph.nodes, query, { readsOf }),
    [graph, query, usageCounts],
  )
  return (
    <>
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
                if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery('') }
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && results[0]) onOpenNode(results[0])
              }}
            />
            {searching ? (
              <button type="button" className="mg-search-clear" onClick={() => { setQuery(''); inputRef.current?.focus() }} aria-label="Clear search">
                <X aria-hidden="true" />
              </button>
            ) : <kbd className="mg-search-kbd" aria-hidden="true">/</kbd>}
          </label>
        {searching ? (
          <section className="mg-home-section" aria-live="polite" aria-label="Search results">
            <div className="mg-home-section-head">
              <h3>{results.length ? `${results.length}${results.length === SEARCH_LIMIT ? '+' : ''} ${results.length === 1 ? 'match' : 'matches'}` : 'No matches'}</h3>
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
          children
        )}
    </>
  )
}

// Keep the results mounted beneath a note. Only the top layer owns focus;
// Back restores the same query and list instead of rebuilding a search.
export function SearchDrawer({ covered, onDismiss, ...props }) {
  const dialogRef = useRef(null)
  const inputRef = useRef(null)
  useLayoutEffect(() => {
    if (covered) return
    const dialog = dialogRef.current
    dialog.showModal()
    inputRef.current?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [covered])
  return (
    <dialog ref={dialogRef} className="mg-find" aria-label="Search memories"
      onCancel={(event) => { event.preventDefault(); onDismiss() }}
      onClick={(event) => { if (event.target === event.currentTarget) onDismiss() }}>
      <div className="mg-find-inner mg-scroll">
        <div className="mg-find-head">
          <h2>Search</h2>
          <button type="button" className="mg-close" aria-label="Close search" onClick={onDismiss}><X aria-hidden="true" /></button>
        </div>
        <MemorySearch {...props} inputRef={inputRef}>
          <section className="mg-home-section">
            <div className="mg-home-section-head"><h3>Recently learned</h3></div>
            {recentMemories(props.graph.nodes, 6).map((node) => (
              <NoteRow key={node.id} node={node} color={props.colorForNode(node)} onOpen={props.onOpenNode} />
            ))}
          </section>
        </MemorySearch>
      </div>
    </dialog>
  )
}

export function HomeView({
  topics,
  inputRef,
  onViewAll,
  store,
  graph,
  usageCounts,
  colorForNode,
  topicColor,
  onOpenNode,
  onShowTopic,
  onOpenActivity,
}) {
  const [expanded, setExpanded] = useState(false)
  const readsOf = (node) => effectiveReadCount(node, usageCounts)
  const run = useShared(store, 'app-state/run-status.json', JSON.parse)
  const waiting = useShared(store, 'app-state/captures.jsonl', parseLines)?.length || 0

  const recent = useMemo(() => recentMemories(graph.nodes, 3), [graph])
  const relied = useMemo(() => mostReadMemories(graph.nodes, 5, readsOf), [graph, usageCounts]) // eslint-disable-line react-hooks/exhaustive-deps
  const problem = runProblem(run)
  const noteCount = graph.nodes.filter((n) => n.type !== 'moc').length

  return (
    <div className="mg-home mg-scroll">
      <div className="mg-home-col">
        <section className="mg-home-hero" aria-labelledby="mg-home-title">
          <h2 id="mg-home-title">What Memory knows</h2>
          <p>
            {noteCount.toLocaleString()} memories across {topics.length} topics
            {run?.finished_at ? `, last reviewed ${relDate(run.finished_at)}` : ''}.
          </p>
        </section>
        <MemorySearch graph={graph} usageCounts={usageCounts} colorForNode={colorForNode}
          onOpenNode={onOpenNode} inputRef={inputRef}>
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
                <div className="mg-home-section-head"><h3 id="mg-recent-title">Recently learned</h3>
                  <button type="button" onClick={onViewAll}>View all <ArrowRight aria-hidden="true" /></button>
                </div>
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
                  <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                    {expanded ? 'Show less' : 'View all (' + topics.length + ')'}
                  </button>
                </div>
                {!expanded ? (
                  <div className="mg-topic-strip">
                    {topics.slice(0, 6).map((topic) => (
                      <button key={topic.id} type="button" onClick={() => onOpenNode(topic.hub)}>
                        <span className="mg-home-dot" style={{ background: topicColor(topic.id) }} aria-hidden="true" />
                        <span>{topic.title}</span>
                      </button>
                    ))}
                  </div>
                ) : (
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
                )}
              </section>
            )}

            {relied.length > 0 && (
              <section className="mg-home-section" aria-labelledby="mg-relied-title">
                <div className="mg-home-section-head"><h3 id="mg-relied-title">Most recalled</h3></div>
                <div className="mg-home-list">
                  {relied.map((node) => (
                    <NoteRow key={node.id} node={node} color={colorForNode(node)} meta={`${readsOf(node)} reads`} onOpen={onOpenNode} />
                  ))}
                </div>
              </section>
            )}
        </MemorySearch>
      </div>
    </div>
  )
}
