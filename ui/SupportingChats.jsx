import { Badge, Button, List, ListRow, Section } from '@mobius/ui'

function activityDate(value) {
  const parsed = Date.parse(value || '')
  if (!Number.isFinite(parsed)) return 'Last activity unavailable'
  return `Last activity ${new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
  }).format(new Date(parsed))}`
}

export function SupportingChats({ refs = [], onOpenChat }) {
  const items = Array.isArray(refs) ? refs : []
  if (!items.length) return null

  return (
    <Section
      aria-label="Supporting chats"
      className="mg-supporting"
      title={<>Supporting chats<Badge>{items.length}</Badge></>}
      description="Chats used as evidence for this memory."
    >
      <List className="mg-rows">
        {items.map((ref = {}, index) => {
          const deleted = ref.kind === 'deleted' || ref.kind === 'legacy_deleted'
          const title = deleted ? 'Deleted chat' : (ref.title || 'Supporting chat')
          const canOpen = !deleted && typeof ref.chat_id === 'string' && ref.chat_id
          return (
            <ListRow
              key={ref.source_id || ref.chat_id || index}
              title={title}
              subtitle={activityDate(ref.last_activity)}
              action={canOpen ? (
                <Button variant="outline" size="sm" onClick={() => onOpenChat?.(ref.chat_id)}>Open chat</Button>
              ) : null}
            />
          )
        })}
      </List>
    </Section>
  )
}
