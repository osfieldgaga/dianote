import { useSyncExternalStore } from 'react'

export type PaletteMode = 'shortcuts' | 'commands' | 'create' | 'status' | 'due' | 'start' | 'project' | 'type' | 'before' | 'after' | 'related'

export interface Question {
  title: string
  text?: string
  /** The first one is the main button. Cancel is always added. */
  options: { value: string; label: string }[]
  answer(value: string | null): void
}

interface Ui {
  palette: { mode: PaletteMode; itemId?: string } | null
  /** The item that shortcuts act on: the open page, or the highlighted row. */
  active: string | null
  question: Question | null
  /** Which side panels are open: the main sidebar, and the details beside a note. */
  sidebar: boolean
  details: boolean
}

const panelKey = (panel: 'sidebar' | 'details') => `dianote.${panel}`
const wasOpen = (panel: 'sidebar' | 'details') => localStorage.getItem(panelKey(panel)) !== 'closed'

let ui: Ui = { palette: null, active: null, question: null, sidebar: wasOpen('sidebar'), details: wasOpen('details') }
const listeners = new Set<() => void>()

function set(next: Partial<Ui>) {
  ui = { ...ui, ...next }
  listeners.forEach((listener) => listener())
}

export const useUi = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => ui)
export const getUi = () => ui
export const openPalette = (mode: PaletteMode, itemId = ui.active ?? undefined) => set({ palette: { mode, itemId } })
export const closePalette = () => set({ palette: null })
export const setActive = (active: string | null) => ui.active !== active && set({ active })

/** Remembered for next time. Other open windows keep their own, so a small one can differ. */
export function togglePanel(panel: 'sidebar' | 'details') {
  localStorage.setItem(panelKey(panel), ui[panel] ? 'closed' : 'open')
  set({ [panel]: !ui[panel] })
}

/** Asks something in a dialog. Gives null when it is cancelled. */
export const ask = (question: Omit<Question, 'answer'>) =>
  new Promise<string | null>((resolve) => {
    ui.question?.answer(null)
    set({
      palette: null,
      question: {
        ...question,
        answer(value) {
          set({ question: null })
          resolve(value)
        },
      },
    })
  })
