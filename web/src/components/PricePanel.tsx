import type { PriceView } from '@goal-tracker/shared/api'
import { describeMissingPrice, listPriceNotes } from '../lib/price.ts'
import type { PriceNoteTone } from '../lib/price.ts'
import { useSettings } from '../settings-context.ts'
import { AffordBadge, Money, cardStyles } from './ui.tsx'

const NOTE_TONES: Record<PriceNoteTone, string> = {
  good: 'text-emerald-700 dark:text-emerald-400',
  neutral: 'text-stone-600 dark:text-stone-400',
  warning: 'text-amber-800 dark:text-amber-300',
}

export function PricePanel({ price }: { price: PriceView }) {
  const { timezone } = useSettings()
  const best = price.response?.best ?? null
  return (
    <section className={cardStyles} aria-labelledby="best-price">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="best-price" className="font-semibold">
          Best price
        </h2>
        {price.can_afford_now && <AffordBadge />}
      </div>
      {best === null ? (
        <p className="mt-2 text-stone-500 dark:text-stone-400">{describeMissingPrice(price)}</p>
      ) : (
        <>
          <Money cents={best.price} className="mt-2 block text-3xl font-bold" />
          <p className="mt-1 font-medium">
            {best.url === null ? (
              best.title
            ) : (
              <a
                href={best.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-700 hover:underline dark:text-brand-100"
              >
                {best.title} ↗
              </a>
            )}
          </p>
          <p className="text-sm text-stone-500 dark:text-stone-400">
            {best.source_name}
            {best.condition !== 'unknown' && ` · ${best.condition}`}
          </p>
          <ul className="mt-3 space-y-1 text-sm">
            {listPriceNotes(price, timezone).map((note) => (
              <li key={note.text} className={NOTE_TONES[note.tone]}>
                {note.text}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
