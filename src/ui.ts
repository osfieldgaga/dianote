import { useSyncExternalStore } from 'react'

export type PaletteMode = 'commands' | 'create' | 'status' | 'due' | 'start' | 'project' | 'type' | 'before' | 'after' | 'related'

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
}

let ui: Ui = { palette: null, active: null, question: null }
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
