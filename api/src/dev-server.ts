import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { createHandler } from './app.ts'
import type { ApiEvent } from './app.ts'
import { createDevPriceWatch } from './dev-price-watch.ts'
import { seedDevData } from './dev-seed.ts'
import type { ApiCall } from './dev-seed.ts'
import { MemoryStore } from './memory-store.ts'
import { Repository } from './repository.ts'

// Local development only: an in-memory store, a stubbed admin sign-in, a stand-in
// Price Watch and sample data. Never bundled for Lambda.
const LOCAL_USER = 'local-user'
// A blank PORT counts as unset.
const port = Number(process.env['PORT'] || 3001)

// Set only while seeding, to give the sample data a history.
let seedMoment: Date | undefined

const handleEvent = createHandler({
  repo: new Repository(new MemoryStore()),
  clock: () => seedMoment ?? new Date(),
  newId: () => randomUUID(),
  priceWatch: createDevPriceWatch(),
})

function buildEvent(method: string, path: string, body: string | undefined): ApiEvent {
  const claims = { sub: LOCAL_USER, 'cognito:groups': ['admin'] }
  return { rawPath: path, body, requestContext: { http: { method }, authorizer: { jwt: { claims } } } }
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

await seedDevData(
  callSeedApi,
  (moment) => {
    seedMoment = moment
  },
  new Date(),
)
seedMoment = undefined

createServer((request, response) => {
  void readRequestBody(request)
    .then((body) => {
      const { pathname } = new URL(request.url ?? '/', 'http://localhost')
      return handleEvent(buildEvent(request.method ?? 'GET', pathname, body))
    })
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
  console.log(`Goal Tracker API (in-memory, signed in as ${LOCAL_USER}) on http://localhost:${port}`)
})
