/**
 * Cross-cutting utilities without domain knowledge (masking logger, typed errors, clock, hashing).
 *
 * Public API of the `shared` module. Other modules must import from this file only.
 */
export const MODULE_NAME = 'shared' as const;
