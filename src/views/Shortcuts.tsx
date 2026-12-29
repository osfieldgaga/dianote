import { Icon } from '../icons'
import { closePalette } from '../ui'

/** Keys pressed together are joined with a space, and "then" and "/" stand between separate ones. */
const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Anywhere',
    keys: [
      ['Ctrl K', 'Search and commands'],
      ['Ctrl \\', 'Hide or show the sidebar'],
      ['Ctrl Shift \\', 'Hide or show note details'],
      ['Esc', 'Leave the text, so single keys work'],
    ],
  },
  {
    title: 'Outside the text',
    keys: [
      ['C', 'New item'],
      ['Ctrl Z', 'Undo'],
      ['G then I', 'Go to Inbox'],
      ['G then N', 'Go to Next'],
      ['G then A', 'Go to All items'],
      ['G then O', 'Go to Overview'],
      ['?', 'This list'],
    ],
  },
  {
    title: 'On an open or selected item',
    keys: [
      ['S', 'Status'],
      ['D', 'Due date'],
      ['Shift D', 'Start date'],
      ['B', 'Add what comes before'],
      ['A', 'Add what comes after'],
      ['R', 'Add a related item'],
      ['M', 'Move to a project'],
      ['Shift M', 'Make a task a milestone, or not'],
      ['T', 'Switch between note and task'],
      ['Delete', 'Delete'],
    ],
  },
  {
    title: 'In a list',
    keys: [['J / K', 'Move down or up'], ['Enter', 'Open']],
  },
  {
    title: 'On a graph',
    keys: [
      ['Double-click', 'Add a box, or open one'],
      ['Drag', 'From a box’s edge: link it, or add the next'],
      ['Shift Drag', 'Select several boxes'],
    ],
  },
]

export function Shortcuts() {
  return (
    <div className="shortcuts">
      <header>
        <h2>Keyboard shortcuts</h2>
        <button autoFocus className="icon-button" onClick={closePalette} aria-label="Close" title="Close (Esc)"><Icon name="close" /></button>
      </header>
      <div className="shortcut-scroll">
      <div className="shortcut-groups">
        {GROUPS.map(({ title, keys }) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {keys.map(([key, does]) => (
                <div key={key}>
                  <dt>{key.split(' ').map((part, i) => (part === 'then' || part === '/' ? <span key={i} className="muted">{part}</span> : <kbd key={i}>{part}</kbd>))}</dt>
                  <dd>{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      </div>
    </div>
  )
}
