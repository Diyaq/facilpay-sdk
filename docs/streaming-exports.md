# Streaming payment exports

Use `payments.exportStream()` to download large CSV exports without buffering the entire response in memory.

```js
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FacilPay } from '@facilpay/sdk';

const facilpay = new FacilPay({ secretKey: process.env.FACILPAY_SECRET_KEY });

const stream = await facilpay.payments.exportStream({ status: 'succeeded' });

// Pipe the Web ReadableStream to a file in Node.js.
await pipeline(Readable.fromWeb(stream), createWriteStream('payments.csv'));
```

Notes:

- The client timeout applies until response headers are received. Once streaming begins, the timeout is cleared so large downloads can complete.
- Pass `signal` to cancel the request/stream at any time.
- Non-2xx responses are read and thrown as `FacilPayAPIError` before a stream is returned.
