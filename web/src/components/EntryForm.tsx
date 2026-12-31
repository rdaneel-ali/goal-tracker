import { useState } from 'react'
import type { SubmitEvent } from 'react'
import { formatCents, parseDollarsToCents } from '@goal-tracker/shared/money'
import type { Cents, EntryType, IsoDate } from '@goal-tracker/shared/types'
import { useSave } from '../hooks/useSave.ts'
import { shouldWarnOverBalance } from '../lib/entry-fields.ts'
import { Field, FormError, buttonStyles, inputStyles } from './ui.tsx'

export interface EntryValues {
  type: EntryType
  amount: Cents
  date: IsoDate
  note: string
}

// The entry form as typed.
export interface EntryText {
  type: EntryType
  amountText: string
  date: string
  note: string
}

interface EntryFormProps {
  initialValues: EntryText
  // The bucket's balance without this entry, to warn about a withdrawal that is larger.
  balanceBefore: Cents
  onSubmit: (values: EntryValues) => Promise<void>
}

const TYPE_OPTIONS: { type: EntryType; label: string }[] = [
  { type: 'deposit', label: 'Deposit' },
  { type: 'withdrawal', label: 'Withdrawal' },
]

export function EntryForm({ initialValues, balanceBefore, onSubmit }: EntryFormProps) {
  const [type, setType] = useState(initialValues.type)
  const [amountText, setAmountText] = useState(initialValues.amountText)
  const [date, setDate] = useState(initialValues.date)
  const [note, setNote] = useState(initialValues.note)
  const { errorMessage, setErrorMessage, isSaving, save } = useSave()

  const amount = parseDollarsToCents(amountText.trim())
  // Not while saving: the balance reloads before the form closes, and by then it includes this entry.
  const isOverBalance = !isSaving && shouldWarnOverBalance(type, amount, balanceBefore)

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (amount === null || amount < 1) {
      setErrorMessage('Enter an amount like 110 or 110.50.')
      return
    }
    if (date === '') {
      setErrorMessage('Pick a date.')
      return
    }
    void save(() => onSubmit({ type, amount, date, note: note.trim() }))
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <div
        className="grid grid-cols-2 gap-1 rounded-xl bg-stone-100 p-1 dark:bg-stone-800"
        role="radiogroup"
        aria-label="Type"
      >
        {TYPE_OPTIONS.map((option) => {
          const isSelected = type === option.type
          return (
            <button
              key={option.type}
              type="button"
              role="radio"
              aria-checked={isSelected}
              onClick={() => setType(option.type)}
              className={`min-h-10 rounded-lg text-sm font-semibold transition ${
                isSelected
                  ? 'bg-white text-stone-900 shadow-sm dark:bg-stone-950 dark:text-stone-100'
                  : 'text-stone-600 dark:text-stone-400'
              }`}
            >
              {option.label}
            </button>
          )
        })}
      </div>

      <Field label="Amount">
        <input
          className={`${inputStyles} text-2xl font-semibold tabular-nums`}
          inputMode="decimal"
          autoComplete="off"
          placeholder="$0.00"
          value={amountText}
          onChange={(event) => setAmountText(event.target.value)}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <input className={inputStyles} type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </Field>
        <Field label="Note">
          <input
            className={inputStyles}
            placeholder="Optional"
            maxLength={1000}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
      </div>

      {isOverBalance && (
        <p
          className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
          role="alert"
        >
          This is more than the {formatCents(balanceBefore)} saved. The balance will go below zero.
        </p>
      )}
      <FormError message={errorMessage} />

      <button type="submit" className={`${buttonStyles.primary} w-full`} disabled={isSaving}>
        {isSaving ? 'Saving…' : isOverBalance ? 'Save anyway' : 'Save'}
      </button>
    </form>
  )
}
