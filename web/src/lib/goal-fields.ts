import { parseDollarsToCents } from '@goal-tracker/shared/money'
import type { Cents, IsoDate, LinkedItem } from '@goal-tracker/shared/types'

// The goal form as typed.
export interface GoalFormText {
  name: string
  targetAmount: string
  targetDate: string
  itemLabel: string
  itemUrl: string
  watchId: string
}

export interface GoalFields {
  name: string
  target_amount: Cents
  target_date: IsoDate | null
  linked_item: LinkedItem | null
}

function buildLinkedItem(label: string, url: string, watchId: string): LinkedItem | null {
  if (label === '' && url === '' && watchId === '') return null
  return {
    ...(label === '' ? {} : { label }),
    ...(url === '' ? {} : { url }),
    ...(watchId === '' ? {} : { price_watch_id: watchId }),
  }
}

// Returns the fields to save, with null for each optional one left empty, or a message about what to fix.
export function readGoalFields(text: GoalFormText): GoalFields | string {
  const name = text.name.trim()
  const targetAmount = parseDollarsToCents(text.targetAmount.trim())
  const itemUrl = text.itemUrl.trim()
  if (name === '') return 'Give the goal a name.'
  if (targetAmount === null || targetAmount < 1) return 'Enter a target amount like 1999 or 1,999.00.'
  if (itemUrl !== '' && !/^https?:\/\/\S+$/i.test(itemUrl)) return 'The link must start with https:// or http://.'
  return {
    name,
    target_amount: targetAmount,
    target_date: text.targetDate === '' ? null : text.targetDate,
    linked_item: buildLinkedItem(text.itemLabel.trim(), itemUrl, text.watchId),
  }
}
