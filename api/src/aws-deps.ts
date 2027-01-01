import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { SSMClient } from '@aws-sdk/client-ssm'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { AWS_CLIENT_CONFIG } from './aws-config.ts'
import type { Deps } from './context.ts'
import { DynamoStore } from './dynamo-store.ts'
import { createSsmKeyReader } from './price-watch-client.ts'
import { Repository } from './repository.ts'

// The real table, connector keys and Price Watch. Credentials and region come from the environment.
export function createAwsDeps(tableName: string): Omit<Deps, 'clock'> {
  const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient(AWS_CLIENT_CONFIG))
  return {
    repo: new Repository(new DynamoStore(documentClient, tableName)),
    priceWatch: { fetch, readKey: createSsmKeyReader(new SSMClient(AWS_CLIENT_CONFIG)) },
  }
}
