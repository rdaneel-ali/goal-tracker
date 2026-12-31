import { answerAsPriceWatch, readSampleBest } from '../src/dev-price-watch.ts'
import type { KeyReader, PriceWatchDeps } from '../src/price-watch-client.ts'

export const API_KEY = 'pw_testid_do-not-leak-this-secret'
export const BASE_URL = 'https://prices.example.com/pw'
export const KEY_PARAMETER = '/goal-tracker/connectors/price-watch-key'

export const SAMPLE_BEST = readSampleBest()

export type Answer = (url: string, init: RequestInit) => Response | Promise<Response>

// A Price Watch that knows one watch, the shared sample. A test replaces `answer` to make it misbehave.
export function createFakePriceWatch() {
  const answerNormally: Answer = (url) => answerAsPriceWatch(url, SAMPLE_BEST)
  const requests: { url: string; init: RequestInit }[] = []
  const keyReads: string[] = []
  const behavior: { answer: Answer; readKey: KeyReader } = {
    answer: answerNormally,
    readKey: () => Promise.resolve(API_KEY),
  }
  const deps: PriceWatchDeps = {
    fetch: (url, init) => {
      requests.push({ url, init })
      // Wrapped so an answer that throws rejects, as fetch would.
      return new Promise((resolve) => {
        resolve(behavior.answer(url, init))
      })
    },
    readKey: (parameterName, signal) => {
      keyReads.push(parameterName)
      return behavior.readKey(parameterName, signal)
    },
  }
  // Object.assign keeps `behavior` as the object the dependencies read, so reassigning its fields takes effect.
  return Object.assign(behavior, { answerNormally, requests, keyReads, deps })
}
