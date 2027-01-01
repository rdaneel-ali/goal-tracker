import { Link } from 'react-router'
import type { GoalView } from '@goal-tracker/shared/api'
import {
  AffordBadge,
  ErrorPanel,
  Loading,
  Money,
  ProgressBar,
  StatusBadge,
  buttonStyles,
  cardStyles,
} from '../components/ui.tsx'
import { useLoader } from '../hooks/useLoader.ts'
import { api } from '../lib/api.ts'
import { formatIsoDate } from '../lib/dates.ts'
import { describeMissingPrice } from '../lib/price.ts'
import { formatProgressPercent, selectGoalStatus } from '../lib/status.ts'

function GoalCard({ view }: { view: GoalView }) {
  const { goal, bucket, stats, price } = view
  const best = price?.response?.best
  return (
    <Link
      to={`/goals/${goal.goal_id}`}
      className={`${cardStyles} block transition hover:border-brand-500 hover:shadow-md focus-visible:outline-2 focus-visible:outline-brand-600`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-lg font-semibold">{goal.name}</h3>
          <p className="truncate text-sm text-stone-500 dark:text-stone-400">{bucket?.name ?? 'No bucket yet'}</p>
        </div>
        <StatusBadge status={selectGoalStatus(view)} />
      </div>
      {stats === null ? (
        <p className="mt-4">
          <Money cents={goal.target_amount} className="text-2xl font-bold" />
        </p>
      ) : (
        <>
          <div className="mt-4 flex items-baseline justify-between gap-2">
            <p>
              <Money cents={stats.balance} className="text-2xl font-bold" />
              <span className="text-stone-500 dark:text-stone-400">
                {' of '}
                <Money cents={goal.target_amount} />
              </span>
            </p>
            <span className="text-sm font-semibold text-brand-700 dark:text-brand-100">
              {formatProgressPercent(stats.progress)}
            </span>
          </div>
          <div className="mt-2">
            <ProgressBar progress={stats.progress} label={`${goal.name} progress`} />
          </div>
        </>
      )}
      {goal.status === 'active' && (
        <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">
          {stats?.projected_finish_date == null
            ? 'Projected finish: not enough data yet'
            : `Projected finish ${formatIsoDate(stats.projected_finish_date)}`}
          {goal.target_date !== undefined && ` · target ${formatIsoDate(goal.target_date)}`}
        </p>
      )}
      {price !== undefined && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-stone-600 dark:text-stone-400">
            {best == null ? (
              describeMissingPrice(price)
            ) : (
              <>
                Best price <Money cents={best.price} className="font-semibold" />
              </>
            )}
          </span>
          {price.can_afford_now && <AffordBadge />}
        </div>
      )}
    </Link>
  )
}

function GoalGrid({ views }: { views: GoalView[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {views.map((view) => (
        <GoalCard key={view.goal.goal_id} view={view} />
      ))}
    </div>
  )
}

export function GoalsPage() {
  const { state, reload } = useLoader(api.listGoals)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />

  const activeGoals = state.data.filter((view) => view.goal.status === 'active')
  const plannedGoals = state.data.filter((view) => view.goal.status === 'planned')
  const closedGoals = state.data
    .filter((view) => view.goal.closed_at !== undefined)
    .sort((first, second) => (second.goal.closed_at ?? '').localeCompare(first.goal.closed_at ?? ''))

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-bold">Your goals</h1>
        <Link to="/goals/new" className={buttonStyles.primary}>
          New goal
        </Link>
      </div>
      {activeGoals.length === 0 ? (
        <p className={`${cardStyles} text-center`}>No active goals yet.</p>
      ) : (
        <GoalGrid views={activeGoals} />
      )}
      {plannedGoals.length > 0 && (
        <section aria-labelledby="planned-goals" className="space-y-3">
          <h2 id="planned-goals" className="font-semibold text-stone-600 dark:text-stone-400">
            Planned
          </h2>
          <GoalGrid views={plannedGoals} />
        </section>
      )}
      {closedGoals.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer list-none font-semibold text-stone-600 dark:text-stone-400">
            <span className="inline-block transition group-open:rotate-90">›</span> Completed and cancelled (
            {closedGoals.length})
          </summary>
          <div className="mt-3">
            <GoalGrid views={closedGoals} />
          </div>
        </details>
      )}
    </div>
  )
}
