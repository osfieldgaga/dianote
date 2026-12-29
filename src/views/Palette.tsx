import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { addDays, formatDate, parseDate, today } from '../../shared/dates'
import { type Item, type ItemPatch, type ItemType, STATUSES } from '../../shared/items'
import { addLink, commandsFor, moveToProject, newLink, switchType } from '../actions'
import { ItemIcon, StatusIcon, TypeIcon, Icon } from '../icons'
import { isHidden, pathOf, projects, search, setStatus, STATUS_LABEL, titleOf, TYPE_LABEL } from '../items'
import { go, parseRoute } from '../router'
import { change, create, getGraph, getItem, useStore } from '../store'
import { Shortcuts } from './Shortcuts'
import { closePalette, type PaletteMode, useUi } from '../ui'

interface Option {
  key: string
  label: string
  icon?: ReactNode
  hint?: string
  run(): void
}

export function Palette() {
  const { palette } = useUi()
  if (!palette) return null
  return <Dialog key={`${palette.mode}${palette.itemId}`} {...palette} />
}

type PickerMode = Exclude<PaletteMode, 'create' | 'shortcuts'>

const PLACEHOLDER: Record<PickerMode, string> = {
  commands: 'Search, or run a command',
  status: 'Change status',
  due: 'Due date: try “friday” or “jan 15”',
  start: 'Start date: try “tomorrow” or “jan 15”',
  project: 'Move to project',
  type: 'Change type',
  before: 'What has to be done before this?',
  after: 'What comes after this?',
  related: 'Link a related item',
}

function Dialog({ mode, itemId }: { mode: PaletteMode; itemId?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Give the keyboard back to whatever had it.
    const before = document.activeElement as HTMLElement | null
    return () => {
      if (!document.activeElement || document.activeElement === document.body || box.current?.contains(document.activeElement)) before?.focus?.()
    }
  }, [])
  return (
    <div className="backdrop" onMouseDown={(event) => event.target === event.currentTarget && closePalette()}>
      <div
        ref={box} className="palette" role="dialog" aria-modal="true" aria-label={mode === 'create' ? 'New item' : mode === 'shortcuts' ? 'Keyboard shortcuts' : PLACEHOLDER[mode]}
        onKeyDown={(event) => {
          if (event.key === 'Escape') closePalette()
          event.stopPropagation()
        }}
      >
        {mode === 'create' ? <Create /> : mode === 'shortcuts' ? <Shortcuts /> : <Picker mode={mode} itemId={itemId} />}
      </div>
    </div>
  )
}

function Picker({ mode, itemId }: { mode: PickerMode; itemId?: string }) {
  const items = useStore((state) => state.items)
  const item = itemId ? items.get(itemId) : undefined
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inbox = item?.type === 'task' && !item.project_id && (mode === 'before' || mode === 'after')
  const options = useMemo(() => optionsFor(mode, item, items, query), [mode, item, items, query])
  const current = Math.min(index, options.length - 1)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.children[current]?.scrollIntoView({ block: 'nearest' }) }, [current])

  const run = (option?: Option) => {
    if (!option) return
    closePalette()
    option.run()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') setIndex((current + 1) % Math.max(options.length, 1))
    else if (event.key === 'ArrowUp') setIndex((current - 1 + options.length) % Math.max(options.length, 1))
    else if (event.key === 'Enter') run(options[current])
    else return
    event.preventDefault()
  }
  return (
    <>
      {item && mode !== 'commands' && <div className="palette-item">{titleOf(item)}</div>}
      <input
        autoFocus value={query} placeholder={PLACEHOLDER[mode]} aria-label={PLACEHOLDER[mode]} onKeyDown={onKeyDown}
        role="combobox" aria-expanded="true" aria-controls="palette-options" aria-activedescendant={options.length ? `option-${current}` : undefined}
        onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
      />
      <ul id="palette-options" ref={list} role="listbox">
        {options.map((option, i) => (
          <li
            key={option.key} id={`option-${i}`} role="option" aria-selected={i === current}
            onMouseMove={() => i !== current && setIndex(i)} onClick={() => run(option)}
          >
            {option.icon}
            <span className="grow ellipsis">{option.label}</span>
            {option.hint && <kbd>{option.hint}</kbd>}
          </li>
        ))}
        {!options.length && <li className="empty-option">{mode === 'due' || mode === 'start' ? 'Not a date I can read' : inbox ? 'Move this task into a project first, then link it to others.' : mode === 'before' || mode === 'after' ? 'Nothing found. Type a title to create it.' : 'Nothing found'}</li>}
      </ul>
    </>
  )
}

function optionsFor(mode: PaletteMode, item: Item | undefined, items: Map<string, Item>, query: string): Option[] {
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase())
  const set = (patch: ItemPatch, label: string) => () => item && change([{ id: item.id, set: patch }], label)

  if (mode === 'commands') {
    const commands = commandsFor(item).filter((command) => matches(command.label))
    const found = query.trim() ? search(items, query) : []
    return [
      ...found.map((hit) => ({
        key: hit.id,
        label: titleOf(hit),
        icon: <ItemIcon item={hit} />,
        hint: isHidden(hit, items) ? 'Archived' : hit.project_id ? titleOf(items.get(hit.project_id)) : undefined,
        run: () => go(pathOf(hit)),
      })),
      ...commands.map((command) => ({ key: command.label, label: command.label, hint: command.keys, run: command.run })),
    ]
  }
  if (!item) return []
  if (mode === 'status') {
    return STATUSES.filter((status) => matches(STATUS_LABEL[status])).map((status) => ({
      key: status, label: STATUS_LABEL[status], icon: <StatusIcon status={status} />,
      hint: item.status === status ? 'Current' : undefined, run: () => setStatus(item, status),
    }))
  }
  if (mode === 'project') {
    return [
      { key: '', label: 'Inbox (no project)', icon: <Icon name="inbox" />, run: () => moveToProject(item, null) },
      ...projects(items).map((project) => ({
        key: project.id, label: titleOf(project), icon: <Icon name="project" />,
        run: () => moveToProject(item, project),
      })),
    ].filter((option) => matches(option.label)).map((option) => ({ ...option, hint: (item.project_id ?? '') === option.key ? 'Current' : undefined }))
  }
  if (mode === 'type') {
    return (['note', 'task'] as const).filter((type) => matches(TYPE_LABEL[type])).map((type) => ({
      key: type, label: TYPE_LABEL[type], icon: <TypeIcon type={type} />, hint: item.type === type ? 'Current' : undefined,
      run: () => item.type !== type && switchType(item),
    }))
  }
  if (mode === 'before' || mode === 'after' || mode === 'related') return linkOptions(mode, item, items, query)
  const field = mode === 'due' ? 'due_date' : 'start_date'
  const name = mode === 'due' ? 'due date' : 'start date'
  const option = (date: string, label: string): Option => ({
    key: date, label, icon: <Icon name="calendar" />, hint: date, run: set({ [field]: date }, `Set the ${name} of “${titleOf(item)}”`),
  })
  if (query.trim()) {
    const date = parseDate(query)
    return date ? [option(date, formatDate(date))] : []
  }
  const now = today()
  const monday = parseDate('monday')!
  const list = [option(now, 'Today'), option(addDays(now, 1), 'Tomorrow')]
  if (monday !== addDays(now, 1)) list.push(option(monday, 'Next Monday'))
  list.push(option(addDays(now, 14), 'In two weeks'))
  if (item[field]) list.unshift({ key: 'none', label: `Remove ${name}`, hint: formatDate(item[field]), run: set({ [field]: null }, `Removed the ${name} of “${titleOf(item)}”`) })
  return list
}

function linkOptions(mode: 'before' | 'after' | 'related', item: Item, items: Map<string, Item>, query: string): Option[] {
  const graph = getGraph()
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const linked = new Set(
    mode === 'related' ? graph.relatedLinks(item.id).flatMap((link) => [link.from_id, link.to_id])
      : graph.neighbours(item.id, mode).map((n) => n.item.id),
  )
  // Then links join projects or tasks, so only offer what could work. Loops
  // are still offered, and refused with a message that explains them.
  const level = graph.levelOf(item.id)
  const fits = (other: Item) => mode === 'related' || (level !== null && graph.levelOf(other.id) === level)
  const options: Option[] = [...items.values()]
    .filter((other) => other.id !== item.id && !linked.has(other.id) && !isHidden(other, items) && fits(other) && words.every((word) => other.title.toLowerCase().includes(word)))
    .sort((a, b) => +(b.project_id === item.project_id) - +(a.project_id === item.project_id) || b.updated_at.localeCompare(a.updated_at))
    .slice(0, 50)
    .map((other) => ({
      key: other.id, label: titleOf(other), icon: <ItemIcon item={other} />,
      hint: other.project_id && other.project_id !== item.project_id ? titleOf(items.get(other.project_id)) : undefined,
      run: () => (mode === 'before' ? addLink(other, item, 'then') : addLink(item, other, mode === 'after' ? 'then' : 'related')),
    }))
  const title = query.trim()
  if (title && (mode === 'related' || level !== null)) {
    const type = mode === 'related' ? 'note' : item.type
    options.push({
      key: 'new', label: `Create ${type} “${title}”`, icon: <Icon name="plus" />,
      run: () => {
        const id = crypto.randomUUID()
        const link = mode === 'before' ? newLink(id, item.id, 'then') : newLink(item.id, id, mode === 'after' ? 'then' : 'related')
        const project_id = item.type === 'project' ? (type === 'project' ? null : item.id) : item.project_id
        change([{ id, set: { type, title, project_id } }, link], `Created “${title}”`)
      },
    })
  }
  return options
}

const LAST_TYPE = 'dianote.lastType'
export const lastType = (): 'note' | 'task' => (localStorage.getItem(LAST_TYPE) === 'task' ? 'task' : 'note')
export const rememberType = (type: ItemType) => type !== 'project' && localStorage.setItem(LAST_TYPE, type)

/** The project being looked at, where new items should land. */
export function currentProject(): string | null {
  const route = parseRoute(location.pathname)
  if (!('id' in route)) return null
  const item = getItem(route.id)
  return item?.type === 'project' ? item.id : (item?.project_id ?? null)
}

function Create() {
  const items = useStore((state) => state.items)
  const [title, setTitle] = useState('')
  const [type, setType] = useState<ItemType>(lastType)
  const [project, setProject] = useState(currentProject() ?? '')
  const submit = (open: boolean) => {
    if (!title.trim() && !open) return
    rememberType(type)
    const id = create({ type, title: title.trim(), project_id: type === 'project' ? null : project || null })
    closePalette()
    const made = id && getItem(id)
    if (made && (open || type === 'project')) go(pathOf(made))
  }
  return (
    <form
      className="create"
      onSubmit={(event) => { event.preventDefault(); submit(false) }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(true) }
      }}
    >
      <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" aria-label="Title" maxLength={1000} />
      <div className="create-row">
        <div className="segmented" role="radiogroup" aria-label="Type">
          {(['note', 'task', 'project'] as const).map((option) => (
            <label key={option}>
              <input type="radio" name="type" checked={type === option} onChange={() => setType(option)} />
              <TypeIcon type={option} /> {TYPE_LABEL[option]}
            </label>
          ))}
        </div>
        {type !== 'project' && (
          <select value={project} onChange={(event) => setProject(event.target.value)} aria-label="Project">
            <option value="">Inbox</option>
            {projects(items).map((p) => <option key={p.id} value={p.id}>{titleOf(p)}</option>)}
          </select>
        )}
        <span className="grow" />
        <button type="button" className="button" onClick={() => submit(true)} title="Ctrl Enter">Create and open</button>
        <button className="button primary">Create</button>
      </div>
    </form>
  )
}
