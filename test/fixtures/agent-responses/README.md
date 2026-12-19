# Recorded Messages API responses

Fixtures of the contract tests (`test/unit/agents.test.ts`). They follow the response shape
documented for the Messages API and structured outputs. No credential or customer code is in them.

The `recorded-*.json` files are real responses captured by the live evaluation
(`test/live/eval-sqli.ts`), with the opaque thinking signature removed. The other files are
written by hand for outcomes a normal run does not produce (refusal, truncation, fallback).
