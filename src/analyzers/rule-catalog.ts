import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isCategory, isSeverity } from '../domain/index.ts';
import type { Category, Severity, SqliPatternId } from '../domain/index.ts';
import { EngineError } from '../shared/index.ts';

export interface RuleMeta {
  readonly id: string;
  readonly message: string;
  readonly category: Category;
  readonly severity: Severity;
  readonly cwe?: string;
  readonly remediable: boolean;
  readonly patternId?: SqliPatternId;
}

const PATTERN_IDS: readonly string[] = [
  'sqli.pg.template-literal',
  'sqli.pg.string-concat',
  'sqli.mysql2.template-literal',
  'sqli.mysql2.string-concat',
];

/** Metadata of the engine's own rule pack, read from its YAML files (docs §16.3). */
export class RuleCatalog {
  private readonly byId: Map<string, RuleMeta>;

  constructor(rules: readonly RuleMeta[]) {
    this.byId = new Map(rules.map((r) => [r.id, r]));
  }

  static async load(rulesDir: string): Promise<RuleCatalog> {
    const files = (await readdir(rulesDir)).filter((f) => /\.ya?ml$/.test(f)).sort();
    const rules: RuleMeta[] = [];
    for (const file of files) {
      const doc = parse(await readFile(join(rulesDir, file), 'utf8')) as {
        rules?: Record<string, unknown>[];
      };
      for (const raw of doc.rules ?? []) {
        const meta = (raw['metadata'] ?? {}) as Record<string, unknown>;
        const id = String(raw['id']);
        const { category, severity, patternId } = meta;
        if (!isCategory(category) || !isSeverity(severity)) {
          throw new EngineError(
            'ANALYZER_FAILED',
            `Rule ${id}: invalid category or severity metadata.`,
          );
        }
        const remediable = meta['remediable'] === true;
        if (remediable && (typeof patternId !== 'string' || !PATTERN_IDS.includes(patternId))) {
          throw new EngineError(
            'ANALYZER_FAILED',
            `Rule ${id}: remediable rules need a known patternId.`,
          );
        }
        rules.push({
          id,
          message: String(raw['message'] ?? ''),
          category,
          severity,
          ...(typeof meta['cwe'] === 'string' ? { cwe: meta['cwe'] } : {}),
          remediable,
          ...(remediable ? { patternId: patternId as SqliPatternId } : {}),
        });
      }
    }
    return new RuleCatalog(rules);
  }

  /** Opengrep prefixes rule ids with the path of the rules directory; match by suffix. */
  resolve(sarifRuleId: string): RuleMeta | undefined {
    const direct = this.byId.get(sarifRuleId);
    if (direct) return direct;
    for (const [id, meta] of this.byId) {
      if (sarifRuleId.endsWith(`.${id}`)) return meta;
    }
    return undefined;
  }

  get size(): number {
    return this.byId.size;
  }
}
