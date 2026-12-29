import { useState } from 'react'
import { Icon } from '../icons'
import { type Picture, savePicture } from '../picture'
import { toast } from '../store'

/** Saves what `take` returns as a picture or a PDF. */
export function ExportButton({ take }: { take: () => Picture | Promise<Picture> }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const save = async (format: 'png' | 'pdf') => {
    setOpen(false)
    setBusy(true)
    try {
      await savePicture(await take(), format)
      toast(`${format.toUpperCase()} downloaded`)
    } catch (error) {
      console.error(error)
      toast('Could not make the picture.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      className="export"
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
      onKeyDown={(event) => event.key === 'Escape' && setOpen(false)}
    >
      <button className="button" disabled={busy} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="download" /> Export</button>
      {open && (
        // Keeps the focus on the button, so that a click does not close the menu first.
        <div className="graph-menu" role="menu" onMouseDown={(event) => event.preventDefault()}>
          <button role="menuitem" onClick={() => void save('png')}>PNG picture</button>
          <button role="menuitem" onClick={() => void save('pdf')}>PDF</button>
        </div>
      )}
    </div>
  )
}
