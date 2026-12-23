import { HttpClient, validateAppInfo, type HttpClientOptions } from './core/http';
import { FacilPayError } from './core/errors';
import { ApiKeysResource } from './resources/api-keys';
import { CurrenciesResource } from './resources/currencies';
import { DisputesResource } from './resources/disputes';
import { FeesResource } from './resources/fees';
import { PaymentLinksResource } from './resources/payment-links';
import { Payments } from './resources/payments';
import { RecurringPaymentsResource } from './resources/recurring-payments';
import { SettlementsResource } from './resources/settlements';
import { Stellar } from './resources/stellar';
import { WebhooksResource } from './resources/webhooks';

export type FacilPayEnvironment = 'test' | 'live';

export interface AppInfo {
  name: string;
  version?: string;
  url?: string;
}

export interface FacilPayOptions extends HttpClientOptions {
  apiKey?: string;
  /**
   * Base URL for hosted payment-link checkout pages, used by
   * `paymentLinks.checkoutUrl()`. Defaults to `''` (relative links).
   */
  checkoutBaseUrl?: string;
  /** Identifies a plugin/integration built on top of the SDK. */
  appInfo?: AppInfo;
}

/**
 * Per-client overrides accepted by `facilpay.withOptions()`. Only the
 * listed fields are overridable; everything else is inherited from the
 * parent client.
 */
export interface FacilPayOverrideOptions {
  timeout?: number;
  maxRetries?: number;
  retry?: RetryOptions;
  onResponse?: OnResponse;
  apiKey?: string;
  headers?: Record<string, string>;
  appInfo?: AppInfo;
}

const TEST_KEY_PREFIX = 'fp_test_';
const LIVE_KEY_PREFIX = 'fp_live_';

function isApiKeyProvider(value: unknown): value is ApiKeyProvider {
  return typeof value === 'function';
}

function resolveStaticApiKey(options: FacilPayOptions): string | ApiKeyProvider {
  const provided = options.apiKey;
  if (typeof provided === 'string' && provided !== '') {
    return provided;
  }
  if (isApiKeyProvider(provided)) {
    return provided;
  }
  if (typeof process !== 'undefined' && process.env) {
    const fromEnv = process.env.FACILPAY_API_KEY;
    if (fromEnv) {
      return fromEnv;
    }
  }
  throw new FacilPayError(
    'Missing API key. Provide `apiKey` in the FacilPay constructor options or set the FACILPAY_API_KEY environment variable.',
  );
}

export function detectEnvironment(apiKey: string): FacilPayEnvironment {
  if (apiKey.startsWith(TEST_KEY_PREFIX)) {
    return 'test';
  }
  if (apiKey.startsWith(LIVE_KEY_PREFIX)) {
    return 'live';
  }
  throw new FacilPayError(
    'Invalid API key. Expected a key starting with "fp_test_" or "fp_live_".',
  );
}

function validateOptions(options: FacilPayOptions): void {
  const { timeout, baseUrl } = options;

  if (timeout !== undefined) {
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
      throw new FacilPayError(
        `Invalid \`timeout\` option: expected a positive number of milliseconds, received ${String(timeout)}.`,
      );
    }
  }

  validateRetryOptions(options.maxRetries, options.retry);

  if (totalTimeout !== undefined) {
    if (typeof totalTimeout !== 'number' || !Number.isFinite(totalTimeout) || totalTimeout <= 0) {
      throw new FacilPayError(
        `Invalid \`totalTimeout\` option: expected a positive number of milliseconds, received ${String(totalTimeout)}.`,
      );
    }
  }

  if (options.maxConcurrency !== undefined) {
    const { maxConcurrency } = options;
    if (
      typeof maxConcurrency !== 'number' ||
      !Number.isInteger(maxConcurrency) ||
      maxConcurrency < 1
    ) {
      throw new FacilPayError(
        `Invalid \`maxConcurrency\` option: expected a positive integer, received ${String(maxConcurrency)}.`,
      );
    }
  }

  if (baseUrl !== undefined) {
    let protocol: string | undefined;
    try {
      protocol = new URL(baseUrl).protocol;
    } catch {
      protocol = undefined;
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new FacilPayError(
        `Invalid \`baseUrl\` option: expected an absolute http(s) URL such as "https://api.facilpay.io", received "${String(baseUrl)}".`,
      );
    }
  }

  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw new FacilPayError('Invalid `fetch` option: expected a fetch-compatible function.');
  }

  if (options.fetch === undefined && typeof globalThis.fetch !== 'function') {
    throw new FacilPayError(
      'No `fetch` implementation found. This runtime does not provide a global `fetch`; pass one via the `fetch` option (e.g. `new FacilPay({ fetch: nodeFetch })`) or upgrade to Node.js 18+.',
    );
  }

  if (options.appInfo !== undefined) {
    validateAppInfo(options.appInfo);
  }
}

export class FacilPay {
  readonly http: HttpClient;
  readonly payments: Payments;
  readonly paymentLinks: PaymentLinksResource;
  readonly currencies: CurrenciesResource;
  readonly disputes: DisputesResource;
  readonly fees: FeesResource;
  readonly recurringPayments: RecurringPaymentsResource;
  readonly settlements: SettlementsResource;
  readonly webhooks: WebhooksResource;
  readonly apiKeys: ApiKeysResource;
  readonly stellar: Stellar;
  environment: FacilPayEnvironment;
  isTestMode: boolean;

  #apiKey: string | ApiKeyProvider;
  #liveWarningLogged = false;
  #options: FacilPayOptions;

  constructor(options: FacilPayOptions = {}) {
    validateOptions(options);
    const resolved = resolveStaticApiKey(options);
    const isProvider = isApiKeyProvider(resolved);

    this.#apiKey = resolved;
    this.#options = { ...options };

    // For function providers, environment is deferred until the first resolved
    // key; default to 'test' until then (documented).
    const environment: FacilPayEnvironment = isProvider ? 'test' : detectEnvironment(resolved);
    this.environment = environment;
    this.isTestMode = environment === 'test';

    if (!isProvider && environment === 'live' && typeof window !== 'undefined') {
      this.#warnLiveKeyInBrowser();
    }

    // The raw apiKey must not reach HttpClient: it would set its own
    // Authorization header and overwrite the `ApiKey` scheme below.
    // Auth is set here, in exactly one place.
    const httpOptions: HttpClientOptions = { ...(options as unknown as HttpClientOptions) };
    delete (httpOptions as any).apiKey;

    const onResolvedKey = (key: string): void => {
      const env = detectEnvironment(key);
      this.environment = env;
      this.isTestMode = env === 'test';
      if (env === 'live' && typeof window !== 'undefined') {
        this.#warnLiveKeyInBrowser();
      }
    };

    this.http = new HttpClient({
      ...httpOptions,
      ...(isProvider
        ? { apiKeyProvider: resolved as ApiKeyProvider, onApiKeyResolved: onResolvedKey }
        : { headers: { ...httpOptions.headers, Authorization: `ApiKey ${resolved as string}` } }),
    });

    this.payments = new Payments(this.http);
    this.paymentLinks = new PaymentLinksResource(this.http, options.checkoutBaseUrl);
    this.currencies = new CurrenciesResource(this.http);
    this.disputes = new DisputesResource(this.http);
    this.fees = new FeesResource(this.http);
    this.recurringPayments = new RecurringPaymentsResource(this.http);
    this.settlements = new SettlementsResource(this.http);
    this.webhooks = new WebhooksResource(this.http);
    this.apiKeys = new ApiKeysResource(this.http);
    this.stellar = new Stellar(this.http);
  }

  /**
   * Returns a new lightweight client that shares this client's `fetch` and
   * configuration, with the given per-client overrides applied. The original
   * client is never mutated. When `apiKey` changes, the environment is
   * re-detected from the new key.
   */
  withOptions(overrides: FacilPayOverrideOptions = {}): FacilPay {
    const nextOptions: FacilPayOptions = {
      ...this.#options,
      apiKey: this.#apiKey,
    };

    if (overrides.timeout !== undefined) {
      nextOptions.timeout = overrides.timeout;
    }
    if (overrides.retry !== undefined) {
      nextOptions.retry = { ...this.#options.retry, ...overrides.retry };
    }
    if (overrides.onResponse !== undefined) {
      nextOptions.onResponse = overrides.onResponse;
    }
    if (overrides.maxRetries !== undefined) {
      nextOptions.maxRetries = overrides.maxRetries;
      if (
        overrides.retry?.maxRetries === undefined &&
        nextOptions.retry?.maxRetries !== undefined
      ) {
        nextOptions.retry = { ...nextOptions.retry, maxRetries: overrides.maxRetries };
      }
    }
    if (overrides.totalTimeout !== undefined) {
      nextOptions.totalTimeout = overrides.totalTimeout;
    }
    if (overrides.apiKey !== undefined) {
      nextOptions.apiKey = overrides.apiKey;
    }
    if (overrides.headers !== undefined) {
      nextOptions.headers = {
        ...this.#options.headers,
        ...overrides.headers,
      };
    }
    if (overrides.appInfo !== undefined) {
      nextOptions.appInfo = overrides.appInfo;
    }

    return new FacilPay(nextOptions);
  }

  #warnLiveKeyInBrowser(): void {
    if (this.#liveWarningLogged) {
      return;
    }
    this.#liveWarningLogged = true;
    console.warn(
      '[facilpay] A live API key (fp_live_) is being used in a browser environment. Live keys should only be used from trusted server-side code.',
    );
  }

  request<T>(options: RequestOptions): ResponsePromise<T> {
    return this.http.requestData<T>(options);
  }

  toString(): string {
    return `FacilPay { environment: '${this.environment}' }`;
  }

  /** Prevents `util.inspect` from leaking the key or auth headers. */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return this.toString();
  }

  toJSON(): { environment: FacilPayEnvironment; isTestMode: boolean } {
    return { environment: this.environment, isTestMode: this.isTestMode };
  }
}
