# Going-live checklist

Work through this list before you send real traffic with an `fp_live_` key.
Live keys move real funds on Stellar mainnet, so a missed step can cost money.
Each item links to the guide that covers it in detail.

## 1. API keys

- [ ] **Create a separate live key.** Live keys start with `fp_live_` and
      `facilpay.environment` reports `'live'`. Never reuse a test key's
      settings without reviewing them.
      → [Authentication](../README.md#authentication),
      [Test keys vs. live keys](testing.md#test-keys-vs-live-keys)
- [ ] **Give each key only the scopes it needs** (for example
      `payments:write` and `refunds:read`, set with `apiKeys.create({ scopes })`
      or `apiKeys.update(id, { scopes })`). A request outside a key's scopes
      fails with `403`.
      → [`ApiKeyScope`](../src/resources/api-keys.ts),
      [HTTP status mapping](errors.md#http-status-mapping)
- [ ] **Restrict each key to your server IPs** with `allowedIps`. Requests
      from other addresses fail with `403`.
      → [`CreateApiKeyParams`](../src/resources/api-keys.ts),
      [HTTP status mapping](errors.md#http-status-mapping)
- [ ] **Store keys in a secret manager**, not in source control or `.env`
      files that get committed. Load them through `FACILPAY_API_KEY` or the
      `apiKey` option, on the server only. Never ship a secret key to a browser
      or mobile app (the SDK warns when it sees a live key in a browser).
      → [`apiKey`](configuration.md#apikey),
      [Environment variables](configuration.md#environment-variables)
- [ ] **Plan key rotation.** Rotate with `apiKeys.rotate(id)`, deploy the new
      key, then confirm the old one has stopped receiving traffic with
      `apiKeys.usage(id)`. Revoke leaked or unused keys with
      `apiKeys.revoke(id)`.
      → [API keys resource](../src/resources/api-keys.ts)

## 2. Webhooks

- [ ] **Register a live HTTPS endpoint** and subscribe it only to the events
      you handle (`webhooks.create({ url, events })`). Store the returned
      `secret` in your secret manager.
      → [Webhooks](../README.md#webhooks),
      [Event types and payloads](webhooks.md#event-types-and-payloads)
- [ ] **Verify every signature** against the raw request body and the
      `X-FacilPay-Signature` header with `constructEvent` or `verifySignature`.
      Reject the request when verification throws. Do not parse the body as
      JSON before verifying it.
      → [Framework-specific setup](webhooks.md#framework-specific-setup)
- [ ] **Enforce a timestamp tolerance** to limit replays.
      → [Timestamp tolerance](webhooks.md#timestamp-tolerance)
- [ ] **Rotate webhook secrets without downtime** by passing both the new and
      the old secret while the change rolls out.
      → [Secret rotation](webhooks.md#secret-rotation)
- [ ] **Handle duplicate deliveries.** Store processed event IDs and skip
      events you have already handled, but still answer `200`.
      → [Replay protection](webhooks.md#replay-protection),
      [Idempotent event handling](webhooks.md#idempotent-event-handling)
- [ ] **Monitor failed deliveries** with `webhooks.listDeliveries(id)` and
      replay them with `webhooks.retryFailedDeliveries(id)`.
      → [Webhooks resource](../src/resources/webhooks.ts)

## 3. Requests: idempotency, timeouts, retries and logging

- [ ] **Send your own idempotency key on every write that moves money**,
      derived from your own data (for example the order ID), so a retry after a
      crash or timeout never charges twice. Reuse the same key when you retry.
      → [Idempotency & retries](../README.md#idempotency--retries),
      [What is safe to retry](errors.md#what-is-safe-to-retry)
- [ ] **Set a timeout** that fits your request path (default `30000` ms),
      globally or per call.
      → [`timeout`](configuration.md#timeout)
- [ ] **Review automatic retries.** The SDK retries network errors, timeouts,
      `408`, `429` and `5xx` up to `maxRetries` times (default `2`), and only
      retries writes that carry an idempotency key.
      → [`maxRetries`](configuration.md#maxretries),
      [HTTP status mapping](errors.md#http-status-mapping)
- [ ] **Log the request ID of every failed call** (`err.requestId` on
      `FacilPayAPIError`) and, optionally, pass a `correlationId` request option
      (sent as `X-Correlation-Id`) so you can trace a request end to end. Include the request ID in support
      tickets, never the API key or webhook secret.
      → [Request and correlation IDs](errors.md#request-and-correlation-ids),
      [`logger`](configuration.md#logger)

## 4. Stellar mainnet (direct contract calls)

Skip this section if you only use the REST API.

- [ ] **Point every contract binding at mainnet.** Pass `network: 'mainnet'`
      and a mainnet Soroban RPC `rpcUrl` explicitly. `EscrowContract` falls
      back to testnet when they are omitted.
      → [Network selection](contracts.md#network-selection),
      [Available networks](contracts.md#available-networks)
- [ ] **Use the mainnet contract IDs.** Payment, escrow and refund contracts
      have different IDs on mainnet and testnet.
      → [Getting contract IDs](contracts.md#getting-contract-ids)
- [ ] **Set up trustlines.** Customer and merchant accounts need a trustline
      for the token they pay or receive (for example USDC) before a payment can
      succeed.
      → [Missing trustline](contracts.md#missing-trustline)
- [ ] **Check amount precision.** Contract amounts are `bigint` values with 7
      decimals (`1_0000000n` is `1.0`).
      → [Amount precision](contracts.md#amount-precision)
- [ ] **Handle contract errors** by code (`FacilPayContractError.code`).
      → [Contract error codes](contracts.md#contract-error-codes)

## 5. Final check

- [ ] Run one small live payment end to end, from creation through the
      webhook to your fulfilment logic, then refund it with
      `payments.refund(id)`.
      → [Payments](../README.md#payments), [Refunds](../README.md#refunds)
