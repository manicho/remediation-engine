/**
 * JavaScript/TypeScript syntax helpers over the TypeScript compiler API. Files of the pull request
 * are only parsed, never executed, type-checked or resolved.
 */
import ts from 'typescript';
import { derivesFrom, isFixedQuery } from './value-origin.ts';

export type SourceFile = ts.SourceFile;
export type CallExpression = ts.CallExpression;
export type Expression = ts.Expression;

export function parseSource(fileName: string, text: string): ts.SourceFile {
  const kind = /\.tsx$/i.test(fileName)
    ? ts.ScriptKind.TSX
    : /\.(ts|mts|cts)$/i.test(fileName)
      ? ts.ScriptKind.TS
      : /\.jsx$/i.test(fileName)
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind);
}

/** First syntax error of a file, or `null`. */
export function syntaxError(fileName: string, text: string): string | null {
  const sf = parseSource(fileName, text);
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === fileName ? sf : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? text : undefined),
  };
  const program = ts.createProgram(
    [fileName],
    { allowJs: true, noLib: true, noResolve: true, jsx: ts.JsxEmit.Preserve },
    host,
  );
  const first = program.getSyntacticDiagnostics(sf)[0];
  if (!first) return null;
  const line = sf.getLineAndCharacterOfPosition(first.start).line + 1;
  return `line ${line}: ${ts.flattenDiagnosticMessageText(first.messageText, ' ')}`;
}

export const lineOf = (sf: ts.SourceFile, offset: number): number =>
  sf.getLineAndCharacterOfPosition(offset).line + 1;

/** Method name of a `receiver.method(...)` call. */
export function methodOf(call: ts.CallExpression): string | undefined {
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined;
}

export function findCalls(sf: ts.SourceFile, methods: readonly string[]): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && methods.includes(methodOf(node) ?? '')) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function callAt(sf: ts.SourceFile, start: number): ts.CallExpression | undefined {
  // `a.query(x).then(y)` has several calls starting at one offset: only query methods count.
  return findCalls(sf, ['query', 'execute']).find((c) => c.getStart(sf) === start);
}

/** The query call an analyzer flagged: on its line, preferably at its column (1-based). */
export function locateCall(
  sf: ts.SourceFile,
  line: number,
  column: number | undefined,
): ts.CallExpression | undefined {
  const onLine = findCalls(sf, ['query', 'execute']).filter(
    (c) => lineOf(sf, c.getStart(sf)) === line,
  );
  const exact = onLine.find(
    (c) => sf.getLineAndCharacterOfPosition(c.getStart(sf)).character + 1 === column,
  );
  return exact ?? (onLine.length === 1 ? onLine[0] : undefined);
}

/**
 * Whether the text of a query is entirely under the control of the file (ADR-023): it interpolates
 * only fixed text, numbers and names quoted by the driver, so no input can change its meaning.
 */
export function hasFixedText(call: ts.CallExpression, nameQuote: '"' | '`'): boolean {
  const [query] = call.arguments;
  const shape = query ? queryShape(query) : undefined;
  return shape?.kind === 'text' && isFixedQuery(call, shape.parts, shape.expressions, nameQuote);
}

/** Lines of the nearest enclosing function, or of the top-level statement outside any function. */
export function enclosingLines(
  sf: ts.SourceFile,
  node: ts.Node,
): { startLine: number; endLine: number } {
  let current: ts.Node = node;
  while (current.parent && !ts.isSourceFile(current.parent) && !ts.isFunctionLike(current)) {
    current = current.parent;
  }
  return { startLine: lineOf(sf, current.getStart(sf)), endLine: lineOf(sf, current.getEnd()) };
}

/** Top-level `import` statements and `require` declarations. */
export function importsOf(sf: ts.SourceFile): string[] {
  return sf.statements
    .filter(
      (s) =>
        ts.isImportDeclaration(s) ||
        ts.isImportEqualsDeclaration(s) ||
        (ts.isVariableStatement(s) && /\brequire\s*\(/.test(s.getText(sf))),
    )
    .map((s) => s.getText(sf));
}

export type QueryShape =
  | { readonly kind: 'text'; readonly parts: string[]; readonly expressions: ts.Expression[] }
  | { readonly kind: 'identifier' }
  | { readonly kind: 'other' };

/** Static parts and interpolations of a template literal or a `+` chain (docs §13.7). */
export function queryShape(node: ts.Expression): QueryShape {
  if (ts.isIdentifier(node)) return { kind: 'identifier' };
  if (!ts.isTemplateExpression(node) && !isPlus(node) && literalText(node) === undefined) {
    return { kind: 'other' };
  }
  const parts: string[] = [''];
  const expressions: ts.Expression[] = [];
  const add = (text: string): void => {
    parts[parts.length - 1] += text;
  };
  const value = (e: ts.Expression): void => {
    expressions.push(e);
    parts.push('');
  };
  const walk = (e: ts.Expression): void => {
    const text = literalText(e);
    if (text !== undefined) add(text);
    else if (ts.isParenthesizedExpression(e) && joinsText(e.expression)) {
      walk(e.expression);
    } else if (isPlus(e)) {
      walk(e.left);
      walk(e.right);
    } else if (ts.isTemplateExpression(e)) {
      add(e.head.text);
      for (const span of e.templateSpans) {
        value(span.expression);
        add(span.literal.text);
      }
    } else value(e);
  };
  walk(node);
  return { kind: 'text', parts, expressions };
}

const isPlus = (e: ts.Node): e is ts.BinaryExpression =>
  ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken;

export function literalText(e: ts.Expression): string | undefined {
  return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) ? e.text : undefined;
}

/** A parenthesized expression whose parts are themselves query text. */
const joinsText = (e: ts.Expression): boolean =>
  isPlus(e) || literalText(e) !== undefined || ts.isTemplateExpression(e);

const printer = ts.createPrinter({ removeComments: true });

/** Canonical text of a node, for comparing expressions regardless of layout. */
export function printed(node: ts.Node): string {
  return printer
    .printNode(ts.EmitHint.Unspecified, node, node.getSourceFile())
    .replace(/\s+/g, ' ');
}

export function arrayElements(e: ts.Expression): readonly ts.Expression[] | undefined {
  return ts.isArrayLiteralExpression(e) ? e.elements : undefined;
}

export const isFunctionExpression = (e: ts.Expression): boolean =>
  ts.isArrowFunction(e) || ts.isFunctionExpression(e);

/** Whether `e` is `String(value)`, or `value` itself when that is already such a call. */
export function isStringOf(e: ts.Expression, value: ts.Expression): boolean {
  const wrapped = (n: ts.Expression): ts.Expression | undefined =>
    ts.isCallExpression(n) &&
    ts.isIdentifier(n.expression) &&
    n.expression.text === 'String' &&
    n.arguments.length === 1
      ? n.arguments[0]
      : undefined;
  if (wrapped(value)) return printed(e) === printed(value);
  const inner = wrapped(e);
  return inner !== undefined && printed(inner) === printed(value);
}

const ESCAPER = /^(?:sql|pg|mysql|db)?_?(?:escape|quote|sanitiz)/i;

/** A call that turns its value into SQL text: `db.escape(x)`, `format('%L', x)`, quote doubling. */
function isEscaper(n: ts.Node): boolean {
  if (!ts.isCallExpression(n)) return false;
  const callee = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression;
  const name = ts.isIdentifier(callee) ? callee.text : '';
  if (ESCAPER.test(name)) return true;
  const [first] = n.arguments;
  const text = first ? first.getText() : '';
  if (name === 'format') return /%[LIs]/.test(text);
  return ['replace', 'replaceAll', 'split'].includes(name) && /['"]/.test(text);
}

/**
 * Whether the value of `e` is, or may be, already escaped for SQL text, here or where its variables
 * got their value. Binding such a value would escape it twice and change what the query matches.
 */
export const escapesForSql = (e: ts.Node): boolean => derivesFrom(e, isEscaper);

/** `` `prefix${expression}suffix` `` as its three pieces. */
export function affixedTemplate(
  e: ts.Expression,
): { prefix: string; expression: ts.Expression; suffix: string } | undefined {
  if (!ts.isTemplateExpression(e) || e.templateSpans.length !== 1) return undefined;
  const span = e.templateSpans[0] as ts.TemplateSpan;
  return { prefix: e.head.text, expression: span.expression, suffix: span.literal.text };
}

/**
 * ADR-018: compares two versions of a file token by token, ignoring layout and comments. The only
 * difference allowed is inside the call starting at `target` (its callee must stay the same).
 * Returns the call that replaced it, or `null` when anything else differs.
 */
export function onlyCallDiffers(
  before: ts.SourceFile,
  after: ts.SourceFile,
  target: number,
): ts.CallExpression | null {
  const original = callAt(before, target);
  if (!original) return null;
  let replaced: ts.CallExpression | null = null;
  const children = (n: ts.Node, sf: ts.SourceFile): ts.Node[] =>
    n.getChildren(sf).filter(
      // JSDoc is a comment. The range check must not catch SyntaxList, whose kind comes after it.
      (c) => c.kind < ts.SyntaxKind.FirstJSDocNode || c.kind > ts.SyntaxKind.LastJSDocNode,
    );
  const same = (a: ts.Node, b: ts.Node): boolean => {
    if (a === original) {
      if (!ts.isCallExpression(b) || !same(original.expression, b.expression)) return false;
      replaced = b;
      return true;
    }
    if (a.kind !== b.kind) return false;
    const left = children(a, before);
    const right = children(b, after);
    if (left.length !== right.length) return false;
    if (left.length === 0) return a.getText(before) === b.getText(after);
    return left.every((child, i) => same(child, right[i] as ts.Node));
  };
  return same(before, after) ? replaced : null;
}
