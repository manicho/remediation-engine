/**
 * Needs real servers: `RE_PG_URL` and `RE_MYSQL_URL`. A missing server skips its cases, unless
 * `RE_REQUIRE_DB` is set, as in CI.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SQLI_CASES } from '../quality/sqli-cases.ts';
import type { SqliCase } from '../quality/sqli-cases.ts';
import { connect, load, observable } from './harness.ts';
import type { Client, Driver, Server } from './harness.ts';
import { SCENARIOS } from './scenarios.ts';
import type { Scenario } from './scenarios.ts';

const URLS: Record<Driver, string | undefined> = {
  pg: process.env['RE_PG_URL'],
  mysql2: process.env['RE_MYSQL_URL'],
  'mysql2-legacy': process.env['RE_MYSQL_URL'],
};
const DRIVERS: Driver[] = ['pg', 'mysql2', 'mysql2-legacy'];
const casesFor = (driver: Driver) =>
  SQLI_CASES.filter((c) => c.expected === 'proposed' && driver.startsWith(c.driver));

/** The corrected function: the call replaced by the reference answer. */
const fixedCode = (c: SqliCase): string => c.code.replace(c.call, () => c.fixed as string);

it('has a way to run every case that expects a fix', () => {
  const missing = SQLI_CASES.filter((c) => c.expected === 'proposed' && !SCENARIOS[c.id]);
  expect(missing.map((c) => c.id)).toEqual([]);
});

for (const driver of DRIVERS) {
  const url = URLS[driver];
  describe.skipIf(!url && !process.env['RE_REQUIRE_DB'])(`fixed queries on ${driver}`, () => {
    let server: Server;
    beforeAll(async () => {
      server = await connect(driver, url as string);
    });
    afterAll(async () => {
      await server.close();
    });

    async function run(
      c: SqliCase,
      code: string,
      args: readonly unknown[],
      client: Client = server.client,
    ) {
      const scenario = SCENARIOS[c.id] as Scenario;
      await server.reset();
      const fn = load(c, code, scenario.name, client) as never;
      let result: unknown;
      try {
        result = observable(await scenario.invoke(fn, args));
      } catch {
        result = 'error';
      }
      return { result, state: await server.snapshot() };
    }

    async function untouched(): Promise<string> {
      await server.reset();
      return server.snapshot();
    }

    /** Nothing was read and nothing changed. */
    const inert = async (out: { result: unknown; state: string }) => {
      expect(out.state).toBe(await untouched());
      expect(JSON.stringify(out.result)).not.toMatch(/ann|bob|chair|table|AB-1|VIP|2026-01|"id":/);
    };

    it.each(casesFor(driver).map((c) => [c.id, c] as const))(
      '%s behaves as before with ordinary input',
      async (_id, c) => {
        const scenario = SCENARIOS[c.id] as Scenario;
        const before = await run(c, c.code, scenario.benign);
        const after = await run(c, fixedCode(c), scenario.benign);
        expect(before.result).not.toBe('error');
        expect(after).toEqual(before);
      },
    );

    it.each(casesFor(driver).map((c) => [c.id, c] as const))(
      '%s is not widened by hostile input',
      async (_id, c) => {
        const scenario = SCENARIOS[c.id] as Scenario;
        const after = await run(c, fixedCode(c), scenario.hostile);
        await inert(after);
        // Otherwise the payload proves nothing.
        expect(await run(c, c.code, scenario.hostile)).not.toEqual(after);
      },
    );

    // ADR-051: the engine keeps the `;` that ends a query, so drivers must take it with parameters.
    it.each(casesFor(driver).map((c) => [c.id, c] as const))(
      '%s behaves the same with a final semicolon',
      async (_id, c) => {
        const { query, execute } = server.client;
        const ended: Client = {
          query: (sql, ...rest) => query.call(server.client, `${sql};\n`, ...rest),
          ...(execute && {
            execute: (sql, ...rest) => execute.call(server.client, `${sql};\n`, ...rest),
          }),
        };
        const scenario = SCENARIOS[c.id] as Scenario;
        for (const args of [scenario.benign, scenario.hostile]) {
          const plain = await run(c, fixedCode(c), args);
          expect(await run(c, fixedCode(c), args, ended)).toEqual(plain);
        }
      },
    );

    if (driver === 'mysql2-legacy') {
      // ADR-020: why V4 demands String(). Without it, the object becomes `name` = 1.
      it('is widened by an object argument when the value is not turned into text', async () => {
        const c = SQLI_CASES.find((x) => x.id === 'mysql-mixed-params') as SqliCase;
        const raw = fixedCode(c).replace('String(country)', 'country');
        const out = await run(c, raw, [{ country: 1 }, 'pro']);
        expect(JSON.stringify(out.result)).toContain('es');
      });
    }

    if (driver !== 'pg') {
      // A JSON body can carry an object where a string is expected.
      it.each(casesFor(driver).map((c) => [c.id, c] as const))(
        '%s is not widened by an object argument',
        async (_id, c) => {
          const scenario = SCENARIOS[c.id] as Scenario;
          const args = scenario.benign.map((a, i) => (i === 0 ? { [columnOf(c)]: 1 } : a));
          await inert(await run(c, fixedCode(c), args));
        },
      );
    }
  });
}

/** The column the first argument is compared with: what a crafted object would name. */
function columnOf(c: SqliCase): string {
  return /(\w+)\s*(?:=|LIKE)\s*['"]?\s*(?:\$\{|['"]\s*\+|%)/i.exec(c.call)?.[1] ?? 'id';
}
