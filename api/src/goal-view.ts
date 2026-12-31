import type { GoalStats, GoalView } from '@goal-tracker/shared/api'
import { calculateBalance, calculateProgress, calculateRemaining } from '@goal-tracker/shared/balance'
import { isAmountReached, isDateReached, isGoalClosed } from '@goal-tracker/shared/lifecycle'
import { calculateNeededPerWeek, findProjectedFinishDate, isOnTrack } from '@goal-tracker/shared/projection'
import type { Bucket, Cents, Entry, Goal, IsoDate } from '@goal-tracker/shared/types'

function buildAmountStats(goal: Goal, balance: Cents) {
  return {
    balance,
    remaining: calculateRemaining(goal.target_amount, balance),
    progress: calculateProgress(balance, goal.target_amount),
  }
}

// A closed goal shows what it ended with: its bucket has moved on.
function buildClosedStats(goal: Goal): GoalStats {
  if (goal.final_balance === undefined) throw new Error(`Closed goal ${goal.goal_id} has no final balance`)
  return {
    ...buildAmountStats(goal, goal.final_balance),
    projected_finish_date: null,
    needed_per_week: null,
    is_on_track: null,
    is_amount_reached: false,
    is_date_reached: false,
  }
}

function buildActiveStats(goal: Goal, balance: Cents, today: IsoDate): GoalStats {
  const { start_date: startDate, start_balance: startBalance, target_date: targetDate } = goal
  if (startDate === undefined || startBalance === undefined) {
    throw new Error(`Active goal ${goal.goal_id} has no start`)
  }
  const projectedFinishDate = findProjectedFinishDate({
    // Today is before the start date after a move to a time zone further west. That counts as day 0.
    startDate: startDate < today ? startDate : today,
    startBalance,
    balance,
    targetAmount: goal.target_amount,
    today,
  })
  const hasTargetDate = targetDate !== undefined
  return {
    ...buildAmountStats(goal, balance),
    projected_finish_date: projectedFinishDate,
    needed_per_week: hasTargetDate ? calculateNeededPerWeek(goal.target_amount, balance, today, targetDate) : null,
    is_on_track: hasTargetDate ? isOnTrack(projectedFinishDate, targetDate) : null,
    is_amount_reached: isAmountReached(goal, balance),
    is_date_reached: isDateReached(goal, today),
  }
}

// `bucket` is null for a goal that never had one. `entries` are that bucket's, used only while active.
export function buildGoalView(goal: Goal, bucket: Bucket | null, entries: readonly Entry[], today: IsoDate): GoalView {
  if (bucket === null) {
    if (goal.bucket_id !== undefined) throw new Error(`Goal ${goal.goal_id} points to a bucket that wasn't found`)
    return { goal, bucket, stats: null }
  }
  if (bucket.bucket_id !== goal.bucket_id) throw new RangeError(`Bucket ${bucket.bucket_id} isn't the goal's`)
  if (goal.status === 'active' && bucket.active_goal_id !== goal.goal_id) {
    throw new RangeError(`Bucket ${bucket.bucket_id} no longer backs goal ${goal.goal_id}`)
  }
  const stats = isGoalClosed(goal)
    ? buildClosedStats(goal)
    : buildActiveStats(goal, calculateBalance(bucket, entries), today)
  return { goal, bucket, stats }
}
