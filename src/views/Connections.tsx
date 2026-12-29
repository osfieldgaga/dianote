import type { Item, Link as ItemLink } from '../../shared/items'
import { removeLinks } from '../actions'
import { Icon, ItemIcon } from '../icons'
import { pathOf, titleOf, waitingFor } from '../items'
import { useGraph, useStore } from '../store'
import { openPalette } from '../ui'
import { Dates } from './Lists'
import { Link } from './Sidebar'

/** What comes before, what comes after and what is related, below the text. */
export function Connections({ item }: { item: Item }) {
  const graph = useGraph()
  const items = useStore((state) => state.items)
  const related = graph.relatedLinks(item.id).map((link) => ({ link, id: link.from_id === item.id ? link.to_id : link.from_id }))
  const rows = (list: { id: string; link: ItemLink; note?: string }[]) => list.map(({ id, link, note }) => {
    const other = items.get(id)
    if (!other) return null
    const waiting = waitingFor(other)
    return (
      <li key={link.id + id} className={waiting ? 'blocked' : ''}>
        <ItemIcon item={other} />
        <Link to={pathOf(other)} className={`grow ellipsis ${other.status === 'cancelled' ? 'struck' : ''}`}>{titleOf(other)}</Link>
        {other.project_id && other.project_id !== item.project_id && <span className="tag">{titleOf(items.get(other.project_id))}</span>}
        {note && <span className="muted small">{note}</span>}
        <Dates item={other} />
        <button className="icon-button" onClick={() => removeLinks([link.id])} aria-label={`Remove link to ${titleOf(other)}`} title="Remove link"><Icon name="close" /></button>
      </li>
    )
  })
  const section = (title: string, mode: 'before' | 'after' | 'related', list: Parameters<typeof rows>[0]) => (
    <section aria-label={title}>
      <h2>{title} <button className="icon-button" onClick={() => openPalette(mode, item.id)} aria-label={`Add: ${title}`} title="Add"><Icon name="plus" /></button></h2>
      {list.length > 0 && <ul>{rows(list)}</ul>}
    </section>
  )
  const steps = (direction: 'before' | 'after') =>
    graph.neighbours(item.id, direction).map((n) => ({ id: n.item.id, link: n.link, note: n.viaJunction ? 'through a junction' : undefined }))
  return (
    <div className="connections">
      {item.type !== 'note' && section('Comes before', 'before', steps('before'))}
      {item.type !== 'note' && section('Comes after', 'after', steps('after'))}
      {section('Related', 'related', related)}
    </div>
  )
}
