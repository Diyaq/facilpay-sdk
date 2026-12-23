<p align="center">
  <img src="https://raw.githubusercontent.com/Facil-Pay/facilpay-frontend/main/app/branding/logo/horizontal/facilpay-horizontal-logo.png" alt="FacilPay" width="320" />
</p>

<h1 align="center">FacilPay SDK</h1>

<p align="center">
  Easily integrate crypto payments into your app.<br/>
  The official TypeScript/JavaScript SDK for the <a href="https://github.com/Facil-Pay/facilpay-api">FacilPay API</a> and the FacilPay <a href="https://github.com/Facil-Pay/facilpay-contracts">Soroban smart contracts</a> on Stellar.
</p>

<p align="center">
  <img alt="Status" src="https://img.shields.io/badge/status-pre--release-orange" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.x-3178c6" />
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D18-339933" />
</p>

> [!WARNING]
> The SDK is under active development and has not been published to npm yet. The API shown below is the target design and may change before `1.0.0`. See the [open issues](https://github.com/Facil-Pay/facilpay-sdk/issues) for the roadmap and to pick something to work on.

> [!NOTE]
> This README is kept in sync with the code in `src/`. Features that are documented but not yet implemented are explicitly marked **planned** and link to their tracking issue. If a sample below is not marked *planned*, it reflects the current exported surface.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Authentication](#authentication)
- [Configuration](#configuration)
- [Usage](#usage)
  - [Payments](#payments)
  - [Payment Links](#payment-links)
  - [Refunds](#refunds)
  - [Disputes](#disputes)
  - [Fees](#fees)
  - [Recurring Payments](#recurring-payments)
  - [Webhooks](#webhooks)
  - [Settlements, Rates & Currencies](#settlements-rates--currencies)
  - [On-chain Contracts (Soroban)](#on-chain-contracts-soroban)
- [Error Handling](#error-handling)
- [Idempotency & Retries](#idempotency--retries)
- [Pagination](#pagination)
- [Test Mode](#test-mode)
- [Going Live](#going-live)
- [Framework Integrations](#framework-integrations)
- [API Reference (OpenAPI)](#api-reference-openapi)
- [Project Structure](#project-structure)
- [Development](#development)
- [Contributing](#contributing)
- [Related Repositories](#related-repositories)
- [License](#license)

---

## Overview

FacilPay is a Stellar-based payment gateway that lets merchants accept crypto payments and settle in stablecoins (USDC). The platform has three parts:

| Layer       | Repository                                                            | Stack                      |
| ----------- | --------------------------------------------------------------------- | -------------------------- |
| Contracts   | [facilpay-contracts](https://github.com/Facil-Pay/facilpay-contracts) | Rust, Soroban (Stellar)    |
| Backend API | [facilpay-api](https://github.com/Facil-Pay/facilpay-api)             | NestJS, PostgreSQL, BullMQ |
| Dashboard   | [facilpay-frontend](https://github.com/Facil-Pay/facilpay-frontend)   | Next.js, React, Tailwind   |
| **SDK**     | **facilpay-sdk** (this repo)                                          | **TypeScript**             |

The SDK wraps all of this in one typed client, so you don't have to write HTTP calls, sign webhooks or build Soroban transactions yourself.

```text
┌──────────────────┐        HTTPS (/v1)         ┌──────────────────┐     Soroban RPC     ┌──────────────────────┐
│   Your app       │ ─────────────────────────▶ │  facilpay-api    │ ──────────────────▶ │  payment / escrow /  │
│  + facilpay-sdk  │ ◀───── signed webhooks ─── │  (NestJS)        │                     │  refund / admin      │
└──────────────────┘                            └──────────────────┘                     └──────────────────────┘
         │                                                                                          ▲
         └────────────────────────── optional direct contract calls (@facilpay/sdk/contracts) ──────┘
```

## Features

- **Typed REST client** for the public `/v1` resources that are currently wired up in `src/`: payments (including refunds), payment links, disputes, merchant fees, recurring payments, settlements, currencies, webhooks, API keys and Stellar balances.
- **API key authentication** with `fp_test_…` / `fp_live_…` keys and automatic environment detection.
- **Automatic idempotency keys** on payment creation, so a retried request never charges twice.
- **Automatic retries with exponential backoff** for network errors, timeouts, `408`, `429` and `5xx` responses (configurable with `maxRetries`).
- **Auto-pagination**: list methods such as `paymentLinks.list()` can be iterated with `for await` across every page.
- **Webhook signature verification** (HMAC-SHA256, constant-time comparison) plus typed event payloads.
- **Typed errors** (`FacilPayAuthenticationError`, `FacilPayRateLimitError`, …) carrying the request ID.
- **Soroban contract bindings** for the `payment`, `escrow`, `refund` and `admin` contracts, including per-merchant volume limits, for apps that talk to the chain directly.
- **Runs anywhere**: Node.js 18+, Bun, Deno, edge runtimes and the browser (publishable-key features only). Uses native `fetch`.
- **Tree-shakeable ESM + CJS builds** with bundled type declarations.

**Planned** (not yet implemented — see the linked tracking issue):

- **Exchange rates** resource (`facilpay.rates`) — [#71](https://github.com/Facil-Pay/facilpay-sdk/issues/71).

## Installation

```bash
npm install @facilpay/sdk
# or
yarn add @facilpay/sdk
# or
pnpm add @facilpay/sdk
```

## Quick Start

```ts
import { FacilPay } from '@facilpay/sdk';

const facilpay = new FacilPay({
  apiKey: process.env.FACILPAY_API_KEY!, // fp_test_... or fp_live_...
});

// Create a payment
const payment = await facilpay.payments.create({
  amount: 49.99,
  currency: 'USD',
  description: 'Order #12345',
  payerEmail: 'customer@example.com',
  metadata: { orderId: 'order_12345' },
  expiresIn: 1800, // seconds
});

console.log(payment.id, payment.status); // "…", "PENDING"

// Get a QR code the customer can scan with a Stellar wallet
const qr = await facilpay.payments.getQrCode(payment.id);
```

## Authentication

Create API keys in the FacilPay dashboard or through `POST /v1/api-keys`. Keys come in two environments:

| Prefix     | Environment | Moves real funds |
| ---------- | ----------- | ---------------- |
| `fp_test_` | Testnet     | No               |
| `fp_live_` | Mainnet     | Yes              |

The SDK sends the key as `Authorization: ApiKey <key>`. Never ship a secret key to a browser or mobile app. Keep it on your server.

```ts
const facilpay = new FacilPay({ apiKey: process.env.FACILPAY_API_KEY! });
```

## Configuration

```ts
const facilpay = new FacilPay({
  apiKey: 'fp_test_...',
  baseUrl: 'https://api.facilpay.io', // override for self-hosted or local (http://localhost:3000)
  timeout: 30_000, // per-request timeout in ms
  maxRetries: 2, // automatic retries for failed requests (0 disables them)
  fetch: customFetch, // bring your own fetch implementation
  headers: { 'X-Correlation-Id': 'checkout-service' },
  logger: console, // optional debug logging (API keys are redacted)
});
```

| Option       | Type                     | Default                   | Description                                     |
| ------------ | ------------------------ | ------------------------- | ----------------------------------------------- |
| `apiKey`     | `string`                 | —                         | **Required.** Your `fp_test_` or `fp_live_` key |
| `baseUrl`    | `string`                 | `https://api.facilpay.io` | API origin. `/v1` is appended automatically     |
| `timeout`    | `number`                 | `30000`                   | Request timeout in milliseconds                 |
| `maxRetries` | `number`                 | `2`                       | Automatic retries for failed requests           |
| `fetch`      | `typeof fetch`           | `globalThis.fetch`        | Custom fetch implementation                     |
| `headers`    | `Record<string, string>` | `{}`                      | Extra headers sent with every request           |
| `logger`     | `Logger`                | `undefined`               | Receives request/response debug logs            |
| `retry`      | `RetryOptions`          | default policy            | Retry count, backoff delays and retry predicate |
| `maxRetries` | `number`                | `2`                       | Shorthand for `retry.maxRetries`                |

See [docs/configuration.md](docs/configuration.md) for the full reference, including environment variables, custom `fetch` for proxies and edge runtimes.

## Usage

### Payments

```ts
// Create (an Idempotency-Key is generated for you; pass your own to control retries)
const payment = await facilpay.payments.create({
  amount: 49.99,
  currency: 'USD',
  description: 'Order #12345',
  payerEmail: 'customer@example.com',
  metadata: { orderId: 'order_12345' },
  expiresIn: 1800,
});

// Retrieve a single payment
const fetched = await facilpay.payments.retrieve(payment.id);

// List payments (one page per call)
const { data, total } = await facilpay.payments.list({ status: 'COMPLETED', limit: 20 });

// Cancel a payment that has not settled yet
const cancelled = await facilpay.payments.cancel(payment.id);

// Get a QR code the customer can scan with a Stellar wallet
const qr = await facilpay.payments.getQrCode(payment.id);
```

Pass your metadata shape as a type argument to get strongly typed metadata back:

```ts
type OrderMetadata = { orderId: string; source: string };

const payment = await facilpay.payments.create<OrderMetadata>({
  amount: 49.99,
  currency: 'USD',
  metadata: { orderId: 'order_12345', source: 'store' },
});

payment.metadata?.orderId; // string | undefined
```

The same metadata generic is available on payment links, recurring payments,
and their webhook event types. Metadata defaults to `Record<string, string>`.

> [!NOTE]
> `payments.list` and `payments.retrieve` are **planned** and not yet exported by the SDK — see [#71](https://github.com/Facil-Pay/facilpay-sdk/issues/71). The `payments.create` and `payments.getQrCode` calls above reflect the current surface.

### Amount Helpers

Use decimal strings for exact conversions; USDC and XLM use 7 decimal places,
while other currency codes use 2. Extra fractional digits round half away from
zero.

```ts
import { formatAmount, fromMinorUnits, toMinorUnits } from '@facilpay/sdk';

const minor = toMinorUnits('0.1', 'USD') + toMinorUnits('0.2', 'USD'); // 30n
const decimal = fromMinorUnits(minor, 'USD'); // '0.30'
const formatted = formatAmount(decimal, 'USD', 'en-US'); // '$0.30'
```

### Payment Links

```ts
const link = await facilpay.paymentLinks.create({
  amount: 49.99,
  currency: 'USD',
  description: 'Order #12345',
});

console.log(link.url);
```

### Refunds

Refunds are issued from the payment. Omit `amount` to refund the full remaining balance.

```ts
// Partial refund
const refund = await facilpay.payments.refund(payment.id, {
  amount: 10,
  reason: 'Customer request',
});

// Full refund
await facilpay.payments.refund(payment.id);
```

### Disputes

```ts
const dispute = await facilpay.disputes.retrieve(disputeId);
```

### Fees

```ts
const fees = await facilpay.fees.retrieve();
```

### Recurring Payments

```ts
const subscription = await facilpay.recurringPayments.create({
  customerId: 'cus_123',
  amount: 9.99,
  currency: 'USD',
  interval: 'monthly', // 'daily' | 'weekly' | 'monthly' | 'yearly'
});

await facilpay.recurringPayments.pause(subscription.id);
await facilpay.recurringPayments.resume(subscription.id);
await facilpay.recurringPayments.cancel(subscription.id);
```

### Webhooks

Verify the raw request body against the `X-FacilPay-Signature` header before trusting an event. Both helpers throw `FacilPaySignatureVerificationError` when the signature is missing or does not match.

```ts
import { constructEvent, verifySignature, type FacilPayEvent } from '@facilpay/sdk';

const signature = req.headers['x-facilpay-signature'] as string;

// Verify and parse in one step (Node.js and edge runtimes)
const event = await constructEvent<FacilPayEvent>(
  rawBody,
  signature,
  process.env.FACILPAY_WEBHOOK_SECRET!,
);

// Or only verify (Node.js): returns true, or throws
verifySignature(rawBody, signature, process.env.FACILPAY_WEBHOOK_SECRET!);
```

See [docs/webhooks.md](docs/webhooks.md) for framework setups, secret rotation and duplicate deliveries.

### Settlements, Rates & Currencies

```ts
// Settlements: iterate every settlement across all pages
for await (const settlement of facilpay.settlements.list({ status: 'PAID' })) {
  console.log(settlement.id, settlement.amount, settlement.currency);
}
const settlement = await facilpay.settlements.retrieve('stl_123');

// Supported currencies
const currencies = await facilpay.currencies.list();
```

> [!NOTE]
> The `rates` resource is **planned** and not yet implemented in `src/` — see [#71](https://github.com/Facil-Pay/facilpay-sdk/issues/71).

### On-chain Contracts (Soroban)

Requires the `@stellar/stellar-sdk` peer dependency.

```ts
import { PaymentContract } from '@facilpay/sdk/contracts';

const contract = new PaymentContract({
  contractId: 'C...', // deployed payment contract id
  network: 'testnet', // 'mainnet' | 'testnet' | 'futurenet' | 'local'
  rpcUrl: 'https://soroban-testnet.stellar.org',
});

// Unsigned transaction for the customer's wallet to sign
const tx = await contract.createPayment({
  customer: 'G...',
  merchant: 'G...',
  token: 'C...',
  amount: 100_0000000n, // i128, 7 decimals
});
```

`EscrowContract` and `RefundContract` are exported from the same entry point. See [docs/contracts.md](docs/contracts.md).

## Error Handling

```ts
import {
  FacilPayAPIError,
  FacilPayConnectionError,
  FacilPayValidationError,
} from '@facilpay/sdk';

try {
  await facilpay.payments.create({ amount: 49.99, currency: 'USD' });
} catch (err) {
  if (err instanceof FacilPayValidationError) {
    // invalid parameters, rejected before any request was sent
  } else if (err instanceof FacilPayAPIError) {
    // the API answered with a non-2xx status
    if (err.status === 401) {
      // bad or missing API key
    } else if (err.status === 429) {
      // rate limited (already retried up to maxRetries)
    }
    console.error(err.status, err.requestId);
  } else if (err instanceof FacilPayConnectionError) {
    // network failure or timeout (already retried up to maxRetries)
  }
}
```

## Response Metadata

Use `.withResponse()` to read the HTTP response alongside the usual response
body. `rateLimit` contains the numeric `X-RateLimit-*` headers when provided.

```ts
const { data: payment, response } = await facilpay.payments
  .create({ amount: 49.99, currency: 'USD' })
  .withResponse();

console.log(payment.id, response.rateLimit?.remaining);
```

The client-level `onResponse` hook observes every HTTP response, including
429 responses that are retried. It can also be set in per-request options.

```ts
import { FacilPay } from '@facilpay/sdk';

const client = new FacilPay({
  apiKey: process.env.FACILPAY_API_KEY,
  onResponse(response) {
    if (response.rateLimit) {
      console.log('Requests remaining:', response.rateLimit.remaining);
    }
  },
});
```

For a final 429 response, `FacilPayRateLimitError` exposes `retryAfter`
(seconds, when provided by `Retry-After`) and `rateLimit`.

## Idempotency & Retries

Payment creation automatically sends an `Idempotency-Key` header. Pass your own to control retries:

```ts
await facilpay.payments.create(
  { amount: 49.99, currency: 'USD' },
  { idempotencyKey: 'order_12345' },
);
```

Configure retry count and delay bounds with the `retry` option. `maxRetries`
remains available as a shorthand.

```ts
import { FacilPay, FacilPayAPIError } from '@facilpay/sdk';

const client = new FacilPay({
  apiKey: process.env.FACILPAY_API_KEY,
  retry: {
    maxRetries: 5,
    baseDelay: 1_000,
    maxDelay: 30_000,
  },
});

await client.payments.create(
  { amount: 49.99, currency: 'USD' },
  {
    idempotencyKey: 'order_12345',
    retry: {
      retryOn: (error) => error instanceof FacilPayAPIError && error.status === 503,
    },
  },
);
```

## Pagination

`paymentLinks.list()`, `recurringPayments.list()`, `settlements.list()` and `disputes.list()` return a page that can also be iterated across every page:

```ts
// Iterate every item, fetching pages as needed
for await (const link of facilpay.paymentLinks.list({ limit: 50 })) {
  console.log(link.id);
}

// Or work page by page
const page = await facilpay.disputes.list({ status: 'OPENED' });
console.log(page.data, page.hasMore);
const next = page.nextPage(); // null on the last page

// Or collect items, with a required safety cap
const subscriptions = await facilpay.recurringPayments.list().toArray({ limit: 500 });
```

`payments.list()` returns a single page (`{ data, total, page, limit }`); pass `page` to fetch the next one.

## Test Mode

Use an `fp_test_` key to hit the Stellar testnet. No real funds move.

## Going Live

Before you switch to an `fp_live_` key, work through the [going-live checklist](docs/going-live.md). It covers live keys, webhooks, idempotency and retries, and Stellar mainnet setup.

## Framework Integrations

See [docs/](docs/) for framework-specific guides.

## Project Structure

```text
src/
  client.ts        # FacilPay client
  core/            # HTTP transport, retries, errors, pagination
  resources/       # REST resource wrappers
  webhooks/        # signature verification, event types, handler
  contracts/       # Soroban bindings (@facilpay/sdk/contracts)
  types/           # shared API types
  index.ts         # public exports
```

## API Reference (OpenAPI)

A machine-readable OpenAPI 3.1 specification of the FacilPay REST API lives at
[`docs/openapi.yaml`](docs/openapi.yaml). It documents every public endpoint,
its request/response schemas, authentication requirements, error responses
and representative examples.

Render it with any standard OpenAPI viewer:

```bash
# Redoc
npx @redocly/cli preview-docs docs/openapi.yaml
# Swagger UI
npx @redocly/cli preview-docs --use-swagger-ui docs/openapi.yaml
```

The spec is derived from this SDK's resource modules and types, which are the
authoritative reflection of API behavior.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/testing.md](docs/testing.md).

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Related Repositories

- [facilpay-api](https://github.com/Facil-Pay/facilpay-api)
- [facilpay-contracts](https://github.com/Facil-Pay/facilpay-contracts)
- [facilpay-frontend](https://github.com/Facil-Pay/facilpay-frontend)

## License

MIT
