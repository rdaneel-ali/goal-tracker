import { isWithdrawalOverBalance } from '@goal-tracker/shared/balance'
import type { Cents, EntryType } from '@goal-tracker/shared/types'

// Whether to warn while the user is still typing, when the amount may be empty, unreadable or zero.
export function shouldWarnOverBalance(type: EntryType, amount: Cents | null, balance: Cents): boolean {
  return type === 'withdrawal' && amount !== null && amount >= 1 && isWithdrawalOverBalance(amount, balance)
}
