import ts from 'typescript';
import { findCalls, onlyCallDiffers } from './js-ast.ts';

/** A `query` or `execute` call, to be looked for in another version of its file. */
export interface QueryCall {
  /** Its code without layout, comments, quote style, semicolons or trailing commas. */
  readonly id: string;
  /** Names of the functions, classes and variables that enclose it. */
  readonly scope: string;
}

export const queryCalls = (sf: ts.SourceFile): QueryCall[] =>
  findCalls(sf, ['query', 'execute']).map((c) => describe(sf, c));

/** The only query call in which two versions of a file differ (ADR-018), before and after. */
export function replacedCall(
  before: ts.SourceFile,
  after: ts.SourceFile,
): { readonly removed: QueryCall; readonly put: QueryCall } | null {
  const [a, b] = [before.text, after.text];
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  const around = findCalls(before, ['query', 'execute'])
    .filter((c) => c.getStart(before) <= at && at < c.getEnd())
    // A call may hold another one, in a callback: the innermost is the one that changed.
    .sort((x, y) => y.getStart(before) - x.getStart(before));
  for (const call of around) {
    const replacement = onlyCallDiffers(before, after, call.getStart(before));
    if (replacement) {
      return { removed: describe(before, call), put: describe(after, replacement) };
    }
  }
  return null;
}

const describe = (sf: ts.SourceFile, call: ts.CallExpression): QueryCall => ({
  id: tokens(sf, call).join(' '),
  scope: scopeOf(sf, call),
});

function tokens(sf: ts.SourceFile, node: ts.Node): string[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [JSON.stringify(node.text)];
  }
  const children = node
    .getChildren(sf)
    .filter(
      (c) =>
        c.kind !== ts.SyntaxKind.SemicolonToken &&
        (c.kind < ts.SyntaxKind.FirstJSDocNode || c.kind > ts.SyntaxKind.LastJSDocNode),
    );
  if (children.length === 0) {
    const text = node.getText(sf);
    return text === '' ? [] : [text];
  }
  if (
    node.kind === ts.SyntaxKind.SyntaxList &&
    children.at(-1)?.kind === ts.SyntaxKind.CommaToken
  ) {
    children.pop();
  }
  return children.flatMap((c) => tokens(sf, c));
}

function scopeOf(sf: ts.SourceFile, node: ts.Node): string {
  const names: string[] = [];
  for (let n = node.parent; n && !ts.isSourceFile(n); n = n.parent) {
    if (!ts.isFunctionLike(n) && !ts.isClassLike(n)) continue;
    const { parent } = n;
    const name =
      n.name ??
      (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)
        ? parent.name
        : ts.isBinaryExpression(parent)
          ? parent.left
          : undefined);
    names.unshift(name?.getText(sf) ?? '');
  }
  return names.join(' > ');
}
