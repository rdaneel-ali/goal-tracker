import { formatCents } from '@goal-tracker/shared/money'
import type { Bucket, Cents, Entry, EntryType } from '@goal-tracker/shared/types'
import { useDraft } from '../hooks/useDraft.ts'
import { api } from '../lib/api.ts'
import { findTodayInTimezone, formatIsoDate } from '../lib/dates.ts'
import { useSettings } from '../settings-context.ts'
import { ConfirmSheet } from './ConfirmSheet.tsx'
import { EntryForm } from './EntryForm.tsx'
import type { EntryText, EntryValues } from './EntryForm.tsx'
import { UnconfirmedNotice } from './UnconfirmedNotice.tsx'
import { Money, Sheet } from './ui.tsx'

interface NewEntryFormProps {
  bucket: Bucket
  balance: Cents
  type: EntryType
  onSaved: () => Promise<void>
}

function NewEntryForm({ bucket, balance, type, onSaved }: NewEntryFormProps) {
  const { timezone } = useSettings()
  const { draft, create, startOver, canStartOver } = useDraft<EntryText>(`entry:${bucket.bucket_id}`, {
    type,
    amountText: '',
    date: findTodayInTimezone(timezone),
    note: '',
  })

  async function createEntry({ amount, note, ...fields }: EntryValues) {
    await create({ ...fields, amountText: formatCents(amount), note }, (id) =>
      api.createEntry(bucket.bucket_id, { entry_id: id, amount, ...fields, ...(note === '' ? {} : { note }) }),
    )
    await onSaved()
  }

  return (
    <>
      <UnconfirmedNotice draft={draft} canStartOver={canStartOver} onStartOver={startOver} />
      <EntryForm key={draft.id} initialValues={draft.values} balanceBefore={balance} onSubmit={createEntry} />
    </>
  )
}

// Open while `type` is set.
export function NewEntrySheet({
  type,
  onClose,
  ...formProps
}: Omit<NewEntryFormProps, 'type'> & { type: EntryType | null; onClose: () => void }) {
  return (
    <Sheet isOpen={type !== null} title={`Add to ${formProps.bucket.name}`} onClose={onClose}>
      {type !== null && <NewEntryForm type={type} {...formProps} />}
    </Sheet>
  )
}

interface SavedEntryProps {
  entry: Entry | null // open while set
  onClose: () => void
  onSaved: () => Promise<void>
}

export function EditEntrySheet({ entry, balance, onClose, onSaved }: SavedEntryProps & { balance: Cents }) {
  async function updateEntry(saved: Entry, { note, ...fields }: EntryValues) {
    await api.updateEntry(saved, { expected_updated_at: saved.updated_at, ...fields, note: note === '' ? null : note })
    await onSaved()
  }

  return (
    <Sheet isOpen={entry !== null} title="Edit entry" onClose={onClose}>
      {entry !== null && (
        <EntryForm
          initialValues={{
            type: entry.type,
            amountText: formatCents(entry.amount),
            date: entry.date,
            note: entry.note ?? '',
          }}
          balanceBefore={entry.type === 'deposit' ? balance - entry.amount : balance + entry.amount}
          onSubmit={(values) => updateEntry(entry, values)}
        />
      )}
    </Sheet>
  )
}

export function DeleteEntrySheet({ entry, onClose, onSaved }: SavedEntryProps) {
  async function deleteEntry() {
    if (entry !== null) await api.deleteEntry(entry)
    await onSaved()
  }

  return (
    <ConfirmSheet
      isOpen={entry !== null}
      title="Delete this entry?"
      confirmLabel="Delete"
      onConfirm={deleteEntry}
      onClose={onClose}
    >
      {entry !== null && (
        <>
          The {entry.type} of <Money cents={entry.amount} /> on {formatIsoDate(entry.date)} is removed, and the balance
          changes with it.
        </>
      )}
    </ConfirmSheet>
  )
}
