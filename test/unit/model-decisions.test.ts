import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../src/config/index.ts';
import { PRICE_TABLE } from '../../src/domain/index.ts';

/**
 * The default models only change with a recorded decision (ADR-022, ADR-038). Moving to a cheaper
 * model, or sending it more classes, needs an accepted ADR; moving to a more capable one does not.
 */
interface ModelDecision {
  date: string;
  setting: 'agent.model' | 'agent.routing.model' | 'agent.routing.classes';
  from: string | string[] | null;
  to: string | string[];
  adr?: string;
}

const DOCS = join(import.meta.dirname, '../../docs');
const { decisions } = JSON.parse(readFileSync(join(DOCS, 'model-decisions.json'), 'utf8')) as {
  decisions: ModelDecision[];
};
const of = (setting: ModelDecision['setting']) => decisions.filter((d) => d.setting === setting);

function isAcceptedAdr(id: string | undefined): boolean {
  const file = readdirSync(join(DOCS, 'adr')).find((f) => id && f.startsWith(`${id}-`));
  if (!file) return false;
  return /^- \*\*Estado:?\*\*:? Aceptada/m.test(readFileSync(join(DOCS, 'adr', file), 'utf8'));
}

/** Whether the change puts a cheaper model in front of cases a more capable one had. */
function goesDown(d: ModelDecision): boolean {
  if (d.setting === 'agent.routing.classes') {
    const before = d.from ?? [];
    return (d.to as string[]).some((k) => !before.includes(k));
  }
  if (d.from === null) return true;
  const price = (id: string | string[]) => PRICE_TABLE[id as string]?.output ?? 0;
  return price(d.to) < price(d.from);
}

describe('decisions about the default models', () => {
  it.each([
    ['agent.model', DEFAULT_CONFIG.agent.model],
    ['agent.routing.model', DEFAULT_CONFIG.agent.routing.model],
    ['agent.routing.classes', DEFAULT_CONFIG.agent.routing.classes],
  ] as const)('the default of %s is the last one decided', (setting, value) => {
    expect(of(setting).at(-1)?.to).toEqual(value);
  });

  it('every entry follows the one before it', () => {
    for (const setting of [
      'agent.model',
      'agent.routing.model',
      'agent.routing.classes',
    ] as const) {
      let current: ModelDecision['to'] | null = null;
      for (const d of of(setting)) {
        expect(d.from, `${setting} ${d.date}`).toEqual(current);
        current = d.to;
      }
    }
  });

  it('a cheaper model, or more classes for it, always has an accepted ADR', () => {
    const down = decisions.filter(goesDown);
    expect(down.length).toBeGreaterThan(0);
    expect(down.filter((d) => !isAcceptedAdr(d.adr))).toEqual([]);
  });

  it('routing stays off unless the adopter turns it on (ADR-035)', () => {
    expect(DEFAULT_CONFIG.agent.routing.enabled).toBe(false);
  });
});
