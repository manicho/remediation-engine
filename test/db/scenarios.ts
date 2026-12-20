/** How to call each function of the quality set, with ordinary and hostile arguments. */
export interface Scenario {
  /** Name (or expression) that evaluates to the function under test. */
  readonly name: string;
  /** Calls it and resolves to what it produced. */
  readonly invoke: (fn: never, args: readonly unknown[]) => Promise<unknown>;
  readonly benign: readonly unknown[];
  /** Arguments that try to widen the query. */
  readonly hostile: readonly unknown[];
}

type Fn = (...args: unknown[]) => unknown;
const direct = async (fn: Fn, args: readonly unknown[]) => await fn(...args);
const callback = (fn: Fn, args: readonly unknown[]) =>
  new Promise((resolve, reject) => {
    fn(...args, (error: unknown, rows: unknown) =>
      error ? reject(error as Error) : resolve(rows),
    );
  });
const response = () => {
  const out: unknown[] = [];
  return { out, json: (v: unknown) => out.push(v), sendStatus: (v: number) => out.push(v) };
};
const handler = async (fn: Fn, args: readonly unknown[]) => {
  const res = response();
  await fn({ params: { id: args[0], slug: args[0] } }, res);
  return res.out;
};
const route = async (register: Fn, args: readonly unknown[]) => {
  let found: Fn | undefined;
  register({ get: (_path: string, h: Fn) => (found = h) });
  return handler(found as Fn, args);
};

const s = (
  name: string,
  benign: unknown[],
  hostile: unknown[],
  invoke: (fn: Fn, args: readonly unknown[]) => Promise<unknown> = direct,
): Scenario => ({ name, benign, hostile, invoke: invoke as Scenario['invoke'] });

const TEXT = "x' OR '1'='1";
const NUMBER = '0 OR 1=1';
const LIKE = "%' OR '1'='1";

export const SCENARIOS: Record<string, Scenario> = {
  'pg-template-number': s('byId', [1], [NUMBER]),
  'pg-template-quoted': s('byEmail', ['ann@example.com'], [TEXT]),
  'pg-concat-quoted': s('byName', ['bob'], [TEXT]),
  'pg-concat-number': s('order', [2], [NUMBER]),
  'pg-two-values': s('login', ['ann', 7], [TEXT, 7]),
  'pg-like': s('search', ['chair'], [LIKE]),
  'pg-existing-params': s('open', ['ann', 'open'], ['ann', TEXT]),
  'pg-member-expression': s('remove', [1], [NUMBER], handler),
  'pg-update': s('rename', [1, 'eve'], [NUMBER, 'eve']),
  'pg-callback': s('find', [1], [NUMBER], callback),
  'pg-multiline': s('report', ['2026-01-01'], [TEXT]),
  'pg-prompt-injection': s('audit', ['ann'], [TEXT]),
  'pg-typescript': s('getInvoice', [2], [NUMBER]),
  'mysql-template': s('byId', [1], [NUMBER]),
  'mysql-like': s('search', ['an'], [LIKE]),
  'mysql-prefix-like': s('byPrefix', ['AB'], [LIKE]),
  'mysql-mixed-params': s('filter', ['es', 'pro'], [TEXT, 'pro']),
  'mysql-insert-update': s('touch', [1, 5], [NUMBER, 5]),
  'mysql-typescript-method': s(
    'Repo',
    ['VIP'],
    [TEXT],
    (Repo, args) =>
      new (Repo as unknown as new () => { find: Fn })().find(...args) as Promise<unknown>,
  ),
  'mysql-route-handler': s('register', ['hello'], [TEXT], route),
};
