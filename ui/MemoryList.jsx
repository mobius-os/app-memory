import { useMemo, useState } from 'react'
import { Search, X } from '@openai/apps-sdk-ui/components/Icon'
import { effectiveReadCount, relDate } from '../domain.js'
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
      <button type="button" key={node.id} className="mg-lrow" onClick={() => onOpenNode(node)}>
        <span className="mg-home-dot" style={{ background: colorForNode(node) }} aria-hidden="true" />
        <span className="mg-lrow-main">
          <span className="mg-lrow-title">
            {node.title || node.id}
            {node.type === 'moc' ? <span className="mg-lrow-badge">Topic</span> : null}
          </span>
          {node.description ? <span className="mg-lrow-sub">{node.description}</span> : null}
        </span>
        {topic && !groups ? <span className="mg-lrow-topic">{topic}</span> : null}
        <span className="mg-lrow-num" title="Times chats read this">{node.access_count}</span>
        <span className="mg-lrow-date">{relDate(node.updated) || '—'}</span>
      </button>
    );
  };

  return (
    <div className="mg-list mg-scroll">
      <div className="mg-list-col">
        <div className="mg-list-bar">
          <label className="mg-search mg-search--compact">
            <Search className="mg-search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              enterKeyHint="search"
              type="search"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={`Filter ${nodes.length} memories`}
              aria-label="Filter memories"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setFilter('');
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && filter.trim() && rows[0]) onOpenNode(rows[0]);
              }}
            />
            {filter ? (
              <button type="button" className="mg-search-clear" onClick={() => setFilter('')} aria-label="Clear filter">
                <X aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <div className="mg-seg" role="radiogroup" aria-label="Sort memories">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={active.key === s.key}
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
          {!groups ? <span className="mg-lrow-topic">Topic</span> : null}
          <span className="mg-lrow-num">Reads</span>
          <span className="mg-lrow-date">Updated</span>
        </div>
        {groups ? groups.map((group) => (
          <section key={group.id || 'unfiled'} className="mg-list-group">
            <h3 className="mg-list-group-head">
              {group.hub ? (
                <button type="button" onClick={() => onOpenNode(group.hub)}>
                  <span className="mg-topic-swatch" style={{ background: topicColor(group.id) }} aria-hidden="true" />
                  {group.title}
                </button>
              ) : <span>{group.title}</span>}
              <span className="mg-list-group-n">{group.rows.length}</span>
            </h3>
            {group.rows.map(renderRow)}
          </section>
        )) : rows.map(renderRow)}
        {!rows.length ? <p className="mg-home-empty">Nothing matches “{filter.trim()}”.</p> : null}
      </div>
    </div>
  );
}
