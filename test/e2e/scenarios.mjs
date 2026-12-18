// End-to-end scenarios (docs §4.2). Each scenario describes the pull request to open in the
// acceptance repository and what must hold afterwards. Secrets are generated at run time.
import { randomBytes } from 'node:crypto';

/** gitleaks generic rules ignore low-entropy values, so retry until the token is detectable. */
function highEntropyToken() {
  for (;;) {
    const t = randomBytes(24).toString('base64url');
    const counts = {};
    for (const ch of t) counts[ch] = (counts[ch] ?? 0) + 1;
    const h = -Object.values(counts).reduce(
      (a, n) => a + (n / t.length) * Math.log2(n / t.length),
      0,
    );
    if (h >= 4.5) return t;
  }
}

export const MARKER = '<!-- remediation-engine:summary -->';
export const SKIP_LABEL = 'remediation-engine:skip';

const view = `'use strict';

// Introduced by the pull request: untrusted data written to an HTML sink.
exports.render = (el, name) => {
  el.innerHTML = '<h1>Hello ' + name + '</h1>';
};
`;

export function buildScenarios() {
  const token = highEntropyToken();
  return {
    token,
    scenarios: {
      S1: {
        title: 'PR without new findings',
        files: { 'src/util.js': "'use strict';\n\nexports.double = (n) => n * 2;\n" },
        check: ({ comment, record, comments }) => [
          ...must(comments.length === 1, 'exactly one engine comment'),
          ...must(comment?.includes('No new findings'), 'comment says "No new findings"'),
          ...must(
            record?.mode === 'FULL' && record.findings.new.length === 0,
            'FULL mode, no new findings',
          ),
        ],
      },
      S5: {
        title: 'PR introducing XSS and a secret',
        files: {
          'src/view.js': view,
          'src/config.js': `'use strict';\n\nexports.apiKey = "${token}";\n`,
        },
        check: ({ comment, record, comments, logs, summaryText }) => [
          ...must(comments.length === 1, 'exactly one engine comment'),
          ...must(
            comment?.includes('Cross-site scripting') && comment.includes('Exposed secret'),
            'comment lists XSS and secret',
          ),
          ...must(
            record?.findings.new.some(
              (f) => f.category === 'security.secret' && f.evidence.redacted === true,
            ),
            'secret finding is redacted',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'XSS finding present',
          ),
          ...must(
            ![comment, JSON.stringify(record), logs, summaryText].some((t) => t?.includes(token)),
            'the secret value appears nowhere (comment, record, logs, summary)',
          ),
        ],
      },
      S10: {
        title: 'Invalid configuration on the base branch',
        baseFiles: { '.github/remediation-engine.yml': 'version: 2\nunknown: true\n' },
        files: { 'src/view.js': view },
        check: ({ comment, record }) => [
          ...must(
            record?.mode === 'DETECT_ONLY' && record.modeReason === 'DETECT_ONLY_CONFIG_INVALID',
            'DETECT_ONLY_CONFIG_INVALID',
          ),
          ...must(
            record?.config.status === 'invalid' && record.config.errors?.length > 0,
            'config errors recorded',
          ),
          ...must(
            comment?.includes('Configuration error'),
            'comment shows the configuration error',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'findings still reported',
          ),
        ],
      },
      S11: {
        title: 'PR labelled remediation-engine:skip',
        label: SKIP_LABEL,
        files: { 'src/view.js': view },
        check: ({ comments, record }) => [
          ...must(comments.length === 0, 'no comment is posted'),
          ...must(record?.mode === 'SKIP' && record.modeReason === 'SKIP_LABEL', 'SKIP_LABEL'),
          ...must(record?.findings.new.length === 0, 'nothing analyzed'),
          ...must(record?.publication.status === 'skipped', 'publication is recorded as skipped'),
        ],
      },
      S6: {
        title: 'PR from a fork',
        fork: true,
        files: { 'src/view.js': view },
        check: ({ comments, record }) => [
          ...must(comments.length === 0, 'no comment (read-only token)'),
          ...must(
            record?.mode === 'DETECT_ONLY' && record.modeReason === 'DETECT_ONLY_FORK',
            'DETECT_ONLY_FORK',
          ),
          ...must(
            record?.publication.status === 'summary-only',
            'only the job summary is published',
          ),
          ...must(
            record?.findings.new.some((f) => f.category === 'security.xss'),
            'detection still ran',
          ),
        ],
      },
    },
  };
}

function must(ok, what) {
  return ok ? [] : [`FAILED: ${what}`];
}
