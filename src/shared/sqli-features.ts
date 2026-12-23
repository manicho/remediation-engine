/**
 * Syntactic facts about a SQL injection context that decide its case class (ADR-034). They are
 * read from the code only, before any model is asked, so the same function always gets the same
 * class.
 */
import ts from 'typescript';
import { findCalls } from './js-ast.ts';

/** Global functions that only convert a value. */
const CONVERSIONS = new Set(['String', 'Number', 'parseInt', 'parseFloat', 'Boolean', 'BigInt']);
/** Methods that only convert or normalise a value. */
const CONVERTING_METHODS = new Set([
  'trim',
  'trimStart',
  'trimEnd',
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
  'toString',
  'toFixed',
  'toISOString',
]);

export interface SqliFeatureFacts {
  readonly helperCall: boolean;
  readonly intermediate: boolean;
  readonly comments: boolean;
  readonly multiQuery: boolean;
}

/** The node whose lines are sent to the model: the innermost function around the call. */
export function enclosingNode(call: ts.Node): ts.Node {
  let current: ts.Node = call;
  while (current.parent && !ts.isSourceFile(current.parent) && !ts.isFunctionLike(current)) {
    current = current.parent;
  }
  return current;
}

function isConversion(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return CONVERSIONS.has(callee.text);
  if (ts.isPropertyAccessExpression(callee)) {
    return (
      CONVERTING_METHODS.has(callee.name.text) ||
      (ts.isIdentifier(callee.expression) && callee.expression.text === 'Math')
    );
  }
  return false;
}

/** Names bound by the parameters of a function, destructured ones included. */
function parameterNames(fn: ts.Node): Set<string> {
  const names = new Set<string>();
  if (!ts.isFunctionLike(fn)) return names;
  const add = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    else for (const e of n.elements) if (!ts.isOmittedExpression(e)) add(e.name);
  };
  for (const p of fn.parameters) add(p.name);
  return names;
}

/** Whether an identifier is read as a value (not a property name, a type or a callee). */
function isValueReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isCallExpression(p) && p.expression === id && CONVERSIONS.has(id.text)) return false;
  if (id.text === 'undefined' || id.text === 'Math') return false;
  return true;
}

/** Whether `fn` holds a comment, leaving out the ones written before it (its documentation). */
function holdsComments(sf: ts.SourceFile, fn: ts.Node): boolean {
  const start = fn.getStart(sf);
  const end = fn.getEnd();
  const text = sf.getFullText();
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    const ranges = [
      ...(ts.getLeadingCommentRanges(text, n.getFullStart()) ?? []),
      ...(ts.getTrailingCommentRanges(text, n.getEnd()) ?? []),
    ];
    if (ranges.some((r) => r.pos >= start && r.end <= end)) found = true;
    else n.getChildren(sf).forEach(visit);
  };
  fn.getChildren(sf).forEach(visit);
  return found;
}

export function sqliFeatures(
  sf: ts.SourceFile,
  call: ts.CallExpression,
  expressions: readonly ts.Expression[],
): SqliFeatureFacts {
  const fn = enclosingNode(call);
  const params = parameterNames(fn);
  let helperCall = false;
  let intermediate = false;
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isCallExpression(n) && !isConversion(n)) helperCall = true;
    if (n.kind === ts.SyntaxKind.ThisKeyword) intermediate = true;
    if (ts.isIdentifier(n) && isValueReference(n) && !params.has(n.text)) intermediate = true;
    ts.forEachChild(n, visit);
  };
  expressions.forEach(visit);
  const from = fn.getStart(sf);
  const queries = findCalls(sf, ['query', 'execute']).filter(
    (c) => c.getStart(sf) >= from && c.getEnd() <= fn.getEnd(),
  );
  return {
    helperCall,
    intermediate,
    comments: holdsComments(sf, fn),
    multiQuery: queries.length > 1,
  };
}
