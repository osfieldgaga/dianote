import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { formatDate } from '../../shared/dates'
import type { Item } from '../../shared/items'
import { deleteItem, toggleArchive, toggleMilestone } from '../actions'
import { Editor, type EditorHandle } from '../editor/Editor'
import { Icon, StatusIcon, TypeIcon } from '../icons'
import { isClosed, isMilestone, STATUS_LABEL, titleOf, TYPE_LABEL, urgency, waitingFor } from '../items'
import { change, getItem, removeConflict, saveText, toast, useGraph, useStore } from '../store'
import { openPalette, useUi } from '../ui'
import { Connections } from './Connections'
import { Link, PanelButton } from './Sidebar'

export function ItemPage({ item }: { item: Item }) {
  const project = useStore((state) => (item.project_id ? state.items.get(item.project_id) : undefined))
  const clash = useGraph().dateConflict(item)
  const waiting = waitingFor(item)
  const { details } = useUi()
  const conflicts = useStore((state) => state.conflicts)
  const editor = useRef<EditorHandle>(null)
  const title = useRef<HTMLTextAreaElement>(null)
  const files = useRef<HTMLInputElement>(null)

  useEffect(() => { if (!getItem(item.id)?.title) title.current?.focus() }, [item.id])
  // Grow the title with its text.
  useLayoutEffect(() => {
    const box = title.current
    const fit = () => { if (box) { box.style.height = '0'; box.style.height = `${box.scrollHeight}px` } }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [item.title])

  const copy = async () => {
    editor.current?.commit()
    const current = getItem(item.id)!
    const selected = editor.current?.selectedMarkdown()
    const text = selected ?? [current.title && `# ${current.title}`, current.body].filter(Boolean).join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      toast(selected ? 'Copied the selection as Markdown' : 'Copied the whole note as Markdown')
    } catch {
      toast('The browser did not allow copying.')
    }
  }
  const home = item.type === 'project' ? { to: `/project/${item.id}`, label: 'Back to its list' } : project ? { to: `/project/${project.id}`, label: titleOf(project) } : { to: '/inbox', label: 'Inbox' }
  const urgent = urgency(item)

  return (
    <>
      <header className="top">
        <Link to={home.to} className="crumb"><Icon name="back" /> <span className="ellipsis">{home.label}</span></Link>
        <span className="grow" />
        <button className="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void copy()} title="Copy as Markdown"><Icon name="copy" /> <span className="label">Copy as Markdown</span></button>
        <button className="button" onMouseDown={(event) => event.preventDefault()} onClick={() => files.current?.click()} title="Attach"><Icon name="clip" /> <span className="label">Attach</span></button>
        <input ref={files} type="file" multiple hidden onChange={(event) => { editor.current?.attach([...(event.target.files ?? [])]); event.target.value = '' }} />
        <PanelButton panel="details" />
      </header>
      {/* Escape leaves the text, so single-key shortcuts work. */}
      <div className={`scroll item-page ${details ? '' : 'no-details'}`} onKeyDown={(event) => event.key === 'Escape' && (event.target as HTMLElement).blur()}>
        <article>
          {conflicts.filter((conflict) => conflict.item_id === item.id).map((conflict) => (
            <OtherVersion
              key={conflict.id} body={conflict.body} date={conflict.created_at}
              onUse={() => {
                editor.current?.commit()
                if (change([{ id: item.id, set: { body: conflict.body } }], 'Switched to the other version', true)) void removeConflict(conflict.id)
              }}
              onRemove={() => void removeConflict(conflict.id)}
            />
          ))}
          <textarea
            ref={title} className="page-title" rows={1} value={item.title} placeholder="Untitled" aria-label="Title" maxLength={1000}
            onChange={(event) => saveText(item.id, { title: event.target.value.replace(/\n/g, ' ') })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              const atEnd = event.currentTarget.selectionStart === event.currentTarget.value.length
              if (event.key === 'Enter' || (event.key === 'ArrowDown' && atEnd)) { event.preventDefault(); editor.current?.focus() }
            }}
          />
          <Editor key={item.id} item={item} ref={editor} onLeaveTop={() => title.current?.focus()} />
          <Connections item={item} />
        </article>
        {details && <aside aria-label="Properties">
          <Property label="Type" onClick={item.type === 'project' ? undefined : () => openPalette('type', item.id)}><TypeIcon type={item.type} /> {TYPE_LABEL[item.type]}</Property>
          {item.status && <Property label="Status" onClick={() => openPalette('status', item.id)}><StatusIcon status={item.status} /> {STATUS_LABEL[item.status]}</Property>}
          {item.type !== 'project' && <Property label="Project" onClick={() => openPalette('project', item.id)}><Icon name={project ? 'project' : 'inbox'} /> <span className="ellipsis">{project ? titleOf(project) : 'Inbox'}</span></Property>}
          {item.type === 'task' && <Property label="Milestone" onClick={() => toggleMilestone(item)}><span className={isMilestone(item) ? 'is-milestone' : 'muted'}><Icon name="milestone" /></span> {isMilestone(item) ? 'Yes' : <span className="muted">No</span>}</Property>}
          {(item.type !== 'note' || item.start_date) && <Property label="Start" onClick={() => openPalette('start', item.id)}><Icon name="calendar" /> {item.start_date ? formatDate(item.start_date) : <span className="muted">Add</span>}</Property>}
          {(item.type !== 'note' || item.due_date) && (
            <Property label="Due" onClick={() => openPalette('due', item.id)}>
              <Icon name="calendar" /> {item.due_date ? <span className={urgent === 'Overdue' ? 'overdue' : urgent ? 'due-today' : ''}>{formatDate(item.due_date)}{urgent === 'Overdue' && ' · Overdue'}</span> : <span className="muted">Add</span>}
            </Property>
          )}
          {clash && <p className="due-today small">Date conflict: {clash.due_date! > item.due_date! ? `this is due before “${clash.title || 'Untitled'}”, which has to be done first.` : `“${clash.title || 'Untitled'}” is due earlier, but waits on this.`}</p>}
          {waiting && <p className="muted small">{waiting}</p>}
          <hr />
          {(item.archived || (item.type === 'project' && isClosed(item))) && <button className="nav" onClick={() => toggleArchive(item)}><Icon name="archive" /> {item.archived ? 'Restore from archive' : 'Archive'}</button>}
          <button className="nav" onClick={() => void deleteItem(item)}><Icon name="trash" /> Delete</button>
          <p className="muted small">Created {new Date(item.created_at).toLocaleDateString()}<br />Changed {new Date(item.updated_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>
        </aside>}
      </div>
    </>
  )
}

function Property({ label, onClick, children }: { label: string; onClick?: () => void; children: React.ReactNode }) {
  return <div className="property"><span className="muted">{label}</span><button onClick={onClick} disabled={!onClick} aria-label={`${label}: change`}>{children}</button></div>
}

function OtherVersion({ body, date, onUse, onRemove }: { body: string; date: string; onUse: () => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="conflict" role="alert">
      <p>This note was also changed on another device. Both versions were kept on {new Date(date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.</p>
      <div className="buttons">
        <button className="button" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} the other version</button>
        <button className="button" onClick={onUse}>Use the other version</button>
        <button className="button" onClick={onRemove}>Keep this one</button>
      </div>
      {open && <pre>{body}</pre>}
    </div>
  )
}
