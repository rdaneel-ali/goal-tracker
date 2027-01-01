import { useState } from 'react'
import type { SubmitEvent } from 'react'
import type { Bucket } from '@goal-tracker/shared/types'
import { useDraft } from '../hooks/useDraft.ts'
import { useSave } from '../hooks/useSave.ts'
import { api } from '../lib/api.ts'
import { UnconfirmedNotice } from './UnconfirmedNotice.tsx'
import { Field, FormError, buttonStyles, inputStyles } from './ui.tsx'

interface BucketValues {
  name: string
  notes: string
}

interface BucketFieldsProps {
  initialValues: BucketValues
  submitLabel: string
  onSubmit: (values: BucketValues) => Promise<void>
}

function BucketFields({ initialValues, submitLabel, onSubmit }: BucketFieldsProps) {
  const [name, setName] = useState(initialValues.name)
  const [notes, setNotes] = useState(initialValues.notes)
  const { errorMessage, setErrorMessage, isSaving, save } = useSave()

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (name.trim() === '') {
      setErrorMessage('Give the bucket a name.')
      return
    }
    void save(() => onSubmit({ name: name.trim(), notes: notes.trim() }))
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <Field label="Name">
        <input
          className={inputStyles}
          maxLength={100}
          placeholder="Computer fund"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label="Notes (optional)">
        <input
          className={inputStyles}
          maxLength={1000}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </Field>
      <FormError message={errorMessage} />
      <button type="submit" className={`${buttonStyles.primary} w-full`} disabled={isSaving}>
        {isSaving ? 'Saving…' : submitLabel}
      </button>
    </form>
  )
}

export function NewBucketForm({ onSaved }: { onSaved: () => Promise<void> }) {
  const { draft, create, startOver, canStartOver } = useDraft<BucketValues>('bucket', { name: '', notes: '' })

  async function createBucket(values: BucketValues) {
    const { name, notes } = values
    await create(values, (id) => api.createBucket({ bucket_id: id, name, ...(notes === '' ? {} : { notes }) }))
    await onSaved()
  }

  return (
    <>
      <UnconfirmedNotice draft={draft} canStartOver={canStartOver} onStartOver={startOver} />
      <BucketFields key={draft.id} initialValues={draft.values} submitLabel="Add bucket" onSubmit={createBucket} />
    </>
  )
}

export function EditBucketForm({ bucket, onSaved }: { bucket: Bucket; onSaved: () => Promise<void> }) {
  async function updateBucket({ name, notes }: BucketValues) {
    await api.updateBucket(bucket.bucket_id, {
      expected_updated_at: bucket.updated_at,
      name,
      notes: notes === '' ? null : notes,
    })
    await onSaved()
  }

  const initialValues = { name: bucket.name, notes: bucket.notes ?? '' }
  return <BucketFields initialValues={initialValues} submitLabel="Save" onSubmit={updateBucket} />
}
