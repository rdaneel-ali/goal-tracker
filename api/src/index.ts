import { createHandler } from './app.ts'
import { createAwsDeps } from './aws-deps.ts'

function readTableName(): string {
  const tableName = process.env['TABLE_NAME']
  if (tableName === undefined || tableName === '') throw new Error('TABLE_NAME is not set')
  return tableName
}

// Lambda entry point: index.handler
export const handler = createHandler({ ...createAwsDeps(readTableName()), clock: () => new Date() })
