import type { Settings } from '@goal-tracker/shared/types'
import type { RequestContext, RouteHandler } from '../context.ts'
import { parsePutSettings } from '../requests/settings.ts'

export const DEFAULT_TIME_ZONE = 'America/Los_Angeles'

function buildSettings(userId: string, timezone: string): Settings {
  return { user_id: userId, timezone, currency: 'USD' }
}

// There's no setup step: a user who never saved settings gets the defaults.
export async function loadSettings(ctx: RequestContext): Promise<Settings> {
  return (await ctx.deps.repo.getSettings(ctx.userId)) ?? buildSettings(ctx.userId, DEFAULT_TIME_ZONE)
}

export const getSettings: RouteHandler = async (ctx) => {
  return { status: 200, body: await loadSettings(ctx) }
}

export const putSettings: RouteHandler = async (ctx) => {
  const { timezone } = parsePutSettings(ctx.body)
  const settings = buildSettings(ctx.userId, timezone)
  await ctx.deps.repo.putSettings(settings)
  return { status: 200, body: settings }
}
