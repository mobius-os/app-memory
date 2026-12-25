import React, { useMemo } from 'react'
import { Moon, MemoryWriteSm, Pulse, Trash } from '@openai/apps-sdk-ui/components/Icon'
import { Alert, Badge, Button, Card, ContentContainer, ListRow, PageHeader, ProgressBar, Section } from '@mobius/ui'
import { NoteList, NoteRow } from './HomeView.jsx'
import { noModelAvailable, runProblem } from './overview.js'
import { parseLines, useShared } from './useShared.js'

// What Memory is doing and whether it works: the last nightly run, the notes it
// changed, the facts chats saved for tonight, and how well live recall matched
// the nightly replay. Read-only; every figure comes from Memory's app-state.

function when(value, options = { dateStyle: 'medium', timeStyle: 'short' }) {
  const parsed = Date.parse(value || '')
  if (!Number.isFinite(parsed)) return ''
  return new Intl.DateTimeFormat(undefined, options).format(new Date(parsed))
}

function minutesBetween(start, end) {
  const a = Date.parse(start || '')
  const b = Date.parse(end || '')
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null
  return Math.max(1, Math.round((b - a) / 60000))
}

function percent(values) {
  const known = values.filter((value) => typeof value === 'number')
  if (!known.length) return null
  return Math.round(100 * known.reduce((sum, value) => sum + value, 0) / known.length)
}

const humanize = (path) => String(path || '').replace(/^.*\//, '').replace(/\.md$/, '').replace(/-/g, ' ')

function headline(run, learned, retired) {
  if (!run) return 'No nightly run yet'
  if (run.status === 'running') return 'Memory is updating now'
  if (run.status === 'failed') return 'Last night’s update failed'
  if (run.status === 'degraded' || run.status === 'abandoned') {
    return 'Last night’s update didn’t finish'
  }
  if (!learned && !retired) return 'Nothing new last night'
  const parts = []
  if (learned) parts.push(`updated ${learned} ${learned === 1 ? 'note' : 'notes'}`)
  if (retired) parts.push(`retired ${retired}`)
  return `Memory ${parts.join(' and ')}`
}

function Stat({ value, label }) {
  return (
    <Card className="mg-act-stat">
      <strong>{value}</strong>
      <span>{label}</span>
    </Card>
  )
}

function Meter({ value, label, detail }) {
  return (
    <div className="mg-act-meter">
      <div className="mg-act-meter-head">
        <span>{label}</span>
        <strong>{value}%</strong>
      </div>
      <ProgressBar value={value} label={label} />
      <p>{detail}</p>
    </div>
  )
}

export function ActivityView({ store, graph, colorForNode, onOpenNode, onOpenSettings }) {
  const captures = useShared(store, 'app-state/captures.jsonl', parseLines) || []
  const run = useShared(store, 'app-state/run-status.json', JSON.parse)
  const stats = useShared(store, 'app-state/recall-stats.json', JSON.parse)

  const byPath = useMemo(() => {
    const map = new Map()
    for (const node of graph?.nodes || []) map.set(node.path, node)
    return map
  }, [graph])

  const published = run?.status === 'published'
  const problem = runProblem(run)
  const learned = published
    ? (run.changed_paths || []).filter((path) => path.startsWith('notes/'))
      .map((path) => byPath.get(path)).filter(Boolean)
    : []
  const retired = published
    ? (run.deleted_paths || []).filter((path) => path.startsWith('notes/'))
    : []
  const duration = minutesBetween(run?.started_at, run?.finished_at)
  const replayed = (stats?.recent || []).filter((item) => 'deep_recall' in item)
  const found = percent(replayed.map((item) => item.deep_recall))
  const noise = percent(replayed.map((item) => item.deep_noise))

  return (
    <div className="mg-act mg-scroll">
      <ContentContainer width="read">
        <section className="mg-act-hero" aria-label="Latest update">
          <p className="mg-act-kicker"><Moon aria-hidden="true" /> Latest update</p>
          <PageHeader
            title={headline(run, learned.length, retired.length)}
            description={run ? <>
              {when(run.finished_at || run.started_at)}
              {duration != null && run.status !== 'running' && ` · took ${duration} min`}
            </> : undefined}
          />
          {problem && (
            <Alert tone="warning" actions={onOpenSettings && noModelAvailable(run)
              ? <Button size="sm" onClick={onOpenSettings}>Choose background models</Button>
              : undefined}>
              {problem}
            </Alert>
          )}
          {published && (
            <div className="mg-act-stats">
              <Stat value={run.capture_count ?? 0} label="saved facts read" />
              <Stat value={run.read_audit_count ?? 0} label="lookups checked" />
              <Stat value={retired.length} label="notes retired" />
            </div>
          )}
        </section>

        {(learned.length > 0 || retired.length > 0) && (
          <Section aria-label="What changed" title="What changed">
            <NoteList>
              {learned.map((node) => (
                <NoteRow key={node.path} node={{ ...node, title: node.title || humanize(node.path) }}
                  color={colorForNode(node)} onOpen={() => onOpenNode(node)} />
              ))}
              {retired.map((path) => (
                <ListRow key={path} className="mg-act-retired" lead={<Trash aria-hidden="true" />} title={`Retired · ${humanize(path)}`} />
              ))}
            </NoteList>
          </Section>
        )}

        <Section aria-label="Waiting for tonight" title={<>Waiting for tonight{captures.length > 0 && <Badge>{captures.length}</Badge>}</>}>
          {captures.length ? (
            <NoteList>
              {captures.slice().reverse().map((item) => (
                <ListRow key={item.id} wrap className="mg-act-capture" lead={<MemoryWriteSm aria-hidden="true" />}
                  title={item.text} subtitle={when(item.at)} />
              ))}
            </NoteList>
          ) : (
            <p className="mg-quiet">
              Nothing waiting. Chats save what they learn here, and tonight’s run
              files it into Memory.
            </p>
          )}
        </Section>

        <Section aria-label="How well chats recall" title={<><Pulse aria-hidden="true" /> How well chats recall</>}>
          {found == null ? (
            <p className="mg-quiet">
              Measured once the nightly run replays recent chat lookups.
            </p>
          ) : (
            <>
              <Meter
                value={found}
                label="Found"
                detail={`Share of the notes a deeper nightly search picked that chats actually read, across the last ${replayed.length} lookups.`}
              />
              {noise != null && (
                <Meter
                  value={noise}
                  label="Off-target"
                  detail="Share of what chats read that the deeper search left out."
                />
              )}
            </>
          )}
        </Section>
      </ContentContainer>
    </div>
  )
}
