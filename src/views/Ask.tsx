import { useEffect, useRef } from 'react'
import { type Question, useUi } from '../ui'

export function Ask() {
  const { question } = useUi()
  return question && <Dialog question={question} />
}

function Dialog({ question }: { question: Question }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    // A real modal keeps the keyboard inside and gives it back afterwards.
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [question])
  return (
    <dialog ref={dialog} className="ask" aria-labelledby="ask-title" onCancel={(event) => { event.preventDefault(); question.answer(null) }} onKeyDown={(event) => event.stopPropagation()}>
      <h2 id="ask-title">{question.title}</h2>
      {question.text && <p>{question.text}</p>}
      <div className="ask-buttons">
        <button className="button" onClick={() => question.answer(null)}>Cancel</button>
        {[...question.options].reverse().map((option) => (
          <button key={option.value} autoFocus={option === question.options[0]} className={`button ${option === question.options[0] ? 'primary' : ''}`} onClick={() => question.answer(option.value)}>{option.label}</button>
        ))}
      </div>
    </dialog>
  )
}
