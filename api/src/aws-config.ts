// For every AWS client. The SDK waits forever by default, so a call that hangs would use up the Lambda's
// 25 seconds. These calls normally take milliseconds; two retries cover a lost connection or
// a busy moment.
export const AWS_CLIENT_CONFIG = {
  maxAttempts: 3,
  requestHandler: {
    connectionTimeout: 1000,
    requestTimeout: 1000, // until the answer starts
    socketTimeout: 1000, // when it stalls after that
    // Without this the SDK only logs a warning and keeps waiting.
    throwOnRequestTimeout: true,
  },
}
