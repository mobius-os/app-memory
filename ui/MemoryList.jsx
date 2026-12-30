import { useMemo, useState } from 'react'
import { Badge, ContentContainer, ListRow, SearchField } from '@mobius/ui'
import { effectiveReadCount, relDate } from '../domain.js'
import { NoteList } from './HomeView.jsx'
import { searchMemories } from './overview.js'

export function sortMemoryNodes(nodes = [], sortKey, sortDir) {
  const direction = sortDir === 'asc' ? 1 : -1;
  return [...nodes].sort((a, b) => {
    let left;
    let right;
    if (sortKey === 'title') {
      left = (a.title || a.id).toLowerCase();
      right = (b.title || b.id).toLowerCase();
    } else {
      left = a[sortKey] || 0;
      right = b[sortKey] || 0;
    }
    if (left < right) return -direction;
    if (left > right) return direction;
    return 0;
  });
}

const SORTS = [
  { key: 'access_count', label: 'Most read', dir: 'desc' },
  { key: 'updated', label: 'Recent', dir: 'desc' },
  { key: 'title', label: 'A–Z', dir: 'asc' },
  { key: 'topic', label: 'By topic', dir: 'desc' },
];

// Every memory, scannable: filter as you type, sort by how the reader thinks
// about them, and optionally group under their topics.
export function MemoryList({
  nodes,
  inputRef,
  usageCounts,
  sortKey,
  onSort,
  colorForNode,
  topics = [],
  topicColor = () => 'var(--muted)',
  onOpenNode,
}) {
  const [filter, setFilter] = useState('');
  const readsOf = (node) => effectiveReadCount(node, usageCounts);
  const topicTitle = useMemo(() => new Map(topics.map((t) => [t.id, t.title])), [topics]);
  const active = SORTS.find((s) => s.key === sortKey) || SORTS[0];

  const rows = useMemo(() => {
    const withReads = nodes.map((node) => ({ ...node, access_count: readsOf(node) }));
    if (filter.trim()) return searchMemories(withReads, filter, { limit: 400, readsOf: (n) => n.access_count });
    if (active.key === 'topic') return withReads;
    return sortMemoryNodes(withReads, active.key, active.dir);
  }, [nodes, usageCounts, filter, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    if (filter.trim() || active.key !== 'topic') return null;
    const byTopic = new Map(topics.map((t) => [t.id, []]));
    const unfiled = [];
    for (const node of rows) {
      if (node.type === 'moc') continue;
      const primary = Array.isArray(node.mocs) ? node.mocs.find((m) => byTopic.has(m)) : null;
      (primary ? byTopic.get(primary) : unfiled).push(node);
    }
    const out = topics
      .map((t) => ({ id: t.id, title: t.title, hub: t.hub, rows: sortMemoryNodes(byTopic.get(t.id), 'access_count', 'desc') }))
      .filter((g) => g.rows.length);
    if (unfiled.length) out.push({ id: '', title: 'Not filed under a topic', rows: unfiled });
    return out;
  }, [rows, topics, filter, active]);

  const renderRow = (node) => {
    const topic = Array.isArray(node.mocs) && node.mocs.length ? topicTitle.get(node.mocs[0]) : null;
    return (
      <ListRow
        key={node.id}
        onClick={() => onOpenNode(node)}
        lead={<span className="mg-dot" style={{ background: colorForNode(node) }} aria-hidden="true" />}
        title={<>{node.title || node.id}{node.type === 'moc' ? <Badge>Topic</Badge> : null}</>}
        subtitle={node.description}
        trail={(
          <>
            {topic && !groups ? <span className="mg-col-topic">{topic}</span> : null}
            <span className="mg-col-num" title="Times chats read this">{node.access_count}</span>
            <span className="mg-col-date">{relDate(node.updated) || '—'}</span>
          </>
        )}
      />
    );
  };

  return (
    <div className="mg-list mg-scroll">
      <ContentContainer width="wide">
        <div className="mg-list-bar">
          <SearchField
            ref={inputRef}
            label="Filter memories"
            clearLabel="Clear filter"
            placeholder={`Filter ${nodes.length} memories`}
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            spellCheck={false}
            value={filter}
            onChange={setFilter}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setFilter('');
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && filter.trim() && rows[0]) onOpenNode(rows[0]);
            }}
          />
          <div className="mg-seg" role="group" aria-label="Sort memories">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={active.key === s.key}
                className={`mg-seg-btn${active.key === s.key ? ' is-on' : ''}`}
                onClick={() => onSort(s.key)}
                disabled={Boolean(filter.trim())}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mg-list-head" aria-hidden="true">
          <span>{filter.trim() ? `${rows.length} matches, best first` : 'Memory'}</span>
          {!groups ? <span className="mg-col-topic">Topic</span> : null}
          <span className="mg-col-num">Reads</span>
          <span className="mg-col-date">Updated</span>
        </div>
        {groups ? groups.map((group) => (
          <section key={group.id || 'unfiled'} className="mg-list-group">
            <h3 className="mg-list-group-head">
              {group.hub ? (
                <button type="button" onClick={() => onOpenNode(group.hub)}>
                  <span className="mg-dot" style={{ background: topicColor(group.id) }} aria-hidden="true" />
                  {group.title}
                </button>
              ) : <span>{group.title}</span>}
              <span className="mg-list-group-n">{group.rows.length}</span>
            </h3>
            <NoteList>{group.rows.map(renderRow)}</NoteList>
          </section>
        )) : <NoteList label="Memories">{rows.map(renderRow)}</NoteList>}
        {!rows.length ? <p className="mg-quiet">Nothing matches “{filter.trim()}”.</p> : null}
      </ContentContainer>
    </div>
  );
}
