import type { ReactNode } from 'react'
import type { Item, ItemType, Status } from '../shared/items'

const svg = (children: ReactNode, label?: string, className = '') => (
  <svg className={`icon ${className}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    {children}
  </svg>
)

export function StatusIcon({ status }: { status: Status }) {
  const circle = <circle cx="8" cy="8" r="6" />
  switch (status) {
    case 'todo': return svg(circle, undefined, 's-todo')
    case 'doing': return svg(<>{circle}<path d="M8 5a3 3 0 0 1 0 6z" fill="currentColor" /></>, undefined, 's-doing')
    case 'done': return svg(<><circle cx="8" cy="8" r="6" fill="currentColor" /><path d="m5.5 8.2 1.8 1.8 3.4-3.8" stroke="var(--bg)" /></>, undefined, 's-done')
    case 'skipped': return svg(<><circle cx="8" cy="8" r="6" strokeDasharray="2.2 2.5" /><path d="m6 5.8 2.2 2.2L6 10.200M9.800 5.800v4.400" /></>, undefined, 's-off')
    case 'cancelled': return svg(<>{circle}<path d="m6 6 4 4m0-4-4 4" /></>, undefined, 's-off')
  }
}

const paths = {
  note: <><path d="M3.500 2.500h6l3 3v8h-9z" /><path d="M6 8h4M6 10.500h4" /></>,
  task: <><rect x="2.500" y="2.500" width="11" height="11" rx="2.500" /><path d="m5.500 8.200 1.800 1.800 3.400-3.800" /></>,
  project: <><rect x="2.500" y="2.500" width="4.500" height="4.500" rx="1" /><rect x="9" y="9" width="4.500" height="4.500" rx="1" /><path d="M4.750 7v2.500A1.750 1.750 0 0 0 6.500 11.250H9" /></>,
  inbox: <><path d="M2.500 9 4.500 3h7l2 6v4h-11z" /><path d="M2.500 9H6l.8 1.500h2.400L10 9h3.500" /></>,
  next: <path d="M3 3.500 8 8l-5 4.500zM12.500 3.500v9" />,
  link: <path d="M6.500 9.500 9.500 6.500M7 4.500l1.300-1.300a3 3 0 0 1 4.300 4.300L11.300 8.800M9 11.500l-1.300 1.300a3 3 0 0 1-4.300-4.300l1.300-1.300" />,
  close: <path d="m4.500 4.500 7 7m0-7-7 7" />,
  warn: <path d="M8 2.500 14 13H2zM8 6.500v3M8 11.200v.1" />,
  all: <path d="M2.500 4h11M2.500 8h11M2.500 12h11" />,
  search: <><circle cx="7" cy="7" r="4.500" /><path d="m10.500 10.500 3 3" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  calendar: <><rect x="2.500" y="3.500" width="11" height="10" rx="2" /><path d="M2.500 6.500h11M5.500 2v2.500M10.500 2v2.500" /></>,
  milestone: <path d="M8 2 14 8l-6 6-6-6z" />,
  clip: <path d="m13 7.500-5 5a3 3 0 0 1-4.300-4.300l5.300-5.200a2 2 0 0 1 2.900 2.900L6.700 11a1 1 0 0 1-1.400-1.400l4.400-4.400" />,
  copy: <><rect x="5.500" y="5.500" width="8" height="8" rx="1.500" /><path d="M10.500 5.500v-3h-8v8h3" /></>,
  archive: <><rect x="2.500" y="3" width="11" height="3" rx=".5" /><path d="M3.500 6v7h9V6M6.500 8.500h3" /></>,
  trash: <path d="M2.500 4.500h11M6 4.500v-2h4v2M4 4.500l.6 9h6.800l.6-9" />,
  download: <path d="M8 2.500v7.500m-3-3 3 3 3-3M3 13.500h10" />,
  sidebar: <><rect x="2.500" y="3" width="11" height="10" rx="2" /><path d="M6.500 3v10" /></>,
  details: <><rect x="2.500" y="3" width="11" height="10" rx="2" /><path d="M9.500 3v10" /></>,
  back: <path d="M9.500 3.500 5 8l4.500 4.500" />,
  chevron: <path d="m6 4 4 4-4 4" />,
  page: <path d="M6 3.500H3.500v9h9V10M9 3h4v4M13 3 7.500 8.500" />,
}
export type IconName = keyof typeof paths
export const Icon = ({ name }: { name: IconName }) => svg(paths[name])
export const TypeIcon = ({ type }: { type: ItemType }) => <Icon name={type} />
export const ItemIcon = ({ item }: { item: Item }) => (item.type === 'task' ? <StatusIcon status={item.status!} /> : <TypeIcon type={item.type} />)
