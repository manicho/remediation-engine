import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import common from '../../schemas/common.v1.schema.json' with { type: 'json' };
import analysis from '../../schemas/analysis.v1.schema.json' with { type: 'json' };
import candidates from '../../schemas/candidates.v1.schema.json' with { type: 'json' };
import config from '../../schemas/config.v1.schema.json' with { type: 'json' };
import dynamicResults from '../../schemas/dynamic-results.v1.schema.json' with { type: 'json' };
import proposals from '../../schemas/proposals.v1.schema.json' with { type: 'json' };
import remediationRun from '../../schemas/remediation-run.v1.schema.json' with { type: 'json' };
import remediationOutcome from '../../schemas/remediation-outcome.v1.schema.json' with { type: 'json' };
import remediationFixStates from '../../schemas/remediation-fix-states.v1.schema.json' with { type: 'json' };
import { EngineError } from './errors.ts';

const SCHEMAS = {
  analysis,
  candidates,
  config,
  'dynamic-results': dynamicResults,
  proposals,
  'remediation-run': remediationRun,
  'remediation-outcome': remediationOutcome,
  'remediation-fix-states': remediationFixStates,
} as const;

export type SchemaId = keyof typeof SCHEMAS;

const ajv = new Ajv2020({ strict: true, allErrors: true });
ajv.addSchema(common);
const compiled = new Map<SchemaId, ValidateFunction>();

function validator(id: SchemaId): ValidateFunction {
  let v = compiled.get(id);
  if (!v) {
    v = ajv.compile(SCHEMAS[id]);
    compiled.set(id, v);
  }
  return v;
}

/** Returns human-readable validation errors; empty when the data is valid. */
export function schemaErrors(id: SchemaId, data: unknown): string[] {
  const validate = validator(id);
  if (validate(data)) return [];
  return (validate.errors ?? []).map(
    (e) => `${e.instancePath === '' ? '(root)' : e.instancePath} ${e.message ?? 'is invalid'}`,
  );
}

/** Fail-closed validation of a cross-job artifact. */
export function assertSchema<T>(id: SchemaId, data: unknown): T {
  const errors = schemaErrors(id, data);
  if (errors.length > 0) {
    throw new EngineError(
      'ARTIFACT_SCHEMA_INVALID',
      `Document does not match the "${id}" schema: ${errors.slice(0, 5).join('; ')}`,
    );
  }
  return data as T;
}
