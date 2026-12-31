import type { BucketView } from '@goal-tracker/shared/api'
import { formatCents } from '@goal-tracker/shared/money'
import { inputStyles } from './ui.tsx'

interface BucketSelectProps {
  buckets: readonly BucketView[]
  emptyLabel: string
  bucketId: string // '' for none
  onChange: (bucketId: string) => void
}

export function BucketSelect({ buckets, emptyLabel, bucketId, onChange }: BucketSelectProps) {
  // A goal brought back after an unconfirmed save may already hold its bucket, which then isn't listed as free.
  const isPickMissing = bucketId !== '' && !buckets.some(({ bucket }) => bucket.bucket_id === bucketId)
  return (
    <select className={inputStyles} value={bucketId} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {isPickMissing && <option value={bucketId}>The bucket you picked</option>}
      {buckets.map(({ bucket, balance }) => (
        <option key={bucket.bucket_id} value={bucket.bucket_id}>
          {bucket.name} ({formatCents(balance)})
        </option>
      ))}
    </select>
  )
}
