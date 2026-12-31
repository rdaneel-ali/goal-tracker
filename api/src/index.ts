import { randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { SSMClient } from '@aws-sdk/client-ssm'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { createHandler } from './app.ts'
import { AWS_CLIENT_CONFIG } from './aws-config.ts'
import { DynamoStore } from './dynamo-store.ts'
import { createSsmKeyReader } from './price-watch-client.ts'
import { Repository } from './repository.ts'

function readTableName(): string {
  const tableName = process.env['TABLE_NAME']
  if (tableName === undefined || tableName === '') throw new Error('TABLE_NAME is not set')
  return tableName
}

const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient(AWS_CLIENT_CONFIG))

// Lambda entry point: index.handler
export const handler = createHandler({
  repo: new Repository(new DynamoStore(documentClient, readTableName())),
  clock: () => new Date(),
  newId: () => randomUUID(),
  priceWatch: { fetch, readKey: createSsmKeyReader(new SSMClient(AWS_CLIENT_CONFIG)) },
})
