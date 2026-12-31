import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { createHandler } from './app.ts'
import type { ApiEvent } from './app.ts'
import { createAwsDeps } from './aws-deps.ts'
import { isFromThisMachine } from './dev-access.ts'
import { createDevPriceWatch } from './dev-price-watch.ts'
import { seedDevData } from './dev-seed.ts'
import type { ApiCall } from './dev-seed.ts'
import { MemoryStore } from './memory-store.ts'
import { Repository } from './repository.ts'

// Local development only, with a stubbed admin sign-in. Never bundled for Lambda.
// With TABLE_NAME set (in api/.env), it uses the real table and the real Price Watch, and what you save stays.
// Without it, an in-memory store, a stand-in Price Watch and sample data, all gone when it stops.
const LOCAL_USER = 'local-user'
// A blank PORT counts as unset.
const tableName = process.env['TABLE_NAME'] || undefined
const port = Number(process.env['PORT'] || 3001)

// Set only while seeding, to give the sample data a history.
let seedMoment: Date | undefined

const handleEvent = createHandler({
  ...(tableName === undefined
    ? { repo: new Repository(new MemoryStore()), priceWatch: createDevPriceWatch() }
    : createAwsDeps(tableName)),
  clock: () => seedMoment ?? new Date(),
})

function buildEvent(method: string, url: string, body: string | undefined): ApiEvent {
  const { pathname, searchParams } = new URL(url, 'http://localhost')
  const claims = { sub: LOCAL_USER, 'cognito:groups': ['admin'] }
  return {
    rawPath: pathname,
    queryStringParameters: Object.fromEntries(searchParams),
    body,
    requestContext: { http: { method }, authorizer: { jwt: { claims } } },
  }
}

async function readRequestBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return chunks.length === 0 ? undefined : Buffer.concat(chunks).toString('utf8')
}

const callSeedApi: ApiCall = async (method, path, body) => {
  const text = body === undefined ? undefined : JSON.stringify(body)
  const response = await handleEvent(buildEvent(method, path, text))
  if (response.statusCode >= 300) {
    throw new Error(`Seed ${method} ${path} failed: ${response.body ?? response.statusCode}`)
  }
  return response.body === undefined ? undefined : (JSON.parse(response.body) as unknown)
}

if (tableName === undefined) {
  await seedDevData(
    callSeedApi,
    (moment) => {
      seedMoment = moment
    },
    new Date(),
  )
  seedMoment = undefined
}

createServer((request, response) => {
  if (!isFromThisMachine(request.headers)) {
    response.writeHead(403)
    response.end()
    return
  }
  void readRequestBody(request)
    .then((body) => handleEvent(buildEvent(request.method ?? 'GET', request.url ?? '/', body)))
    .then((result) => {
      response.writeHead(result.statusCode, result.headers)
      response.end(result.body)
    })
    .catch((e: unknown) => {
      console.error('Dev server error', e instanceof Error ? e.message : 'unknown')
      response.writeHead(500)
      response.end()
    })
}).listen(port, 'localhost', () => {
  const storage = tableName === undefined ? 'in-memory sample data' : `DynamoDB table ${tableName}`
  console.log(`Goal Tracker API (${storage}, signed in as ${LOCAL_USER}) on http://localhost:${port}`)
})
