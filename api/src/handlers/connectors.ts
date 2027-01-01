import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createConflictError, createInvalidInputError, createNotFoundError, createTryAgainError } from '../errors.ts'
import { applyChanges } from '../patch.ts'
import { createPriceWatchClient, PriceWatchError } from '../price-watch-client.ts'
import type { FailureKind } from '../price-watch-client.ts'
import { insertConnector, replaceConnector } from '../repository.ts'
import { parseCreateConnector, parseUpdateConnector } from '../requests/connectors.ts'
import { findUpdateTime } from '../update-time.ts'
import { hasSameDetails, needsWrite } from '../versions.ts'

const UNASKED_KINDS: readonly FailureKind[] = ['key_timeout', 'key_unavailable', 'out_of_time']

async function requireConnector(ctx: RequestContext): Promise<Connector> {
  const connector = await ctx.deps.repo.getConnector()
  if (connector === null) throw createNotFoundError('Connector not found.')
  return connector
}

export const listConnectors: RouteHandler = async (ctx) => {
  const connector = await ctx.deps.repo.getConnector()
  return { status: 200, body: connector === null ? [] : [connector] }
}

export const createConnector: RouteHandler = async (ctx) => {
  const request = parseCreateConnector(ctx.body)
  const saved = await ctx.deps.repo.getConnector()
  if (saved !== null) {
    if (hasSameDetails(saved, request, ['type', 'name', 'base_url', 'key_parameter', 'enabled'])) {
      return { status: 200, body: saved }
    }
    throw createConflictError('connector_exists', 'The connector already exists. Reload to see it, then edit it there.')
  }
  const connector: Connector = { ...request, connector_id: request.type, created_at: ctx.now, updated_at: ctx.now }
  await ctx.save([insertConnector(connector)])
  return { status: 201, body: connector }
}

export const updateConnector: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, ...changes } = parseUpdateConnector(ctx.body)
  const connector = await requireConnector(ctx)
  if (!needsWrite(connector, expectedUpdatedAt, changes)) return { status: 200, body: connector }
  const hasNewAddress = (changes.base_url ?? connector.base_url) !== connector.base_url
  // The key goes wherever base_url points, so sending it to a new address must be a deliberate choice.
  if (hasNewAddress && changes.key_parameter === undefined) {
    throw createInvalidInputError('Send key_parameter again when changing base_url')
  }
  const isRepointed = hasNewAddress || (changes.key_parameter ?? connector.key_parameter) !== connector.key_parameter
  const updatedConnector = applyChanges(connector, {
    ...changes,
    // An old test says nothing about a new address or key.
    ...(isRepointed ? { last_test_at: null, last_test_ok: null } : {}),
    updated_at: findUpdateTime(ctx.now, connector),
  })
  await ctx.save([replaceConnector(connector, updatedConnector)])
  return { status: 200, body: updatedConnector }
}

// Works while disabled, so a connector can be checked before it's switched on.
export const testConnector: RouteHandler = async (ctx) => {
  const connector = await requireConnector(ctx)
  let isAnswering = true
  try {
    await createPriceWatchClient(ctx, connector).fetchWatches()
  } catch (e) {
    // Already logged by the client. If Price Watch had no fair chance to answer, this isn't a failed test.
    if (e instanceof PriceWatchError && UNASKED_KINDS.includes(e.kind)) throw createTryAgainError()
    isAnswering = false
  }
  const testedConnector = {
    ...connector,
    last_test_at: ctx.now,
    last_test_ok: isAnswering,
    updated_at: findUpdateTime(ctx.now, connector),
  }
  await ctx.save([replaceConnector(connector, testedConnector)])
  return { status: 200, body: testedConnector }
}
