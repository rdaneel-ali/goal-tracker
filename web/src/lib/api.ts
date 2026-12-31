import { ERROR_CODES, SAVE_UNKNOWN_MESSAGE } from '@goal-tracker/shared/api'
import type {
  ApiError,
  BucketDetail,
  BucketView,
  CancelGoalRequest,
  CompleteGoalRequest,
  ConnectGoalRequest,
  CreateBucketRequest,
  CreateConnectorRequest,
  CreateEntryRequest,
  CreateGoalRequest,
  ErrorCode,
  GoalDetail,
  GoalView,
  UpdateBucketRequest,
  UpdateConnectorRequest,
  UpdateEntryRequest,
  UpdateGoalRequest,
  WatchesResponse,
} from '@goal-tracker/shared/api'
import type { Connector, Entry, Settings } from '@goal-tracker/shared/types'

// Longer than API Gateway waits for the API, so giving up here means no answer is coming.
const ANSWER_TIMEOUT_MS = 35_000

const LOAD_FAILED_MESSAGE = "This couldn't be loaded. Check your connection and try again."

export class ApiRequestError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.code = code
  }
}

function isApiError(body: unknown): body is ApiError {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false
  const { error } = body
  if (typeof error !== 'object' || error === null || !('code' in error) || !('message' in error)) return false
  return ERROR_CODES.some((code) => code === error.code) && typeof error.message === 'string'
}

// For when the API itself didn't answer: offline, a timeout, or an error page from something in between. A save may
// still have reached it.
function createNoAnswerError(isLoad: boolean): ApiRequestError {
  return isLoad
    ? new ApiRequestError('internal', LOAD_FAILED_MESSAGE)
    : new ApiRequestError('save_unknown', SAVE_UNKNOWN_MESSAGE)
}

export async function sendRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isLoad = method === 'GET'
  let response: Response
  let payload: unknown
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    })
    if (response.status === 204) return undefined as T
    payload = await response.json()
  } catch {
    throw createNoAnswerError(isLoad)
  }
  if (response.ok) return payload as T
  if (isApiError(payload)) throw new ApiRequestError(payload.error.code, payload.error.message)
  throw createNoAnswerError(isLoad)
}

export const api = {
  getSettings: () => sendRequest<Settings>('GET', '/settings'),
  listGoals: () => sendRequest<GoalView[]>('GET', '/goals'),
  getGoal: (goalId: string) => sendRequest<GoalDetail>('GET', `/goals/${goalId}`),
  createGoal: (body: CreateGoalRequest) => sendRequest<GoalView>('POST', '/goals', body),
  updateGoal: (goalId: string, body: UpdateGoalRequest) => sendRequest<GoalView>('PATCH', `/goals/${goalId}`, body),
  connectGoal: (goalId: string, body: ConnectGoalRequest) =>
    sendRequest<GoalView>('POST', `/goals/${goalId}/connect`, body),
  completeGoal: (goalId: string, body: CompleteGoalRequest) =>
    sendRequest<GoalView>('POST', `/goals/${goalId}/complete`, body),
  cancelGoal: (goalId: string, body: CancelGoalRequest) =>
    sendRequest<GoalView>('POST', `/goals/${goalId}/cancel`, body),

  listBuckets: () => sendRequest<BucketView[]>('GET', '/buckets'),
  listFreeBuckets: async () =>
    (await sendRequest<BucketView[]>('GET', '/buckets')).filter((view) => view.active_goal === null),
  getBucket: (bucketId: string) => sendRequest<BucketDetail>('GET', `/buckets/${bucketId}`),
  createBucket: (body: CreateBucketRequest) => sendRequest<BucketView>('POST', '/buckets', body),
  updateBucket: (bucketId: string, body: UpdateBucketRequest) =>
    sendRequest<BucketDetail>('PATCH', `/buckets/${bucketId}`, body),

  createEntry: (bucketId: string, body: CreateEntryRequest) =>
    sendRequest<Entry>('POST', `/buckets/${bucketId}/entries`, body),
  updateEntry: (entry: Entry, body: UpdateEntryRequest) =>
    sendRequest<Entry>('PATCH', `/buckets/${entry.bucket_id}/entries/${entry.entry_id}`, body),
  deleteEntry: (entry: Entry) => {
    const query = new URLSearchParams({ expected_updated_at: entry.updated_at })
    return sendRequest<undefined>('DELETE', `/buckets/${entry.bucket_id}/entries/${entry.entry_id}?${query.toString()}`)
  },

  listWatches: async () => (await sendRequest<WatchesResponse>('GET', '/watches')).watches,
  listConnectors: () => sendRequest<Connector[]>('GET', '/connectors'),
  createConnector: (body: CreateConnectorRequest) => sendRequest<Connector>('POST', '/connectors', body),
  updateConnector: (connector: Connector, body: UpdateConnectorRequest) =>
    sendRequest<Connector>('PATCH', `/connectors/${connector.connector_id}`, body),
  testConnector: (connector: Connector) => sendRequest<Connector>('POST', `/connectors/${connector.connector_id}/test`),
}

export function describeError(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message
  return 'Something went wrong in the app. Reload the page and check what was saved.'
}
