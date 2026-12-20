// Creates the GitHub App of App mode from app-manifest.json and stores its credentials as secrets of
// a repository: node scripts/create-app.mjs --repo <owner>/<repo> [--name <name>] [--org <org>]
//
// A person approves the creation in the browser. The private key goes from GitHub's answer to
// `gh secret set` through a pipe: it is never printed nor written to disk.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { URL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { repo: { type: 'string' }, name: { type: 'string' }, org: { type: 'string' } },
});
const { repo, org } = values;
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || (org && !/^[\w-]+$/.test(org))) {
  console.error(
    'Usage: node scripts/create-app.mjs --repo <owner>/<repo> [--name <name>] [--org <org>]',
  );
  process.exit(1);
}
// Fails before anything is created when the secrets could not be stored afterwards.
execFileSync('gh', ['secret', 'list', '--repo', repo], { stdio: 'ignore' });

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, '../app-manifest.json'), 'utf8'),
);
// Names of Apps are unique in GitHub and have at most 34 characters.
manifest.name = (values.name ?? `${manifest.name} ${repo.split('/')[0]}`).slice(0, 34);
const state = randomUUID();
const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function finish(code) {
  const res = await fetch(
    `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
    { method: 'POST', headers: { accept: 'application/vnd.github+json' } },
  );
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} to the creation of the App.`);
  const app = await res.json();
  const store = (name, input) =>
    execFileSync('gh', ['secret', 'set', name, '--repo', repo], {
      input,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
  store('REMEDIATION_ENGINE_APP_ID', String(app.client_id));
  store('REMEDIATION_ENGINE_APP_PRIVATE_KEY', app.pem);
  return `${app.html_url}/installations/new`;
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const reply = (status, body) =>
    res
      .writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close' })
      .end(`<!doctype html><title>Remediation Engine</title>${body}`);
  if (url.pathname === '/') {
    const base = org ? `organizations/${org}/settings` : 'settings';
    reply(
      200,
      `<form method="post" action="https://github.com/${base}/apps/new?state=${state}">
<input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}">
<button>Create the GitHub App "${escape(manifest.name)}"</button></form>`,
    );
    return;
  }
  const code = url.searchParams.get('code');
  if (url.pathname !== '/created' || !code || url.searchParams.get('state') !== state) {
    reply(404, 'Not found');
    return;
  }
  finish(code).then(
    (install) => {
      reply(
        200,
        `The App exists and its secrets are stored. <a href="${escape(install)}">Install it in ${escape(repo)}</a>.`,
      );
      console.log(
        `Secrets stored in ${repo}. Install the App there (only that repository): ${install}`,
      );
      server.close();
    },
    (e) => {
      reply(500, 'It failed: see the terminal.');
      console.error(e.message);
      process.exitCode = 1;
      server.close();
    },
  );
});
server.listen(0, '127.0.0.1', () => {
  const origin = `http://127.0.0.1:${server.address().port}`;
  manifest.redirect_url = `${origin}/created`;
  console.log(`Open ${origin} in the browser where you are signed in to GitHub.`);
});
