import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createConflictError, createNotFoundError } from '../errors.ts'
import { applyChanges } from '../patch.ts'
import { createPriceWatchClient } from '../price-watch-client.ts'
import { insertConnector, replaceConnector } from '../repository.ts'
import { parseCreateConnector, parseUpdateConnector } from '../requests/connectors.ts'
import { WriteConflictError } from '../store.ts'
import { findUpdateTime } from '../update-time.ts'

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
  const connector: Connector = { ...request, connector_id: request.type, created_at: ctx.now, updated_at: ctx.now }
  try {
    await ctx.deps.repo.commit([insertConnector(connector)])
  } catch (e) {
    if (e instanceof WriteConflictError) throw createConflictError('connector_exists', 'The connector already exists.')
    throw e
  }
  return { status: 201, body: connector }
}

export const updateConnector: RouteHandler = async (ctx) => {
  const changes = parseUpdateConnector(ctx.body)
  const connector = await requireConnector(ctx)
  const isRepointed =
    (changes.base_url ?? connector.base_url) !== connector.base_url ||
    (changes.key_parameter ?? connector.key_parameter) !== connector.key_parameter
  const updatedConnector = applyChanges(connector, {
    ...changes,
    // An old test says nothing about a new address or key.
    ...(isRepointed ? { last_test_at: null, last_test_ok: null } : {}),
    updated_at: findUpdateTime(ctx.now, connector),
  })
  await ctx.deps.repo.commit([replaceConnector(connector, updatedConnector)])
  return { status: 200, body: updatedConnector }
}

// Works while disabled, so a connector can be checked before it's switched on.
export const testConnector: RouteHandler = async (ctx) => {
  const connector = await requireConnector(ctx)
  let isAnswering = true
  try {
    await createPriceWatchClient(ctx, connector).fetchWatches()
  } catch {
    // Already logged by the client.
    isAnswering = false
  }
  const testedConnector = {
    ...connector,
    last_test_at: ctx.now,
    last_test_ok: isAnswering,
    updated_at: findUpdateTime(ctx.now, connector),
  }
  await ctx.deps.repo.commit([replaceConnector(connector, testedConnector)])
  return { status: 200, body: testedConnector }
}
