import { useCallback, useState } from 'react'
import type { ReactNode, SubmitEvent } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import type { BucketView } from '@goal-tracker/shared/api'
import { formatCents } from '@goal-tracker/shared/money'
import type { WatchSummary } from '@goal-tracker/shared/price-watch'
import type { Goal } from '@goal-tracker/shared/types'
import { BucketSelect } from '../components/BucketSelect.tsx'
import { UnconfirmedNotice } from '../components/UnconfirmedNotice.tsx'
import { ErrorPanel, Field, FormError, Loading, buttonStyles, cardStyles, inputStyles } from '../components/ui.tsx'
import { useDraft } from '../hooks/useDraft.ts'
import { useLoader } from '../hooks/useLoader.ts'
import { useSave } from '../hooks/useSave.ts'
import { api } from '../lib/api.ts'
import { readGoalFields } from '../lib/goal-fields.ts'
import type { GoalFields, GoalFormText } from '../lib/goal-fields.ts'

interface GoalFormData {
  goal: Goal | null // null for a new goal
  freeBuckets: BucketView[]
  watches: WatchSummary[] | null // null when Price Watch can't be reached: the rest of the form still works
}

export function GoalFormPage() {
  const { goalId } = useParams()
  const load = useCallback(async (): Promise<GoalFormData> => {
    const [detail, freeBuckets, watches] = await Promise.all([
      goalId === undefined ? null : api.getGoal(goalId),
      api.listFreeBuckets(),
      api.listWatches().catch(() => null),
    ])
    return { goal: detail?.goal ?? null, freeBuckets, watches }
  }, [goalId])
  const { state, reload } = useLoader(load)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />
  const { goal } = state.data
  if (goal?.closed_at !== undefined) {
    return (
      <div className={`${cardStyles} mx-auto max-w-md text-center`}>
        <p>This goal is closed, so it can't be edited.</p>
        <Link to={`/goals/${goal.goal_id}`} className={`${buttonStyles.secondary} mt-4`}>
          Back to the goal
        </Link>
      </div>
    )
  }
  const { freeBuckets, watches } = state.data
  return goal === null ? (
    <NewGoalForm freeBuckets={freeBuckets} watches={watches} />
  ) : (
    <EditGoalForm key={goal.goal_id} goal={goal} watches={watches} />
  )
}

interface WatchSelectProps {
  watches: WatchSummary[] | null
  watchId: string
  onChange: (watchId: string) => void
}

function WatchSelect({ watches, watchId, onChange }: WatchSelectProps) {
  // The goal's own watch is always offered, so saving the form never drops it by accident.
  const [savedWatchId] = useState(watchId)
  const isSavedMissing = savedWatchId !== '' && !watches?.some((watch) => watch.watch_id === savedWatchId)
  return (
    <Field
      label="Price watch"
      hint={
        watches === null
          ? "Price Watch couldn't be reached, so its watches aren't listed."
          : watches.length === 0
            ? 'No watches found. Check the Connectors page.'
            : 'Shows the best price next to this goal.'
      }
    >
      <select className={inputStyles} value={watchId} onChange={(event) => onChange(event.target.value)}>
        <option value="">None</option>
        {isSavedMissing && <option value={savedWatchId}>Current watch ({savedWatchId})</option>}
        {watches?.map((watch) => (
          <option key={watch.watch_id} value={watch.watch_id}>
            {watch.name} (target {formatCents(watch.target_price)})
          </option>
        ))}
      </select>
    </Field>
  )
}

interface GoalValues extends GoalFormText {
  bucketId: string // '' for none
}

const BLANK_GOAL: GoalValues = {
  name: '',
  targetAmount: '',
  targetDate: '',
  bucketId: '',
  itemLabel: '',
  itemUrl: '',
  watchId: '',
}

function NewGoalForm({ freeBuckets, watches }: Omit<GoalFormData, 'goal'>) {
  const { draft, create, startOver, canStartOver } = useDraft('goal', BLANK_GOAL)

  async function createGoal(fields: GoalFields, values: GoalValues): Promise<string> {
    const { target_date: date, linked_item: item, ...required } = fields
    await create(values, (id) =>
      api.createGoal({
        goal_id: id,
        ...required,
        ...(date === null ? {} : { target_date: date }),
        ...(item === null ? {} : { linked_item: item }),
        ...(values.bucketId === '' ? {} : { bucket_id: values.bucketId }),
      }),
    )
    return draft.id
  }

  return (
    <GoalFormLayout title="New goal" backLabel="All goals" backPath="/">
      <UnconfirmedNotice draft={draft} canStartOver={canStartOver} onStartOver={startOver} />
      <GoalForm
        key={draft.id}
        initialValues={draft.values}
        freeBuckets={freeBuckets}
        watches={watches}
        submitLabel="Create goal"
        onSubmit={createGoal}
      />
    </GoalFormLayout>
  )
}

function EditGoalForm({ goal, watches }: { goal: Goal; watches: WatchSummary[] | null }) {
  async function updateGoal(fields: GoalFields): Promise<string> {
    await api.updateGoal(goal.goal_id, { expected_updated_at: goal.updated_at, ...fields })
    return goal.goal_id
  }

  const initialValues = {
    name: goal.name,
    targetAmount: formatCents(goal.target_amount),
    targetDate: goal.target_date ?? '',
    bucketId: '',
    itemLabel: goal.linked_item?.label ?? '',
    itemUrl: goal.linked_item?.url ?? '',
    watchId: goal.linked_item?.price_watch_id ?? '',
  }
  return (
    <GoalFormLayout title="Edit goal" backLabel={goal.name} backPath={`/goals/${goal.goal_id}`}>
      <GoalForm
        initialValues={initialValues}
        freeBuckets={null}
        watches={watches}
        submitLabel="Save changes"
        onSubmit={updateGoal}
      />
    </GoalFormLayout>
  )
}

interface GoalFormLayoutProps {
  title: string
  backLabel: string
  backPath: string
  children: ReactNode
}

function GoalFormLayout({ title, backLabel, backPath, children }: GoalFormLayoutProps) {
  return (
    <div className="mx-auto max-w-lg space-y-6">
      <div>
        <Link to={backPath} className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-100">
          ‹ {backLabel}
        </Link>
        <h1 className="mt-2 text-2xl font-bold">{title}</h1>
      </div>
      {children}
    </div>
  )
}

interface GoalFormProps {
  initialValues: GoalValues
  freeBuckets: BucketView[] | null // null when the goal's bucket isn't chosen here
  watches: WatchSummary[] | null
  submitLabel: string
  onSubmit: (fields: GoalFields, values: GoalValues) => Promise<string> // returns the goal's ID
}

function GoalForm({ initialValues, freeBuckets, watches, submitLabel, onSubmit }: GoalFormProps) {
  const [name, setName] = useState(initialValues.name)
  const [targetAmount, setTargetAmount] = useState(initialValues.targetAmount)
  const [targetDate, setTargetDate] = useState(initialValues.targetDate)
  const [bucketId, setBucketId] = useState(initialValues.bucketId)
  const [itemLabel, setItemLabel] = useState(initialValues.itemLabel)
  const [itemUrl, setItemUrl] = useState(initialValues.itemUrl)
  const [watchId, setWatchId] = useState(initialValues.watchId)
  const [savedGoalId, setSavedGoalId] = useState<string | null>(null)
  const { errorMessage, setErrorMessage, isSaving, save } = useSave()

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = { name, targetAmount, targetDate, bucketId, itemLabel, itemUrl, watchId }
    const fields = readGoalFields(values)
    if (typeof fields === 'string') {
      setErrorMessage(fields)
      return
    }
    void save(async () => {
      setSavedGoalId(await onSubmit(fields, values))
    })
  }

  // Rendered, not called after the save, so a save that finishes after the user has left doesn't pull them back.
  if (savedGoalId !== null) return <Navigate to={`/goals/${savedGoalId}`} replace />
  return (
    <form className={`${cardStyles} space-y-4`} onSubmit={handleSubmit} noValidate>
      <Field label="What are you saving for?">
        <input
          className={inputStyles}
          maxLength={100}
          placeholder="Mac mini"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Target amount">
          <input
            className={`${inputStyles} tabular-nums`}
            inputMode="decimal"
            placeholder="$1,999.00"
            value={targetAmount}
            onChange={(event) => setTargetAmount(event.target.value)}
          />
        </Field>
        <Field label="Target date (optional)">
          <input
            className={inputStyles}
            type="date"
            value={targetDate}
            onChange={(event) => setTargetDate(event.target.value)}
          />
        </Field>
      </div>
      {freeBuckets !== null && (
        <Field
          label="Bucket"
          hint={
            freeBuckets.length === 0
              ? 'No free buckets. You can add one on the Buckets page and connect it later.'
              : 'Money already in the bucket counts toward the goal.'
          }
        >
          <BucketSelect
            buckets={freeBuckets}
            emptyLabel="None yet, just plan it"
            bucketId={bucketId}
            onChange={setBucketId}
          />
        </Field>
      )}
      <fieldset className="space-y-3 rounded-xl border border-stone-200 p-3 dark:border-stone-800">
        <legend className="px-1 text-sm font-medium text-stone-700 dark:text-stone-300">
          The thing itself (optional)
        </legend>
        <Field label="Name">
          <input
            className={inputStyles}
            maxLength={100}
            placeholder="Mac mini, 32GB/512GB"
            value={itemLabel}
            onChange={(event) => setItemLabel(event.target.value)}
          />
        </Field>
        <Field label="Link">
          <input
            className={inputStyles}
            type="url"
            inputMode="url"
            placeholder="https://"
            value={itemUrl}
            onChange={(event) => setItemUrl(event.target.value)}
          />
        </Field>
        <WatchSelect watches={watches} watchId={watchId} onChange={setWatchId} />
      </fieldset>
      <FormError message={errorMessage} />
      <button type="submit" className={`${buttonStyles.primary} w-full`} disabled={isSaving}>
        {isSaving ? 'Saving…' : submitLabel}
      </button>
    </form>
  )
}
