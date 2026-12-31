import { useCallback, useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Entry, EntryType } from '@goal-tracker/shared/types'
import { EditBucketForm } from '../components/BucketForm.tsx'
import { EntryList, EntryRow } from '../components/EntryList.tsx'
import { DeleteEntrySheet, EditEntrySheet, NewEntrySheet } from '../components/EntrySheets.tsx'
import { ErrorPanel, Loading, Money, Sheet, buttonStyles, cardStyles } from '../components/ui.tsx'
import { useLoader } from '../hooks/useLoader.ts'
import { api } from '../lib/api.ts'
import { formatIsoDate } from '../lib/dates.ts'

const FILTERS: { type: EntryType | null; label: string }[] = [
  { type: null, label: 'All' },
  { type: 'deposit', label: 'Deposits' },
  { type: 'withdrawal', label: 'Withdrawals' },
]

export function BucketPage() {
  const { bucketId = '' } = useParams()
  const load = useCallback(() => api.getBucket(bucketId), [bucketId])
  const { state, reload } = useLoader(load)
  const [filter, setFilter] = useState<EntryType | null>(null)
  const [isRenaming, setIsRenaming] = useState(false)
  const [newEntryType, setNewEntryType] = useState<EntryType | null>(null)
  const [editedEntry, setEditedEntry] = useState<Entry | null>(null)
  const [deletedEntry, setDeletedEntry] = useState<Entry | null>(null)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />

  const { bucket, balance, active_goal: activeGoal, entries } = state.data
  const shownEntries = filter === null ? entries : entries.filter((entry) => entry.type === filter)

  function closeSheets() {
    setIsRenaming(false)
    setNewEntryType(null)
    setEditedEntry(null)
    setDeletedEntry(null)
  }

  // Reloads even though nothing was confirmed: a failed save may have gone through, and this shows whether it did.
  function dismissSheets() {
    closeSheets()
    void reload()
  }

  // Waits for the new data, so the next change starts from the latest version.
  async function finishSave() {
    await reload()
    closeSheets()
  }

  const sheetProps = { onClose: dismissSheets, onSaved: finishSave }

  return (
    <div className="space-y-6">
      <div>
        <Link to="/buckets" className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-100">
          ‹ All buckets
        </Link>
        <h1 className="mt-2 text-2xl font-bold">{bucket.name}</h1>
        <p className="text-stone-500 dark:text-stone-400">
          {activeGoal === null ? (
            'Free for a goal'
          ) : (
            <>
              Saving for{' '}
              <Link to={`/goals/${activeGoal.goal_id}`} className="text-brand-700 hover:underline dark:text-brand-100">
                {activeGoal.name}
              </Link>
            </>
          )}
        </p>
        {bucket.notes !== undefined && <p className="mt-1 text-sm">{bucket.notes}</p>}
      </div>

      <section className={cardStyles} aria-label="Balance">
        <p className="text-sm text-stone-500 dark:text-stone-400">Balance</p>
        <Money cents={balance} className="text-4xl font-bold" />
      </section>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={`${buttonStyles.primary} flex-1 sm:flex-none`}
          onClick={() => setNewEntryType('deposit')}
        >
          + Add deposit
        </button>
        <button type="button" className={buttonStyles.secondary} onClick={() => setNewEntryType('withdrawal')}>
          Add withdrawal
        </button>
        <button type="button" className={buttonStyles.ghost} onClick={() => setIsRenaming(true)}>
          Rename
        </button>
      </div>

      <section className={cardStyles} aria-labelledby="entries">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="entries" className="font-semibold">
            Entries
          </h2>
          <div className="flex gap-1" role="group" aria-label="Filter entries">
            {FILTERS.map((option) => (
              <button
                key={option.label}
                type="button"
                aria-pressed={filter === option.type}
                onClick={() => setFilter(option.type)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
                  filter === option.type
                    ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-100'
                    : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
        {shownEntries.length === 0 ? (
          <p className="py-6 text-center text-stone-500 dark:text-stone-400">Nothing here yet.</p>
        ) : (
          <EntryList>
            {shownEntries.map((entry) => (
              <EntryRow
                key={entry.entry_id}
                entry={entry}
                actions={
                  <span className="flex shrink-0">
                    <button
                      type="button"
                      className={`${buttonStyles.ghost} px-2`}
                      aria-label={`Edit entry from ${formatIsoDate(entry.date)}`}
                      onClick={() => setEditedEntry(entry)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={`${buttonStyles.ghost} px-2`}
                      aria-label={`Delete entry from ${formatIsoDate(entry.date)}`}
                      onClick={() => setDeletedEntry(entry)}
                    >
                      Delete
                    </button>
                  </span>
                }
              />
            ))}
          </EntryList>
        )}
      </section>

      <Sheet isOpen={isRenaming} title="Edit bucket" onClose={dismissSheets}>
        <EditBucketForm bucket={bucket} onSaved={finishSave} />
      </Sheet>
      <NewEntrySheet bucket={bucket} balance={balance} type={newEntryType} {...sheetProps} />
      <EditEntrySheet entry={editedEntry} balance={balance} {...sheetProps} />
      <DeleteEntrySheet entry={deletedEntry} {...sheetProps} />
    </div>
  )
}
