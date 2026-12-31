import type { RouteHandler } from './context.ts'
import { createBucket, getBucket, listBuckets, updateBucket } from './handlers/buckets.ts'
import { createConnector, listConnectors, testConnector, updateConnector } from './handlers/connectors.ts'
import { createEntry, deleteEntry, updateEntry } from './handlers/entries.ts'
import { cancelGoal, completeGoal, connectGoal, createGoal, getGoal, listGoals, updateGoal } from './handlers/goals.ts'
import { getSettings, putSettings } from './handlers/settings.ts'
import { listListings, listWatches } from './handlers/watches.ts'

interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  pattern: string
  handler: RouteHandler
  isAdminOnly?: true
}

// Paths keep the /api prefix: CloudFront forwards them to API Gateway unchanged.
export const ROUTES: readonly Route[] = [
  { method: 'GET', pattern: '/api/settings', handler: getSettings },
  { method: 'PUT', pattern: '/api/settings', handler: putSettings },
  { method: 'GET', pattern: '/api/buckets', handler: listBuckets },
  { method: 'POST', pattern: '/api/buckets', handler: createBucket },
  { method: 'GET', pattern: '/api/buckets/:bucket_id', handler: getBucket },
  { method: 'PATCH', pattern: '/api/buckets/:bucket_id', handler: updateBucket },
  { method: 'POST', pattern: '/api/buckets/:bucket_id/entries', handler: createEntry },
  { method: 'PATCH', pattern: '/api/buckets/:bucket_id/entries/:entry_id', handler: updateEntry },
  { method: 'DELETE', pattern: '/api/buckets/:bucket_id/entries/:entry_id', handler: deleteEntry },
  { method: 'GET', pattern: '/api/goals', handler: listGoals },
  { method: 'POST', pattern: '/api/goals', handler: createGoal },
  { method: 'GET', pattern: '/api/goals/:goal_id', handler: getGoal },
  { method: 'PATCH', pattern: '/api/goals/:goal_id', handler: updateGoal },
  { method: 'POST', pattern: '/api/goals/:goal_id/connect', handler: connectGoal },
  { method: 'POST', pattern: '/api/goals/:goal_id/complete', handler: completeGoal },
  { method: 'POST', pattern: '/api/goals/:goal_id/cancel', handler: cancelGoal },
  { method: 'GET', pattern: '/api/connectors', handler: listConnectors, isAdminOnly: true },
  { method: 'POST', pattern: '/api/connectors', handler: createConnector, isAdminOnly: true },
  { method: 'PATCH', pattern: '/api/connectors/:connector_id', handler: updateConnector, isAdminOnly: true },
  { method: 'POST', pattern: '/api/connectors/:connector_id/test', handler: testConnector, isAdminOnly: true },
  { method: 'GET', pattern: '/api/watches', handler: listWatches },
  { method: 'GET', pattern: '/api/watches/:watch_id/listings', handler: listListings },
]
