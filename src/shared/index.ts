/**
 * Cross-cutting utilities without domain knowledge (masking logger, typed errors, hashing, schemas).
 *
 * Public API of the `shared` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'shared' as const;

export { ENGINE_ERROR_CODES, EngineError, toErrorMessage } from './errors.ts';
export type { EngineErrorCode } from './errors.ts';
export { sha256Hex, stableStringify } from './hash.ts';
export { createLogger } from './logger.ts';
export type { Logger } from './logger.ts';
export {
  clearRegisteredSecrets,
  maskText,
  registerSecret,
  registerSecretsFromEnv,
} from './masking.ts';
export { assertSchema, schemaErrors } from './schemas.ts';
export { hasSecretLiteral } from './secret-literals.ts';
export type { SchemaId } from './schemas.ts';
export { sqliFeatures } from './sqli-features.ts';
export type { SqliFeatureFacts } from './sqli-features.ts';
export {
  affixedTemplate,
  arrayElements,
  callAt,
  enclosingLines,
  findCalls,
  hasFixedText,
  importsOf,
  isFunctionExpression,
  isStringOf,
  escapesForSql,
  lineOf,
  literalText,
  locateCall,
  methodOf,
  onlyCallDiffers,
  parseSource,
  printed,
  queryShape,
  syntaxError,
} from './js-ast.ts';
export type { CallExpression, Expression, QueryShape, SourceFile } from './js-ast.ts';
export { namesNoFiles } from './tsconfig.ts';
export { queryCalls, replacedCall } from './query-calls.ts';
export type { QueryCall } from './query-calls.ts';
