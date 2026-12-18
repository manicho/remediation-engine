/**
 * Output masking. Registered values are replaced verbatim; well-known token shapes are replaced by
 * pattern. Masking is applied to everything the engine prints, stores or reports.
 */
const MASK = '***';
const MIN_SECRET_LENGTH = 6;

const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g,
];

const SENSITIVE_ENV_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;

const registered = new Set<string>();

export function registerSecret(value: string | undefined): void {
  if (value !== undefined && value.length >= MIN_SECRET_LENGTH) registered.add(value);
}

/** Registers the values of every sensitive-looking environment variable. */
export function registerSecretsFromEnv(env: NodeJS.ProcessEnv): void {
  for (const [name, value] of Object.entries(env)) {
    if (SENSITIVE_ENV_NAME.test(name)) registerSecret(value);
  }
}

export function maskText(text: string): string {
  let out = text;
  for (const secret of registered) out = out.split(secret).join(MASK);
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
  return out;
}

/** Test helper. */
export function clearRegisteredSecrets(): void {
  registered.clear();
}
