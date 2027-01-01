import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import type { GoalDetail } from '@goal-tracker/shared/api'
import type { EntryType } from '@goal-tracker/shared/types'
import { EntryList, EntryRow } from '../components/EntryList.tsx'
import { NewEntrySheet } from '../components/EntrySheets.tsx'
import { CancelGoalSheet, CompleteGoalSheet, ConnectGoalSheet } from '../components/GoalSheets.tsx'
import { PricePanel } from '../components/PricePanel.tsx'
import { ErrorPanel, Loading, Money, ProgressBar, StatusBadge, buttonStyles, cardStyles } from '../components/ui.tsx'
import { useLoader } from '../hooks/useLoader.ts'
import { api } from '../lib/api.ts'
import { formatIsoDate } from '../lib/dates.ts'
import { formatProgressPercent, selectGoalStatus } from '../lib/status.ts'

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-xl bg-stone-50 p-3 dark:bg-stone-950">
      <dt className="text-xs font-medium tracking-wide text-stone-500 uppercase dark:text-stone-400">{label}</dt>
      <dd className="mt-1 text-lg font-semibold">{children}</dd>
    </div>
  )
}

function GoalHeader({ view }: { view: GoalDetail }) {
  const { goal, bucket } = view
  const item = goal.linked_item
  return (
    <div>
      <Link to="/" className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-100">
        ‹ All goals
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{goal.name}</h1>
          <p className="text-stone-500 dark:text-stone-400">
            {bucket === null ? (
              'No bucket yet'
            ) : (
              <Link to={`/buckets/${bucket.bucket_id}`} className="hover:underline">
                {bucket.name}
              </Link>
            )}
            {item?.url === undefined && item?.label !== undefined && ` · ${item.label}`}
            {item?.url !== undefined && (
              <>
                {' · '}
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-700 hover:underline dark:text-brand-100"
                >
                  {item.label ?? 'Link'} ↗
                </a>
              </>
            )}
          </p>
        </div>
        <StatusBadge status={selectGoalStatus(view)} />
      </div>
    </div>
  )
}

function ProgressCard({ goal, stats }: GoalDetail) {
  const targetDate = goal.target_date === undefined ? '' : ` · by ${formatIsoDate(goal.target_date)}`
  if (stats === null) {
    return (
      <section className={cardStyles} aria-label="Target">
        <p>
          Saving for <Money cents={goal.target_amount} className="font-semibold" />
          {targetDate}
        </p>
        <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">
          {goal.status === 'planned' ? 'Connect a bucket to start saving.' : 'No bucket was connected.'}
        </p>
      </section>
    )
  }
  return (
    <section className={cardStyles} aria-label="Progress">
      <div className="flex items-baseline justify-between gap-2">
        <p>
          <Money cents={stats.balance} className="text-4xl font-bold" />
          <span className="text-stone-500 dark:text-stone-400">
            {' of '}
            <Money cents={goal.target_amount} />
          </span>
        </p>
        <span className="text-lg font-semibold text-brand-700 dark:text-brand-100">
          {formatProgressPercent(stats.progress)}
        </span>
      </div>
      <div className="mt-3">
        <ProgressBar progress={stats.progress} label={`${goal.name} progress`} />
      </div>
      {goal.status === 'active' && (
        <>
          <p className="mt-2 text-sm text-stone-500 dark:text-stone-400">
            {stats.is_amount_reached ? (
              'You reached your target! 🎉'
            ) : (
              <>
                <Money cents={stats.remaining} /> to go
              </>
            )}
            {targetDate}
          </p>
          <dl className="mt-5 grid gap-3 sm:grid-cols-2">
            <Stat label="Projected finish">
              {stats.projected_finish_date === null ? (
                <span className="text-sm font-medium text-stone-500">Not enough data yet</span>
              ) : (
                formatIsoDate(stats.projected_finish_date)
              )}
            </Stat>
            {stats.needed_per_week !== null && (
              <Stat label="Needed per week">
                <Money cents={stats.needed_per_week} />
              </Stat>
            )}
          </dl>
        </>
      )}
    </section>
  )
}

export function GoalPage() {
  const { goalId = '' } = useParams()
  const load = useCallback(() => api.getGoal(goalId), [goalId])
  const { state, reload } = useLoader(load)
  const [newEntryType, setNewEntryType] = useState<EntryType | null>(null)
  const [openSheet, setOpenSheet] = useState<'connect' | 'complete' | 'cancel' | null>(null)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />

  const { goal, bucket, stats, price, entries } = state.data

  function closeSheets() {
    setNewEntryType(null)
    setOpenSheet(null)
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
      <GoalHeader view={state.data} />
      <ProgressCard {...state.data} />
      {goal.closed_at === undefined && (
        <div className="flex flex-wrap gap-2">
          {goal.status === 'active' ? (
            <>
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
            </>
          ) : (
            <button type="button" className={buttonStyles.primary} onClick={() => setOpenSheet('connect')}>
              Connect a bucket
            </button>
          )}
          <Link to={`/goals/${goal.goal_id}/edit`} className={buttonStyles.secondary}>
            Edit
          </Link>
          {goal.status === 'active' && (
            <button type="button" className={buttonStyles.secondary} onClick={() => setOpenSheet('complete')}>
              Complete
            </button>
          )}
          <button type="button" className={buttonStyles.ghost} onClick={() => setOpenSheet('cancel')}>
            Cancel goal
          </button>
        </div>
      )}
      {price !== undefined && <PricePanel price={price} />}
      {goal.status === 'active' && (
        <section className={cardStyles} aria-labelledby="recent-entries">
          <h2 id="recent-entries" className="font-semibold">
            Recent entries
          </h2>
          {entries.length === 0 ? (
            <p className="py-6 text-center text-stone-500 dark:text-stone-400">
              No entries yet. Add your first deposit.
            </p>
          ) : (
            <EntryList>
              {entries.map((entry) => (
                <EntryRow key={entry.entry_id} entry={entry} />
              ))}
            </EntryList>
          )}
        </section>
      )}
      {bucket !== null && stats !== null && (
        <NewEntrySheet bucket={bucket} balance={stats.balance} type={newEntryType} {...sheetProps} />
      )}
      <ConnectGoalSheet goal={goal} isOpen={openSheet === 'connect'} {...sheetProps} />
      <CompleteGoalSheet goal={goal} isOpen={openSheet === 'complete'} {...sheetProps} />
      <CancelGoalSheet goal={goal} isOpen={openSheet === 'cancel'} {...sheetProps} />
    </div>
  )
}
