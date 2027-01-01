import type { Settings } from '@goal-tracker/shared/types'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createEditConflictError } from '../errors.ts'
import { insertSettings, replaceSettings } from '../repository.ts'
import { parsePutSettings } from '../requests/settings.ts'
import { findUpdateTime } from '../update-time.ts'
import { needsWrite } from '../versions.ts'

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
  const { expected_updated_at: expectedUpdatedAt, timezone } = parsePutSettings(ctx.body)
  const saved = await ctx.deps.repo.getSettings(ctx.userId)
  if (saved === null) {
    if (expectedUpdatedAt !== null) throw createEditConflictError()
    const settings = { ...buildSettings(ctx.userId, timezone), updated_at: ctx.now }
    await ctx.save([insertSettings(settings)])
    return { status: 200, body: settings }
  }
  // No saved version matches '', so for settings first saved elsewhere only a repeat passes.
  if (!needsWrite(saved, expectedUpdatedAt ?? '', { timezone })) return { status: 200, body: saved }
  const settings = { ...saved, timezone, updated_at: findUpdateTime(ctx.now, saved) }
  await ctx.save([replaceSettings(saved, settings)])
  return { status: 200, body: settings }
}
