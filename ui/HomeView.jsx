import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Compass } from '@openai/apps-sdk-ui/components/Icon'
import { Button, Card, ContentContainer, Grid, IconButton, List, ListRow, PageHeader, SearchField, Section } from '@mobius/ui'
import { effectiveReadCount, relDate } from '../domain.js'
import {
  mostReadMemories,
  recentMemories,
  runProblem,
  SEARCH_LIMIT,
  searchMemories,
} from './overview.js'
import { BackLink, ScreenHead } from './ScreenHead.jsx'
import { parseLines, useShared } from './useShared.js'

// Memory's front door. It answers three questions in order: can I find what
// it knows (search), is anything wrong (an exception line only when a run did
// not finish), and what does it know (recent notes, topics, most recalled).
// The search drawer reuses the same search block over a short recent list.

export function NoteList({ children, label }) {
  return <List className="mg-rows" label={label}>{children}</List>
}

export function NoteRow({ node, color, meta, onOpen }) {
  return (
    <ListRow
      onClick={() => onOpen(node)}
      lead={<span className="mg-dot" style={{ background: color }} aria-hidden="true" />}
      title={node.title || node.id}
      subtitle={node.description}
      trail={meta}
    />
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
      <div className="mg-search">
        <SearchField
          ref={inputRef}
          label="Search memories"
          placeholder="Search memories"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery('') }
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && results[0]) onOpenNode(results[0])
          }}
        />
        {!query && <kbd className="mg-search-kbd" aria-hidden="true">/</kbd>}
      </div>
        {searching ? (
          <Section aria-live="polite" aria-label="Search results"
            title={results.length ? `${results.length}${results.length === SEARCH_LIMIT ? '+' : ''} ${results.length === 1 ? 'match' : 'matches'}` : 'No matches'}>
            {results.length ? (
              <NoteList>
                {results.map((node) => (
                  <NoteRow
                    key={node.id}
                    node={node}
                    color={colorForNode(node)}
                    meta={node.type === 'moc' ? 'Topic' : `${readsOf(node)} reads`}
                    onOpen={onOpenNode}
                  />
                ))}
              </NoteList>
            ) : (
              <p className="mg-quiet">Nothing matches “{query.trim()}”. Try fewer or different words.</p>
            )}
          </Section>
        ) : (
          children
        )}
    </>
  )
}

// Keep the results mounted beneath a note. Only the top layer owns focus;
// Back restores the same query and list instead of rebuilding a search.
export function SearchDrawer({ phone, covered, onDismiss, ...props }) {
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
        {phone
          ? <header className="mg-head"><BackLink label="Memory" onClick={onDismiss} /></header>
          : <ScreenHead title="Search" closeLabel="Close search" onClose={onDismiss} />}
        <MemorySearch {...props} inputRef={inputRef}>
          <Section aria-label="Recently learned" title="Recently learned">
            <NoteList>
              {recentMemories(props.graph.nodes, 6).map((node) => (
                <NoteRow key={node.id} node={node} color={props.colorForNode(node)} onOpen={props.onOpenNode} />
              ))}
            </NoteList>
          </Section>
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
      <ContentContainer width="read">
        <PageHeader
          title="What Memory knows"
          description={<>
            {noteCount.toLocaleString()} memories across {topics.length} topics
            {run?.finished_at ? `, last reviewed ${relDate(run.finished_at)}` : ''}.
          </>}
        />
        <MemorySearch graph={graph} usageCounts={usageCounts} colorForNode={colorForNode}
          onOpenNode={onOpenNode} inputRef={inputRef}>
            {problem && (
              <button type="button" className="m-alert mg-alert-link" data-tone="warning" onClick={onOpenActivity}>
                <span className="m-alert__mark" aria-hidden="true" />
                <span className="m-alert__text">
                  <span className="m-alert__title">Last night’s review didn’t finish</span>
                  <span className="m-alert__body">
                    {problem}
                    {waiting ? ` ${waiting} new ${waiting === 1 ? 'memory is' : 'memories are'} waiting.` : ''}
                  </span>
                </span>
                <ArrowRight aria-hidden="true" />
              </button>
            )}

            {recent.length > 0 && (
              <Section aria-label="Recently learned" title="Recently learned"
                actions={<Button variant="ghost" size="sm" iconEnd={<ArrowRight aria-hidden="true" />} onClick={onViewAll}>View all</Button>}>
                <NoteList>
                  {recent.map((node) => (
                    <NoteRow key={node.id} node={node} color={colorForNode(node)} meta={relDate(node.updated)} onOpen={onOpenNode} />
                  ))}
                </NoteList>
              </Section>
            )}

            {topics.length > 0 && (
              <Section aria-label="Topics" title="Topics" actions={(
                <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  {expanded ? 'Show less' : 'View all (' + topics.length + ')'}
                </Button>
              )}>
                {!expanded ? (
                  <div className="mg-topic-strip">
                    {topics.slice(0, 6).map((topic) => (
                      <Button key={topic.id} variant="outline" size="sm" onClick={() => onOpenNode(topic.hub)}
                        icon={<span className="mg-dot" style={{ background: topicColor(topic.id) }} aria-hidden="true" />}>
                        <span className="mg-clip">{topic.title}</span>
                      </Button>
                    ))}
                  </div>
                ) : (
                  <Grid min={300}>
                    {topics.map((topic) => (
                      <Card as="article" key={topic.id} className="mg-topic-card">
                        <button type="button" className="mg-topic-open" onClick={() => onOpenNode(topic.hub)}>
                          <span className="mg-topic-head">
                            <span className="mg-dot" style={{ background: topicColor(topic.id) }} aria-hidden="true" />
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
                        <IconButton
                          className="mg-topic-map"
                          label={`Show ${topic.title} on the graph`}
                          title="Show on graph"
                          icon={<Compass aria-hidden="true" />}
                          onClick={() => onShowTopic(topic)}
                        />
                      </Card>
                    ))}
                  </Grid>
                )}
              </Section>
            )}

            {relied.length > 0 && (
              <Section aria-label="Most recalled" title="Most recalled">
                <NoteList>
                  {relied.map((node) => (
                    <NoteRow key={node.id} node={node} color={colorForNode(node)} meta={`${readsOf(node)} reads`} onOpen={onOpenNode} />
                  ))}
                </NoteList>
              </Section>
            )}
        </MemorySearch>
      </ContentContainer>
    </div>
  )
}
