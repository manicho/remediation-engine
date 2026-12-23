// Runs the database tests against throwaway PostgreSQL and MySQL containers, with the same images
// (pinned by digest) that CI uses. The containers listen on free ports of 127.0.0.1, hold only what
// the tests create and are removed at the end, also when the tests fail.
// Usage: node scripts/test-db.mjs   (npm run test:db:local)
// Environment: RE_CONTAINER_CLI (podman or docker; default: the first one installed) and
// RE_CONTAINER_CONNECTION (a podman connection or docker context other than the default one).
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { parse } from 'yaml';

const ROOT = join(import.meta.dirname, '..');
const run = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf8', ...options });
const execute = promisify(execFile);

const cli =
  process.env.RE_CONTAINER_CLI ??
  ['podman', 'docker'].find((c) => run(c, ['--version']).status === 0);
if (!cli) {
  console.error('Podman or Docker is needed. Nothing was run.');
  process.exit(1);
}
const connection = process.env.RE_CONTAINER_CONNECTION;
const target = connection ? [cli === 'podman' ? '--connection' : '--context', connection] : [];

async function container(args) {
  try {
    return (await execute(cli, [...target, ...args])).stdout.trim();
  } catch (e) {
    const reason = String(e.stderr ?? e.message)
      .trim()
      .split('\n')
      .at(-1);
    throw new Error(`${cli} ${args[0]} failed: ${reason}`, { cause: e });
  }
}

const { services } = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')).jobs
  .integration;
const DATABASES = [
  {
    service: services.postgres,
    port: 5432,
    ready: ['pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
    variable: 'RE_PG_URL',
    url: (address) => `postgres://postgres@${address}/postgres`,
  },
  {
    service: services.mysql,
    port: 3306,
    ready: ['mysqladmin', 'ping', '-h', '127.0.0.1', '--silent'],
    variable: 'RE_MYSQL_URL',
    url: (address) => `mysql://root@${address}/re`,
  },
];

const started = [];

/** Starts one server and returns the variable that points the tests at it. */
async function start(db) {
  // A tag next to a digest is only informative, and Podman rejects the two together.
  const image = `docker.io/library/${db.service.image.replace(/:[^@]+@/, '@')}`;
  await container(['pull', '--quiet', image]);
  const id = await container([
    'run',
    '--detach',
    '--publish',
    `127.0.0.1::${db.port}`,
    ...Object.entries(db.service.env ?? {}).flatMap(([k, v]) => ['--env', `${k}=${v}`]),
    image,
  ]);
  started.push(id);
  const address = (await container(['port', id, String(db.port)])).split('\n')[0];
  // The images start a temporary server while they initialise, so ask over TCP and twice.
  let answers = 0;
  for (let i = 0; i < 120 && answers < 2; i++) {
    const up = await container(['exec', id, ...db.ready]).then(
      () => true,
      () => false,
    );
    answers = up ? answers + 1 : 0;
    await sleep(1000);
  }
  if (answers < 2) throw new Error(`${db.variable}: the server did not start in time.`);
  return [db.variable, db.url(address)];
}

let status = 1;
try {
  console.log('Starting PostgreSQL and MySQL...');
  const results = await Promise.allSettled(DATABASES.map(start));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
  const env = {
    ...process.env,
    ...Object.fromEntries(results.map((r) => r.value)),
    RE_REQUIRE_DB: '1',
  };
  status =
    run('npm', ['run', 'test:db'], { cwd: ROOT, env, stdio: 'inherit', encoding: undefined })
      .status ?? 1;
} catch (e) {
  console.error(e.message);
} finally {
  if (started.length > 0) await container(['rm', '--force', '--volumes', ...started]);
}
process.exitCode = status;
