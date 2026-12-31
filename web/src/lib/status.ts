import type { GoalView } from '@goal-tracker/shared/api'

export type GoalStatusLabel =
  'planned' | 'saving' | 'on_track' | 'behind' | 'amount_reached' | 'date_reached' | 'completed' | 'cancelled'

export const STATUS_TEXT: Record<GoalStatusLabel, string> = {
  planned: 'Planned',
  saving: 'Saving',
  on_track: 'On track',
  behind: 'Behind',
  amount_reached: 'Target reached',
  date_reached: 'Target date reached',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

// Order matters: a goal with enough money is never "behind", even past its date.
export function selectGoalStatus({ goal, stats }: GoalView): GoalStatusLabel {
  if (goal.status !== 'active') return goal.status
  if (stats?.is_amount_reached) return 'amount_reached'
  if (stats?.is_date_reached) return 'date_reached'
  // "On track" needs a target date, and enough days to project a finish.
  if (stats?.projected_finish_date == null || stats.is_on_track === null) return 'saving'
  return stats.is_on_track ? 'on_track' : 'behind'
}

// Rounded down, so 100% always means the target is reached.
export function formatProgressPercent(progress: number): string {
  return `${Math.floor(Math.max(progress, 0) * 100)}%`
}
