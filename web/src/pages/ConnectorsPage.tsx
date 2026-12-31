import { useState } from 'react'
import type { SubmitEvent } from 'react'
import type { Connector } from '@goal-tracker/shared/types'
import {
  ErrorPanel,
  Field,
  FormError,
  Loading,
  Sheet,
  buttonStyles,
  cardStyles,
  inputStyles,
} from '../components/ui.tsx'
import { useLoader } from '../hooks/useLoader.ts'
import { useSave } from '../hooks/useSave.ts'
import { api } from '../lib/api.ts'
import { formatTimestampDate } from '../lib/dates.ts'
import { useSettings } from '../settings-context.ts'

const KEY_PARAMETER_PREFIX = '/goal-tracker/connectors/'

function ConnectorForm({ connector, onSaved }: { connector: Connector | null; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(connector?.name ?? 'Price Watch')
  const [baseUrl, setBaseUrl] = useState(connector?.base_url ?? '')
  const [keyName, setKeyName] = useState(connector?.key_parameter.replace(KEY_PARAMETER_PREFIX, '') ?? 'price-watch')
  const { errorMessage, setErrorMessage, isSaving, save } = useSave()
  const isNewAddress = connector !== null && baseUrl.trim() !== connector.base_url

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (name.trim() === '') {
      setErrorMessage('Give the connection a name.')
      return
    }
    if (!/^https:\/\/\S+$/i.test(baseUrl.trim())) {
      setErrorMessage('The address must start with https://.')
      return
    }
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(keyName.trim())) {
      setErrorMessage('The key name can use letters, digits, dots, dashes and underscores.')
      return
    }
    const fields = {
      name: name.trim(),
      base_url: baseUrl.trim(),
      key_parameter: `${KEY_PARAMETER_PREFIX}${keyName.trim()}`,
    }
    void save(async () => {
      if (connector === null) await api.createConnector({ type: 'price_watch', ...fields, enabled: true })
      else await api.updateConnector(connector, { expected_updated_at: connector.updated_at, ...fields })
      await onSaved()
    })
  }

  return (
    <form className="space-y-4" onSubmit={handleSubmit} noValidate>
      <Field label="Name">
        <input className={inputStyles} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Address">
        <input
          className={inputStyles}
          type="url"
          inputMode="url"
          placeholder="https://"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </Field>
      <Field
        label="API key name"
        hint={`The name of the key in AWS Parameter Store, after ${KEY_PARAMETER_PREFIX}. Never paste the key itself here.`}
      >
        <input
          className={inputStyles}
          maxLength={100}
          autoComplete="off"
          value={keyName}
          onChange={(event) => setKeyName(event.target.value)}
        />
      </Field>
      {isNewAddress && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Your API key will be sent to this new address. Make sure it's right.
        </p>
      )}
      <FormError message={errorMessage} />
      <button type="submit" className={`${buttonStyles.primary} w-full`} disabled={isSaving}>
        {isSaving ? 'Saving…' : connector === null ? 'Add connection' : 'Save'}
      </button>
    </form>
  )
}

function describeLastTest(connector: Connector, timezone: string): string {
  if (connector.last_test_at === undefined) return 'Not tested yet'
  const day = formatTimestampDate(connector.last_test_at, timezone)
  return connector.last_test_ok ? `Working when tested on ${day}` : `Didn't answer when tested on ${day}`
}

interface ConnectorCardProps {
  connector: Connector
  onEdit: () => void
  onChanged: () => Promise<void>
}

function ConnectorCard({ connector, onEdit, onChanged }: ConnectorCardProps) {
  const { timezone } = useSettings()
  const { errorMessage, isSaving, save } = useSave()

  function runAction(action: () => Promise<unknown>) {
    void save(async () => {
      try {
        await action()
      } finally {
        // Waits for the new data, so the next change starts from the latest version.
        await onChanged()
      }
    })
  }

  return (
    <section className={`${cardStyles} space-y-4`} aria-label={connector.name}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-semibold">{connector.name}</h2>
          <p className="text-sm break-all text-stone-500 dark:text-stone-400">{connector.base_url}</p>
          <p className="text-sm break-all text-stone-500 dark:text-stone-400">Key: {connector.key_parameter}</p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            connector.enabled
              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
              : 'bg-stone-200 text-stone-700 dark:bg-stone-800 dark:text-stone-300'
          }`}
        >
          {connector.enabled ? 'On' : 'Off'}
        </span>
      </div>
      <p className="text-sm">{describeLastTest(connector, timezone)}</p>
      <FormError message={errorMessage} />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonStyles.primary}
          disabled={isSaving}
          onClick={() => {
            runAction(() => api.testConnector(connector))
          }}
        >
          {isSaving ? 'Working…' : 'Test connection'}
        </button>
        <button type="button" className={buttonStyles.secondary} disabled={isSaving} onClick={onEdit}>
          Edit
        </button>
        <button
          type="button"
          className={buttonStyles.ghost}
          disabled={isSaving}
          onClick={() => {
            const changes = { expected_updated_at: connector.updated_at, enabled: !connector.enabled }
            runAction(() => api.updateConnector(connector, changes))
          }}
        >
          {connector.enabled ? 'Turn off' : 'Turn on'}
        </button>
      </div>
    </section>
  )
}

export function ConnectorsPage() {
  const { state, reload } = useLoader(api.listConnectors)
  const [isFormOpen, setIsFormOpen] = useState(false)

  if (state.status === 'loading') return <Loading />
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={reload} />

  // At most one connector of each type, and Price Watch is the only type.
  const connector = state.data[0] ?? null

  // Reloads even though nothing was confirmed: a failed save may have gone through, and this shows whether it did.
  function dismissForm() {
    setIsFormOpen(false)
    void reload()
  }

  async function finishSave() {
    await reload()
    setIsFormOpen(false)
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Connectors</h1>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          Price Watch finds the best price for the things you're saving for. Pick a watch when you edit a goal.
        </p>
      </div>
      {connector === null ? (
        <div className={`${cardStyles} text-center`}>
          <p className="font-medium">No Price Watch connection yet.</p>
          <button type="button" className={`${buttonStyles.primary} mt-4`} onClick={() => setIsFormOpen(true)}>
            Add connection
          </button>
        </div>
      ) : (
        <ConnectorCard connector={connector} onEdit={() => setIsFormOpen(true)} onChanged={reload} />
      )}
      <Sheet
        isOpen={isFormOpen}
        title={connector === null ? 'Add Price Watch' : 'Edit connection'}
        onClose={dismissForm}
      >
        <ConnectorForm connector={connector} onSaved={finishSave} />
      </Sheet>
    </div>
  )
}
