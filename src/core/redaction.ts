const REDACTED = '[REDACTED]';
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const TOKEN_PATTERN = /\b(?:whsec_[A-Z0-9_-]+|fp_(?:live|test)_[A-Z0-9_-]+)\b/gi;
const SENSITIVE_KEY_PATTERN = /authorization|x-api-key|secret/i;

function redactString(value: string): string {
  return value.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]').replace(TOKEN_PATTERN, REDACTED);
}

export function redactForLog(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY_PATTERN.test(key)) return REDACTED;
  if (typeof value === 'string') return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redactForLog(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        redactForLog(childValue, childKey),
      ]),
    );
  }
  return value;
}
