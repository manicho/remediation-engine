/**
 * The engine's own check for secrets in the code it would send to the model (ADR-031). gitleaks
 * skips values with low entropy or holding a common word; this check has no word list. It only
 * gates what is sent to the model: reported secret findings still come from gitleaks.
 *
 * A string literal holds a possible secret when one of its runs of token characters (letters,
 * digits and `+/=_-`, the alphabets of base64, hex and most API keys) is at least 20 characters
 * long, has a Shannon entropy of at least 3.5 bits per character, and looks random: either its
 * character class (upper case, lower case, digit, other) changes in at least 30 % of its steps,
 * or its entropy reaches 4.3 bits. Words, identifiers and paths change class far less often.
 */
import ts from 'typescript';
import { parseSource } from './js-ast.ts';

export const SECRET_MIN_LENGTH = 20;
export const SECRET_MIN_ENTROPY = 3.5;
/** Share of steps between characters of different classes from which a run looks random. */
export const SECRET_MIN_CLASS_CHANGES = 0.3;
/** Entropy from which a run looks random whatever its classes. */
export const SECRET_HIGH_ENTROPY = 4.3;

/** Shannon entropy of `text`, in bits per character. */
export function shannonEntropy(text: string): number {
  const chars = [...text];
  const counts = new Map<string, number>();
  for (const ch of chars) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const c of counts.values()) bits -= (c / chars.length) * Math.log2(c / chars.length);
  return bits;
}

const classOf = (ch: string): number =>
  ch >= 'A' && ch <= 'Z' ? 0 : ch >= 'a' && ch <= 'z' ? 1 : ch >= '0' && ch <= '9' ? 2 : 3;

/** Share of consecutive characters of `run` that belong to different classes. */
export function classChanges(run: string): number {
  let changes = 0;
  for (let i = 1; i < run.length; i++) {
    if (classOf(run.charAt(i)) !== classOf(run.charAt(i - 1))) changes++;
  }
  return run.length > 1 ? changes / (run.length - 1) : 0;
}

/** Whether one run of token characters looks like a secret. */
export function looksLikeSecret(run: string): boolean {
  if (run.length < SECRET_MIN_LENGTH) return false;
  const entropy = shannonEntropy(run);
  return (
    entropy >= SECRET_MIN_ENTROPY &&
    (classChanges(run) >= SECRET_MIN_CLASS_CHANGES || entropy >= SECRET_HIGH_ENTROPY)
  );
}

const TOKEN_SEPARATORS = /[^A-Za-z0-9+/=_-]+/;

/** A module name in `import`, `export … from`, `require()` or `import()`: never a secret. */
function isModuleSpecifier(node: ts.StringLiteral): boolean {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
    return parent.moduleSpecifier === node;
  }
  if (ts.isExternalModuleReference(parent)) return true;
  return (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === 'require'))
  );
}

/** The text of every string literal and template literal part of the code, but module names. */
function literalTexts(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) {
      if (!isModuleSpecifier(node)) out.push(node.text);
    } else if (
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      out.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** The runs of `code` that look like secrets. Never log or report them. */
export function secretCandidates(fileName: string, code: string): string[] {
  return literalTexts(parseSource(fileName, code)).flatMap((text) =>
    text.split(TOKEN_SEPARATORS).filter(looksLikeSecret),
  );
}

/** Whether some string literal of `code` holds a possible secret. */
export const hasSecretLiteral = (fileName: string, code: string): boolean =>
  secretCandidates(fileName, code).length > 0;
