import { useState } from 'react'
import { Link } from 'react-router'
import { NewBucketForm } from '../components/BucketForm.tsx'
import { ErrorPanel, Loading, Money, Sheet, buttonStyles, cardStyles } from '../components/ui.tsx'
import { useLoader } from '../hooks/useLoader.ts'
import { api } from '../lib/api.ts'

export function BucketsPage() {
  const { state, reload } = useLoader(api.listBuckets)
  const [isAdding, setIsAdding] = useState(false)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />

  // Reloads even though nothing was confirmed: a failed save may have gone through, and this shows whether it did.
  function dismissForm() {
    setIsAdding(false)
    void reload()
  }

  async function finishSave() {
    await reload()
    setIsAdding(false)
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Buckets</h1>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            Pots of money. Each one backs one goal at a time.
          </p>
        </div>
        <button type="button" className={`${buttonStyles.primary} shrink-0`} onClick={() => setIsAdding(true)}>
          Add bucket
        </button>
      </div>
      {state.data.length === 0 && (
        <p className={`${cardStyles} text-center`}>No buckets yet. Add one to start saving.</p>
      )}
      <ul className="space-y-3">
        {state.data.map(({ bucket, balance, active_goal: activeGoal }) => (
          <li key={bucket.bucket_id}>
            <Link
              to={`/buckets/${bucket.bucket_id}`}
              className={`${cardStyles} flex items-center justify-between gap-3 transition hover:border-brand-500 hover:shadow-md focus-visible:outline-2 focus-visible:outline-brand-600`}
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">{bucket.name}</span>
                <span className="block truncate text-sm text-stone-500 dark:text-stone-400">
                  {activeGoal === null ? 'Free for a goal' : `Saving for ${activeGoal.name}`}
                </span>
              </span>
              <Money cents={balance} className="text-lg font-bold" />
            </Link>
          </li>
        ))}
      </ul>
      <Sheet isOpen={isAdding} title="Add bucket" onClose={dismissForm}>
        <NewBucketForm onSaved={finishSave} />
      </Sheet>
    </div>
  )
}
