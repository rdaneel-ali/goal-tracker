import { useState } from 'react'
import type { SubmitEvent } from 'react'
import { Link } from 'react-router'
import type { Goal } from '@goal-tracker/shared/types'
import { useLoader } from '../hooks/useLoader.ts'
import { useSave } from '../hooks/useSave.ts'
import { ApiRequestError, api } from '../lib/api.ts'
import { BucketSelect } from './BucketSelect.tsx'
import { ConfirmSheet } from './ConfirmSheet.tsx'
import { ErrorPanel, Field, FormError, Loading, Sheet, buttonStyles } from './ui.tsx'

interface GoalSheetProps {
  goal: Goal
  isOpen: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}

function ConnectGoalForm({ goal, onSaved }: Pick<GoalSheetProps, 'goal' | 'onSaved'>) {
  const { state, reload } = useLoader(api.listFreeBuckets)
  const [bucketId, setBucketId] = useState('')
  const { errorMessage, setErrorMessage, isSaving, save } = useSave()

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />
  if (state.data.length === 0) {
    return (
      <div className="space-y-4">
        <p className="text-stone-600 dark:text-stone-300">Every bucket already backs a goal. Add a new one first.</p>
        <Link to="/buckets" className={`${buttonStyles.primary} w-full`}>
          Go to buckets
        </Link>
      </div>
    )
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (bucketId === '') {
      setErrorMessage('Pick a bucket.')
      return
    }
    void save(async () => {
      await api.connectGoal(goal.goal_id, { expected_updated_at: goal.updated_at, bucket_id: bucketId })
      await onSaved()
    })
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <Field label="Bucket" hint="Money already in it counts toward this goal.">
        <BucketSelect buckets={state.data} emptyLabel="Choose a bucket" bucketId={bucketId} onChange={setBucketId} />
      </Field>
      <FormError message={errorMessage} />
      <button type="submit" className={`${buttonStyles.primary} w-full`} disabled={isSaving}>
        {isSaving ? 'Connecting…' : 'Connect'}
      </button>
    </form>
  )
}

export function ConnectGoalSheet({ goal, isOpen, onClose, onSaved }: GoalSheetProps) {
  return (
    <Sheet isOpen={isOpen} title="Connect a bucket" onClose={onClose}>
      <ConnectGoalForm goal={goal} onSaved={onSaved} />
    </Sheet>
  )
}

function CompleteGoalForm({ goal, onClose, onSaved }: Omit<GoalSheetProps, 'isOpen'>) {
  const { errorMessage, isSaving, save } = useSave()
  const [isPriceUnknown, setIsPriceUnknown] = useState(false)

  function completeGoal(canSkipPrice: boolean) {
    void save(async () => {
      try {
        await api.completeGoal(goal.goal_id, {
          expected_updated_at: goal.updated_at,
          ...(canSkipPrice ? { allow_unknown_price: true } : {}),
        })
      } catch (error) {
        setIsPriceUnknown(error instanceof ApiRequestError && error.code === 'price_unknown')
        throw error
      }
      await onSaved()
    })
  }

  return (
    <div className="space-y-4">
      <p className="text-stone-600 dark:text-stone-300">
        This closes the goal for good and frees its bucket. The money stays in the bucket, so record the purchase there
        as a withdrawal.
      </p>
      <FormError message={errorMessage} />
      <div className="grid gap-3">
        <button
          type="button"
          className={buttonStyles.primary}
          disabled={isSaving}
          onClick={() => {
            completeGoal(false)
          }}
        >
          {isSaving ? 'Completing…' : isPriceUnknown ? 'Try again' : 'Complete goal'}
        </button>
        {isPriceUnknown && (
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={isSaving}
            onClick={() => {
              completeGoal(true)
            }}
          >
            Complete without the price
          </button>
        )}
        <button type="button" className={buttonStyles.ghost} disabled={isSaving} onClick={onClose}>
          Not now
        </button>
      </div>
    </div>
  )
}

export function CompleteGoalSheet({ goal, isOpen, onClose, onSaved }: GoalSheetProps) {
  return (
    <Sheet isOpen={isOpen} title="Complete this goal?" onClose={onClose}>
      <CompleteGoalForm goal={goal} onClose={onClose} onSaved={onSaved} />
    </Sheet>
  )
}

export function CancelGoalSheet({ goal, isOpen, onClose, onSaved }: GoalSheetProps) {
  async function cancelGoal() {
    await api.cancelGoal(goal.goal_id, { expected_updated_at: goal.updated_at })
    await onSaved()
  }

  return (
    <ConfirmSheet
      isOpen={isOpen}
      title="Cancel this goal?"
      confirmLabel="Cancel goal"
      onConfirm={cancelGoal}
      onClose={onClose}
    >
      {goal.status === 'planned'
        ? "This closes the goal for good. You can't reopen it."
        : "This closes the goal for good and frees its bucket. The money stays in the bucket. You can't reopen the goal."}
    </ConfirmSheet>
  )
}
