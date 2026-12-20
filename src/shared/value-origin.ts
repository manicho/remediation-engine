/**
 * Where the value of an expression comes from, within one file (ADR-023). Files are only parsed:
 * names are resolved by lexical scope, and every assignment of a variable counts regardless of
 * order. Whatever cannot be followed (parameters, imports, requests, types) is not trusted.
 */
import ts from 'typescript';

interface Binding {
  readonly name: string;
  readonly scope: ts.Node;
  readonly declarations: ts.Node[];
}

interface Names {
  readonly bindings: ReadonlyMap<string, Binding[]>;
  readonly references: ReadonlyMap<string, ts.Identifier[]>;
}

const cache = new WeakMap<ts.SourceFile, Names>();

const isFunctionScope = (n: ts.Node): boolean =>
  ts.isFunctionLike(n) || ts.isSourceFile(n) || ts.isModuleBlock(n);

const isBlockScope = (n: ts.Node): boolean =>
  isFunctionScope(n) ||
  ts.isBlock(n) ||
  ts.isCaseBlock(n) ||
  ts.isForStatement(n) ||
  ts.isForInStatement(n) ||
  ts.isForOfStatement(n) ||
  ts.isCatchClause(n) ||
  ts.isClassLike(n);

function scopeOf(node: ts.Node, is: (n: ts.Node) => boolean): ts.Node {
  let n = node.parent;
  while (!is(n)) n = n.parent;
  return n;
}

/** Whether an identifier is a use of a variable, not a declaration or a property name. */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === id;
  if (ts.isPropertyAssignment(p)) return p.initializer === id;
  if (ts.isBindingElement(p)) return p.initializer === id;
  if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isPropertyDeclaration(p)) {
    return p.initializer === id;
  }
  if (ts.isEnumMember(p)) return p.initializer === id;
  if (ts.isExportSpecifier(p)) return (p.propertyName ?? p.name) === id;
  return !(
    ((ts.isFunctionLike(p) || ts.isClassLike(p) || ts.isEnumDeclaration(p)) && p.name === id) ||
    ts.isImportClause(p) ||
    ts.isImportSpecifier(p) ||
    ts.isNamespaceImport(p) ||
    ts.isImportEqualsDeclaration(p) ||
    ts.isQualifiedName(p) ||
    ts.isTypeNode(p) ||
    ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p)
  );
}

function namesOf(sf: ts.SourceFile): Names {
  const known = cache.get(sf);
  if (known) return known;
  const bindings = new Map<string, Binding[]>();
  const references = new Map<string, ts.Identifier[]>();
  const declare = (name: string, declaration: ts.Node, scope: ts.Node): void => {
    const list = bindings.get(name) ?? [];
    bindings.set(name, list);
    const same = list.find((b) => b.scope === scope);
    if (same) same.declarations.push(declaration);
    else list.push({ name, scope, declarations: [declaration] });
  };
  const pattern = (name: ts.BindingName, declaration: ts.Node, scope: ts.Node): void => {
    if (ts.isIdentifier(name)) return declare(name.text, declaration, scope);
    for (const e of name.elements) if (ts.isBindingElement(e)) pattern(e.name, e, scope);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n)) {
      const isVar =
        ts.isVariableDeclarationList(n.parent) && (n.parent.flags & ts.NodeFlags.BlockScoped) === 0;
      pattern(n.name, n, scopeOf(n, isVar ? isFunctionScope : isBlockScope));
    } else if (ts.isParameter(n)) {
      pattern(n.name, n, n.parent);
    } else if (
      ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n) ||
      ts.isEnumDeclaration(n) ||
      ts.isImportEqualsDeclaration(n)
    ) {
      if (n.name) declare(n.name.text, n, scopeOf(n, isBlockScope));
    } else if (ts.isFunctionExpression(n) || ts.isClassExpression(n)) {
      if (n.name) declare(n.name.text, n, n);
    } else if (ts.isImportClause(n) || ts.isImportSpecifier(n) || ts.isNamespaceImport(n)) {
      if (n.name) declare(n.name.text, n, sf);
    } else if (ts.isIdentifier(n) && isReference(n)) {
      const list = references.get(n.text);
      if (list) list.push(n);
      else references.set(n.text, [n]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const names = { bindings, references };
  cache.set(sf, names);
  return names;
}

/** The innermost declaration visible from `id`; `undefined` for globals. */
function bindingOf(id: ts.Identifier): Binding | undefined {
  const sf = id.getSourceFile();
  let found: Binding | undefined;
  for (const b of namesOf(sf).bindings.get(id.text) ?? []) {
    if (b.scope.pos > id.pos || b.scope.end < id.end) continue;
    if (!found || b.scope.end - b.scope.pos < found.scope.end - found.scope.pos) found = b;
  }
  return found;
}

const referencesOf = (b: Binding): ts.Identifier[] =>
  (namesOf(b.scope.getSourceFile()).references.get(b.name) ?? []).filter(
    (id) => bindingOf(id) === b,
  );

const isGlobal = (e: ts.Expression, name: string): boolean =>
  ts.isIdentifier(e) && e.text === name && bindingOf(e) === undefined;

/** Removes parentheses and type syntax, which do not change the value. */
function bare(e: ts.Expression): ts.Expression {
  let n = e;
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isTypeAssertionExpression(n)
  ) {
    n = n.expression;
  }
  return n;
}

/** The outermost node that still has the value of `n`. */
function outer(n: ts.Node): ts.Node {
  let o = n;
  while (ts.isExpression(o.parent) && bare(o.parent as ts.Expression) === bare(o as ts.Expression))
    o = o.parent;
  return o;
}

const isAccess = (n: ts.Node): n is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n);

type Func = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration;
const isFunc = (n: ts.Node): n is Func =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n);

/** The function a name stands for, when nothing else is ever assigned to it. */
function functionOf(e: ts.Expression): Func | undefined {
  const n = bare(e);
  if (isFunc(n)) return n;
  if (!ts.isIdentifier(n)) return undefined;
  const b = bindingOf(n);
  const [d] = b?.declarations ?? [];
  if (!b || !d || b.declarations.length !== 1 || writesOf(b).length > 0) return undefined;
  if (ts.isFunctionDeclaration(d)) return d.body ? d : undefined;
  if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer) return undefined;
  const init = bare(d.initializer);
  return isFunc(init) ? init : undefined;
}

function returnsOf(f: Func): ts.Expression[] | undefined {
  if (f.asteriskToken || !f.body) return undefined;
  if (!ts.isBlock(f.body)) return [f.body];
  const out: ts.Expression[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    if (!ts.isFunctionLike(n) && !ts.isClassLike(n)) ts.forEachChild(n, visit);
  };
  ts.forEachChild(f.body, visit);
  return out;
}

/**
 * The list whose elements `callback` receives in `call`. `indexed` when the second argument is
 * certainly a position: `forEach` of a `Map` or of request headers passes a key instead, and so do
 * the wrappers of lodash.
 */
function iteratedBy(
  call: ts.CallExpression,
  callback: ts.Node,
): { readonly of: ts.Expression; readonly indexed: boolean } | undefined {
  const f = bare(call.expression);
  if (!ts.isPropertyAccessExpression(f)) return undefined;
  const [first, second] = call.arguments;
  if (second === callback && first && isGlobal(f.expression, 'Array') && f.name.text === 'from') {
    return { of: first, indexed: true };
  }
  if (first !== callback || !ITERATORS.has(f.name.text)) return undefined;
  const on = bare(f.expression);
  const wrapped =
    ts.isCallExpression(on) &&
    !(ts.isPropertyAccessExpression(on.expression) && PURE.has(on.expression.name.text));
  return { of: on, indexed: f.name.text !== 'forEach' && !wrapped };
}

type Write =
  | { readonly kind: 'value'; readonly value: ts.Expression }
  | { readonly kind: 'number' }
  | { readonly kind: 'unknown' };

/** What is written to `target` (a variable or a property) where it appears, if anything. */
function writeAt(target: ts.Node): Write | undefined {
  const o = outer(target);
  const p = o.parent;
  if (
    (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) &&
    (p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return { kind: 'number' };
  }
  // `[a, b = 1] = value`, `({ a } = value)` and `for (a of values)` assign something we do not follow.
  let n: ts.Node = o;
  while (
    ts.isArrayLiteralExpression(n.parent) ||
    ts.isObjectLiteralExpression(n.parent) ||
    ts.isShorthandPropertyAssignment(n.parent) ||
    ts.isPropertyAssignment(n.parent) ||
    ts.isSpreadElement(n.parent) ||
    ts.isSpreadAssignment(n.parent) ||
    ts.isParenthesizedExpression(n.parent) ||
    (ts.isBinaryExpression(n.parent) &&
      n.parent.left === n &&
      n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
  ) {
    const parent: ts.Node = n.parent;
    if (
      ts.isBinaryExpression(parent) &&
      (ts.isArrayLiteralExpression(bare(parent.left)) ||
        ts.isObjectLiteralExpression(bare(parent.left)))
    ) {
      return { kind: 'unknown' };
    }
    n = parent;
  }
  if (
    (ts.isForOfStatement(n.parent) || ts.isForInStatement(n.parent)) &&
    n.parent.initializer === n
  )
    return { kind: 'unknown' };
  if (!ts.isBinaryExpression(p) || p.left !== o) return undefined;
  switch (p.operatorToken.kind) {
    case ts.SyntaxKind.EqualsToken:
    case ts.SyntaxKind.PlusEqualsToken:
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return { kind: 'value', value: p.right };
    default:
      return p.operatorToken.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
        p.operatorToken.kind <= ts.SyntaxKind.LastCompoundAssignment
        ? { kind: 'number' }
        : undefined;
  }
}

const writesOf = (b: Binding): Write[] =>
  referencesOf(b).flatMap((id) => {
    const w = writeAt(id);
    return w ? [w] : [];
  });

/** Array methods that call back with `(element, index)`. */
const ITERATORS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find']);
/** Methods whose result is made of the receiver and the arguments, and that change neither. */
const PURE = new Set([
  'at',
  'charAt',
  'concat',
  'entries',
  'filter',
  'find',
  'flat',
  'includes',
  'indexOf',
  'join',
  'keys',
  'padEnd',
  'padStart',
  'pop',
  'repeat',
  'replace',
  'replaceAll',
  'reverse',
  'shift',
  'slice',
  'some',
  'sort',
  'split',
  'substring',
  'toLowerCase',
  'toString',
  'toUpperCase',
  'trim',
  'trimEnd',
  'trimStart',
  'values',
]);
/** Methods whose arguments only say how much or where. */
const POSITIONAL = new Set(['at', 'charAt', 'flat', 'repeat', 'slice', 'substring']);
/** Methods that may cut a quoted name in two. */
const CUTS = new Set(['at', 'charAt', 'replace', 'replaceAll', 'slice', 'split', 'substring']);
const READS = new Set([...PURE, ...ITERATORS, 'every', 'has', 'get', 'lastIndexOf']);
const ADDS = new Set(['push', 'unshift', 'fill', 'splice']);
const ARITHMETIC = new Set([
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
]);
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);

const DRIVERS = new Set(['pg', 'mysql2', 'mysql2/promise', 'mysql', 'sqlstring', 'pg-format']);

/** Module a name is imported from, for default, namespace, named and `require` imports. */
function moduleOf(e: ts.Expression): string | undefined {
  if (!ts.isIdentifier(e)) return undefined;
  const [d] = bindingOf(e)?.declarations ?? [];
  let n: ts.Node | undefined = d;
  while (n && !ts.isImportDeclaration(n) && !ts.isVariableDeclaration(n)) n = n.parent;
  if (n && ts.isImportDeclaration(n)) return (n.moduleSpecifier as ts.StringLiteral).text;
  const init = n?.initializer && bare(n.initializer);
  if (!init || !ts.isCallExpression(init) || !isGlobal(init.expression, 'require'))
    return undefined;
  const [name] = init.arguments;
  return name && ts.isStringLiteral(name) ? name.text : undefined;
}

/** What is known of a trusted value: quoted names inside it, and quote characters of its own. */
interface Trusted {
  readonly quoted: boolean;
  readonly marks: boolean;
}
const FIXED: Trusted = { quoted: false, marks: false };
const text = (s: string): Trusted => ({ quoted: false, marks: /['"`]/.test(s) });

/** Joins pieces of one text. A quoted name next to quote characters could end up inside them. */
function join(pieces: readonly (Trusted | undefined)[]): Trusted | undefined {
  let quoted = false;
  let marks = false;
  for (const p of pieces) {
    if (!p) return undefined;
    quoted ||= p.quoted;
    marks ||= p.marks;
  }
  return quoted && marks ? undefined : { quoted, marks };
}

/** Gives up, and does not trust, rather than follow an unreasonable amount of code. */
const MAX_STEPS = 4000;

class Origin {
  private steps = 0;
  private readonly active = new Set<unknown>();
  /** Object the query is run on: its quoting methods are the driver's. */
  private readonly receiver: string;
  /** Character that quotes names in the dialect. `"` does not in MySQL, where `\\` escapes it. */
  private readonly nameQuote: string;

  constructor(receiver: string, nameQuote: string) {
    this.receiver = receiver;
    this.nameQuote = nameQuote;
  }

  /**
   * Trusted when the value, and everything reachable from it, is written in the file, a number, or
   * a name quoted by the driver. A variable under evaluation is assumed trusted: the assumption
   * only holds if every other thing assigned to it is.
   */
  of(expression: ts.Expression): Trusted | undefined {
    if (++this.steps > MAX_STEPS) return undefined;
    const e = bare(expression);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return text(e.text);
    if (this.isNumber(e)) return FIXED;
    if (ts.isTemplateExpression(e)) {
      return this.pieces(
        [e.head.text, ...e.templateSpans.map((s) => s.literal.text)],
        e.templateSpans.map((s) => s.expression),
      );
    }
    if (ts.isConditionalExpression(e)) return join([this.of(e.whenTrue), this.of(e.whenFalse)]);
    if (ts.isAwaitExpression(e)) return this.of(e.expression);
    if (ts.isPrefixUnaryExpression(e) || ts.isTypeOfExpression(e)) return FIXED;
    if (ts.isBinaryExpression(e)) return this.binary(e);
    if (ts.isIdentifier(e)) return this.name(e);
    if (ts.isArrayLiteralExpression(e)) {
      return join(
        e.elements.map((x) =>
          ts.isOmittedExpression(x) ? FIXED : this.of(ts.isSpreadElement(x) ? x.expression : x),
        ),
      );
    }
    if (ts.isObjectLiteralExpression(e)) {
      return join(
        e.properties.map((p) => {
          if (ts.isSpreadAssignment(p)) return this.of(p.expression);
          if (ts.isShorthandPropertyAssignment(p)) return this.name(p.name);
          if (!ts.isPropertyAssignment(p)) return undefined;
          // The name matters too: `Object.keys` turns it into a value.
          const name = ts.isComputedPropertyName(p.name) ? this.of(p.name.expression) : FIXED;
          return join([name, this.of(p.initializer)]);
        }),
      );
    }
    if (isAccess(e)) return this.member(e);
    if (ts.isCallExpression(e)) return this.call(e);
    switch (e.kind) {
      case ts.SyntaxKind.TrueKeyword:
      case ts.SyntaxKind.FalseKeyword:
      case ts.SyntaxKind.NullKeyword:
        return FIXED;
      default:
        return undefined;
    }
  }

  /** Text with values in between. `"${name.replace(/"/g, '""')}"` is a quoted name too. */
  private pieces(
    literals: readonly string[],
    values: readonly ts.Expression[],
  ): Trusted | undefined {
    const q = this.nameQuote;
    const rest = [...literals];
    const trusted = values.map((v, i) => {
      const before = rest[i] as string;
      const after = rest[i + 1] as string;
      if (!before.endsWith(q) || !after.startsWith(q) || !doubles(v, q)) return this.of(v);
      rest[i] = before.slice(0, -1);
      rest[i + 1] = after.slice(1);
      return { quoted: true, marks: false };
    });
    return join([...rest.map(text), ...trusted]);
  }

  private binary(e: ts.BinaryExpression): Trusted | undefined {
    const op = e.operatorToken.kind;
    if (COMPARISONS.has(op)) return FIXED;
    switch (op) {
      case ts.SyntaxKind.PlusToken: {
        const left = bare(e.left);
        // `'"' + name.replace(/"/g, '""') + '"'`
        if (ts.isBinaryExpression(left) && left.operatorToken.kind === op) {
          const ends = [bare(left.left), bare(e.right)].map((x) =>
            ts.isStringLiteralLike(x) ? x.text : undefined,
          );
          if (ends.every((x) => x !== undefined)) return this.pieces(ends, [left.right]);
        }
        return join([this.of(left), this.of(e.right)]);
      }
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.QuestionQuestionToken:
        return join([this.of(e.left), this.of(e.right)]);
      // The left side is only the result when it is falsy, and then it holds no text.
      case ts.SyntaxKind.AmpersandAmpersandToken:
      case ts.SyntaxKind.CommaToken:
        return this.of(e.right);
      default:
        return undefined;
    }
  }

  private isNumber(expression: ts.Expression): boolean {
    if (++this.steps > MAX_STEPS) return false;
    const e = bare(expression);
    if (ts.isNumericLiteral(e) || ts.isBigIntLiteral(e)) return true;
    if (ts.isPrefixUnaryExpression(e)) return e.operator !== ts.SyntaxKind.ExclamationToken;
    if (ts.isPostfixUnaryExpression(e)) return true;
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (ARITHMETIC.has(op)) return true;
      return op === ts.SyntaxKind.PlusToken && this.isNumber(e.left) && this.isNumber(e.right);
    }
    if (ts.isPropertyAccessExpression(e)) {
      return e.name.text === 'length' && this.isList(e.expression);
    }
    if (!ts.isCallExpression(e)) return false;
    const f = e.expression;
    if (['Number', 'parseInt', 'parseFloat'].some((n) => isGlobal(f, n))) return true;
    if (!ts.isPropertyAccessExpression(f)) return false;
    const name = f.name.text;
    return (
      isGlobal(f.expression, 'Math') ||
      (isGlobal(f.expression, 'Number') && (name === 'parseInt' || name === 'parseFloat')) ||
      (isGlobal(f.expression, 'Date') && name === 'now')
    );
  }

  /** An array, whatever it holds: its `length` is a number, unlike that of a request object. */
  private isList(expression: ts.Expression): boolean {
    if (++this.steps > MAX_STEPS) return false;
    const e = bare(expression);
    if (ts.isArrayLiteralExpression(e)) return true;
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const name = e.expression.name.text;
      const on = e.expression.expression;
      if (isGlobal(on, 'Object')) return ['keys', 'values', 'entries'].includes(name);
      return ['map', 'flatMap', 'filter', 'split'].includes(name);
    }
    if (!ts.isIdentifier(e)) return false;
    const b = bindingOf(e);
    if (!b || this.active.has(`list ${b.scope.pos} ${b.name}`)) return b !== undefined;
    const key = `list ${b.scope.pos} ${b.name}`;
    this.active.add(key);
    try {
      return (
        b.declarations.every(
          (d) =>
            (ts.isParameter(d) && d.dotDotDotToken !== undefined && ts.isIdentifier(d.name)) ||
            (ts.isVariableDeclaration(d) &&
              ts.isIdentifier(d.name) &&
              d.initializer !== undefined &&
              this.isList(d.initializer)),
        ) && writesOf(b).every((w) => w.kind === 'value' && this.isList(w.value))
      );
    } finally {
      this.active.delete(key);
    }
  }

  private name(id: ts.Identifier): Trusted | undefined {
    const b = bindingOf(id);
    if (!b) return ['undefined', 'NaN', 'Infinity'].includes(id.text) ? FIXED : undefined;
    return this.binding(b);
  }

  private binding(b: Binding): Trusted | undefined {
    if (this.active.has(b)) return FIXED;
    this.active.add(b);
    try {
      const pieces = [
        ...b.declarations.map((d) => this.declaration(d)),
        ...writesOf(b).map((w) =>
          w.kind === 'value' ? this.of(w.value) : w.kind === 'number' ? FIXED : undefined,
        ),
      ];
      const value = join(pieces);
      if (!value) return undefined;
      return this.isText(b) ? value : join([value, this.contents(b)]);
    } finally {
      this.active.delete(b);
    }
  }

  private declaration(d: ts.Node): Trusted | undefined {
    if (ts.isVariableDeclaration(d)) {
      const statement = d.parent.parent;
      if (ts.isForOfStatement(statement) || ts.isForInStatement(statement)) {
        return this.of(statement.expression);
      }
      if (d.initializer) return this.of(d.initializer);
      const ambient =
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword);
      return ambient || ts.isCatchClause(d.parent) ? undefined : FIXED;
    }
    if (ts.isBindingElement(d)) {
      const source = d.parent.parent;
      return join([
        d.initializer ? this.of(d.initializer) : FIXED,
        ts.isBindingElement(source) || ts.isVariableDeclaration(source) || ts.isParameter(source)
          ? this.declaration(source)
          : undefined,
      ]);
    }
    if (ts.isParameter(d)) return this.parameter(d);
    if (ts.isEnumDeclaration(d)) {
      return join(d.members.map((m) => (m.initializer ? this.of(m.initializer) : FIXED)));
    }
    return undefined;
  }

  /** A parameter is followed only when every call of its function is in sight. */
  private parameter(p: ts.ParameterDeclaration): Trusted | undefined {
    const f = p.parent;
    if (!isFunc(f) || p.dotDotDotToken) return undefined;
    const index = f.parameters.indexOf(p);
    const initial = p.initializer ? this.of(p.initializer) : FIXED;
    const o = outer(f);
    if (ts.isCallExpression(o.parent) && o.parent.expression !== o) {
      const list = iteratedBy(o.parent, o);
      if (!list || index > 1) return undefined;
      if (index === 0) return join([initial, this.of(list.of)]);
      return list.indexed || this.isList(list.of) ? initial : undefined;
    }
    const named = ts.isFunctionDeclaration(f)
      ? f
      : ts.isVariableDeclaration(o.parent) && ts.isIdentifier(o.parent.name)
        ? o.parent
        : undefined;
    if (!named?.name || !ts.isIdentifier(named.name)) return undefined;
    const statement = ts.isFunctionDeclaration(named) ? named : named.parent.parent;
    if (
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      return undefined;
    }
    const name = named.name.text;
    const b = namesOf(f.getSourceFile())
      .bindings.get(name)
      ?.find((x) => x.declarations.length === 1 && x.declarations[0] === named);
    if (!b) return undefined;
    const uses = referencesOf(b);
    if (uses.length === 0) return undefined;
    return join([
      initial,
      ...uses.map((id) => {
        const call = outer(id).parent;
        if (!ts.isCallExpression(call) || bare(call.expression) !== id) return undefined;
        const before = call.arguments.slice(0, index + 1);
        if (before.some(ts.isSpreadElement)) return undefined;
        const argument = before[index];
        return argument ? this.of(argument) : FIXED;
      }),
    ]);
  }

  /** Whether a trusted variable only ever holds text or numbers, which cannot be modified. */
  private isText(b: Binding): boolean {
    const key = `text ${b.scope.pos} ${b.name}`;
    if (this.active.has(key)) return true;
    this.active.add(key);
    try {
      return (
        b.declarations.every((d) => {
          if (ts.isParameter(d)) return this.receivesText(d);
          if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name)) return false;
          const statement = d.parent.parent;
          if (ts.isForInStatement(statement)) return true;
          if (ts.isForOfStatement(statement)) return this.holdsText(statement.expression);
          return !d.initializer || this.isTextValue(d.initializer);
        }) &&
        writesOf(b).every(
          (w) => w.kind === 'number' || (w.kind === 'value' && this.isTextValue(w.value)),
        )
      );
    } finally {
      this.active.delete(key);
    }
  }

  private isTextValue(expression: ts.Expression): boolean {
    if (++this.steps > MAX_STEPS) return false;
    const e = bare(expression);
    if (ts.isConditionalExpression(e)) {
      return this.isTextValue(e.whenTrue) && this.isTextValue(e.whenFalse);
    }
    if (ts.isBinaryExpression(e)) {
      return (
        e.operatorToken.kind === ts.SyntaxKind.PlusToken ||
        this.isNumber(e) ||
        (this.isTextValue(e.left) && this.isTextValue(e.right))
      );
    }
    if (ts.isIdentifier(e)) {
      const b = bindingOf(e);
      return b ? this.isText(b) : true;
    }
    if (isAccess(e)) return this.holdsText(e.expression);
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const name = e.expression.name.text;
      if (['join', 'repeat', 'trim', 'toUpperCase', 'toLowerCase'].includes(name)) return true;
    }
    return ts.isLiteralExpression(e) || ts.isTemplateExpression(e) || this.isNumber(e);
  }

  /** An array, object or enum of texts and numbers: what is read from it cannot be modified. */
  private holdsText(expression: ts.Expression): boolean {
    if (++this.steps > MAX_STEPS) return false;
    const e = bare(expression);
    if (ts.isArrayLiteralExpression(e)) {
      return e.elements.every((x) => !ts.isSpreadElement(x) && this.isTextValue(x));
    }
    if (ts.isObjectLiteralExpression(e)) {
      return e.properties.every(
        (p) => ts.isPropertyAssignment(p) && this.isTextValue(p.initializer),
      );
    }
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const [first] = e.arguments;
      if (!isGlobal(e.expression.expression, 'Object') || !first) return false;
      const name = e.expression.name.text;
      return name === 'keys' || ((name === 'freeze' || name === 'values') && this.holdsText(first));
    }
    const b = ts.isIdentifier(e) ? bindingOf(e) : undefined;
    return b !== undefined && this.holdsOnlyText(b);
  }

  private holdsOnlyText(b: Binding): boolean {
    const [d] = b.declarations;
    if (!d || b.declarations.length !== 1 || writesOf(b).length > 0) return false;
    if (ts.isEnumDeclaration(d)) return true;
    if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name) || !d.initializer) return false;
    const written = referencesOf(b).some((id) => {
      let n = outer(id);
      while (isAccess(n.parent) && n.parent.expression === n) {
        n = outer(n.parent);
        if (writeAt(n)) return true;
      }
      return (
        ts.isCallExpression(n.parent) && ts.isPropertyAccessExpression(n) && ADDS.has(n.name.text)
      );
    });
    return !written && this.holdsText(d.initializer);
  }

  private receivesText(p: ts.ParameterDeclaration): boolean {
    const o = outer(p.parent);
    if (!ts.isIdentifier(p.name) || !ts.isCallExpression(o.parent)) return false;
    const list = iteratedBy(o.parent, o);
    return list !== undefined && (p.parent.parameters[0] !== p || this.holdsText(list.of));
  }

  /** What every use of an array or object puts into it; `undefined` once it leaves our sight. */
  private contents(b: Binding): Trusted | undefined {
    // A text read from an object can be handed over; an array inside it could be added to.
    const read = this.holdsOnlyText(b) ? FIXED : undefined;
    return join(
      referencesOf(b).map((id) => {
        let n = outer(id);
        let last: ts.Node | undefined;
        while (isAccess(n.parent) && n.parent.expression === n) {
          last = n.parent;
          n = outer(n.parent);
        }
        const p = n.parent;
        const write = last ? writeAt(last) : undefined;
        if (write) {
          const key =
            last && ts.isElementAccessExpression(last) ? this.of(last.argumentExpression) : FIXED;
          const value =
            write.kind === 'value'
              ? this.of(write.value)
              : write.kind === 'number'
                ? FIXED
                : undefined;
          return join([key, value]);
        }
        if (writeAt(id)) return FIXED; // Already counted as an assignment of the variable.
        if (ts.isCallExpression(p) && p.expression === n) {
          if (!last || !ts.isPropertyAccessExpression(last)) return undefined;
          const method = last.name.text;
          if (READS.has(method)) return FIXED;
          if (!ADDS.has(method)) return undefined;
          return join(p.arguments.map((a) => this.of(ts.isSpreadElement(a) ? a.expression : a)));
        }
        if (ts.isCallExpression(p)) {
          const f = p.expression;
          const passive =
            ts.isPropertyAccessExpression(f) &&
            (['Object', 'Array', 'JSON', 'console'].some((g) => isGlobal(f.expression, g))
              ? f.name.text !== 'assign' && !f.name.text.startsWith('define')
              : ['query', 'execute', 'includes', 'concat', 'push'].includes(f.name.text));
          return passive ? FIXED : last ? read : undefined;
        }
        if (ts.isVariableDeclaration(p) && p.initializer === n) return this.alias(p.name);
        if (ts.isReturnStatement(p) || ts.isArrowFunction(p) || ts.isNewExpression(p)) {
          return last ? read : undefined;
        }
        if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
          return isExported(p.parent) ? FIXED : last ? read : undefined;
        }
        if (ts.isBinaryExpression(p) && p.right === n && writeAt(p.left)) {
          return isExported(n) ? FIXED : last ? read : undefined;
        }
        return FIXED;
      }),
    );
  }

  /** `const other = list` and `const { list } = object` can modify the original too. */
  private alias(name: ts.BindingName): Trusted | undefined {
    if (!ts.isIdentifier(name)) {
      return join(name.elements.map((e) => (ts.isBindingElement(e) ? this.alias(e.name) : FIXED)));
    }
    const b = namesOf(name.getSourceFile())
      .bindings.get(name.text)
      ?.find((x) => x.declarations.some((d) => (d as ts.VariableDeclaration).name === name));
    if (!b) return undefined;
    if (this.active.has(b)) return FIXED;
    this.active.add(b);
    try {
      return this.contents(b);
    } finally {
      this.active.delete(b);
    }
  }

  private member(e: ts.PropertyAccessExpression | ts.ElementAccessExpression): Trusted | undefined {
    const object = bare(e.expression);
    if (object.kind === ts.SyntaxKind.ThisKeyword && ts.isPropertyAccessExpression(e)) {
      return this.field(e);
    }
    return this.of(object);
  }

  /** `this.table` of a field that only the class can assign. */
  private field(e: ts.PropertyAccessExpression): Trusted | undefined {
    let n: ts.Node = e;
    while (n.parent && !ts.isClassLike(n)) {
      // `this` of a plain function inside a method is something else.
      if (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)) return undefined;
      n = n.parent;
    }
    if (!ts.isClassLike(n)) return undefined;
    const name = e.name.text;
    const field = n.members.find(
      (m): m is ts.PropertyDeclaration => ts.isPropertyDeclaration(m) && m.name.getText() === name,
    );
    const own =
      field &&
      (ts.isPrivateIdentifier(field.name) ||
        field.modifiers?.some(
          (m) =>
            m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ReadonlyKeyword,
        ));
    if (!own || !field.initializer) return undefined;
    const init = bare(field.initializer);
    if (!ts.isLiteralExpression(init) && !ts.isTemplateExpression(init)) return undefined;
    const writes: Write[] = [];
    const visit = (x: ts.Node): void => {
      if (ts.isPropertyAccessExpression(x) && x.name.text === name) {
        const w = writeAt(x);
        if (w) writes.push(w);
      }
      ts.forEachChild(x, visit);
    };
    visit(n.getSourceFile());
    return writes.length === 0 ? this.of(init) : undefined;
  }

  private call(e: ts.CallExpression): Trusted | undefined {
    const f = bare(e.expression);
    const args = e.arguments.map((a) => (ts.isSpreadElement(a) ? a.expression : a));
    const [first] = args;
    if (isGlobal(f, 'String') || isGlobal(f, 'Array')) return join(args.map((a) => this.of(a)));
    if (isGlobal(f, 'Boolean')) return FIXED;
    if (this.quotesName(f)) return { quoted: true, marks: false };
    if (!ts.isPropertyAccessExpression(f)) return this.returned(f);

    const method = f.name.text;
    const on = bare(f.expression);
    if (isGlobal(on, 'Object')) {
      return ['keys', 'values', 'entries', 'freeze'].includes(method) && first
        ? this.of(first)
        : undefined;
    }
    if (isGlobal(on, 'Array') && method === 'from') {
      return args[1] ? this.returned(args[1]) : first && this.of(first);
    }
    if (method === 'toFixed') return FIXED;
    // Whatever the array held, every element is replaced.
    if (method === 'fill') return args.length === 1 && first ? this.of(first) : undefined;
    if (method === 'map' || method === 'flatMap') return first && this.returned(first);
    if (!PURE.has(method)) return undefined;
    const receiver = this.of(on);
    if (method === 'filter' || method === 'find' || method === 'some' || method === 'sort') {
      return receiver;
    }
    if (receiver?.quoted && CUTS.has(method)) return undefined;
    // `text.replace(pattern, replacement)`: what is searched for does not reach the result.
    const used = method.startsWith('replace') ? args.slice(1) : POSITIONAL.has(method) ? [] : args;
    return join([
      receiver,
      ...used.map((a) => {
        const callback = functionOf(a);
        return callback ? this.returned(callback) : this.of(a);
      }),
    ]);
  }

  private returned(callee: ts.Expression | Func): Trusted | undefined {
    const f = ts.isFunctionDeclaration(callee) ? callee : functionOf(callee);
    if (!f) {
      const e = callee as ts.Expression;
      if (['Number', 'parseInt', 'parseFloat', 'Boolean'].some((n) => isGlobal(e, n))) return FIXED;
      return this.quotesName(e) ? { quoted: true, marks: false } : undefined;
    }
    if (this.active.has(f)) return FIXED;
    this.active.add(f);
    try {
      const returns = returnsOf(f);
      return returns && join(returns.map((r) => this.of(r)));
    } finally {
      this.active.delete(f);
    }
  }

  /**
   * The driver's functions for quoting a name. Those for values are not here: `escape` of mysql2
   * turns an object into SQL (ADR-020) and older `escapeLiteral` of pg does not check its input.
   */
  private quotesName(f: ts.Expression): boolean {
    if (ts.isIdentifier(f)) {
      return f.text === 'escapeIdentifier' && moduleOf(f) === 'pg';
    }
    if (!ts.isPropertyAccessExpression(f)) return false;
    const on = bare(f.expression);
    if (f.name.text === 'ident') return moduleOf(on) === 'pg-format';
    if (f.name.text !== 'escapeId' && f.name.text !== 'escapeIdentifier') return false;
    return on.getText() === this.receiver || DRIVERS.has(moduleOf(on) ?? '');
  }
}

/** `x.replace(/"/g, '""')` and `x.replaceAll('"', '""')`, for the quote `q`. */
function doubles(expression: ts.Expression, q: string): boolean {
  const e = bare(expression);
  if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return false;
  const [pattern, replacement] = e.arguments;
  if (!pattern || !replacement || !ts.isStringLiteralLike(replacement)) return false;
  const method = e.expression.name.text;
  const all =
    (method === 'replaceAll' && ts.isStringLiteralLike(pattern) && pattern.text === q) ||
    (['replace', 'replaceAll'].includes(method) &&
      ts.isRegularExpressionLiteral(pattern) &&
      pattern.text === `/${q}/g`);
  return all && replacement.text === q + q;
}

/** `module.exports = …` and `exports.name = …`. */
function isExported(value: ts.Node): boolean {
  const o = outer(value);
  return (
    ts.isBinaryExpression(o.parent) &&
    o.parent.right === o &&
    /^(module\.)?exports\b/.test(o.parent.left.getText())
  );
}

/** Whether text placed after `before` would fall inside a quoted string or name. */
function insideQuotes(before: string): boolean {
  let open = '';
  for (const c of before) {
    if (open) open = c === open ? '' : open;
    else if (c === "'" || c === '"' || c === '`') open = c;
  }
  return open !== '';
}

/**
 * Whether no interpolation of a query can carry outside input: each one is text written in the
 * file, a number, or a name quoted by the driver outside any other quotes.
 */
export function isFixedQuery(
  call: ts.CallExpression,
  parts: readonly string[],
  expressions: readonly ts.Expression[],
  nameQuote: '"' | '`',
): boolean {
  const receiver = ts.isPropertyAccessExpression(call.expression)
    ? bare(call.expression.expression).getText()
    : '';
  return expressions.every((e, i) => {
    const value = new Origin(receiver, nameQuote).of(e);
    return value !== undefined && !(value.quoted && insideQuotes(parts.slice(0, i + 1).join(' ')));
  });
}

/**
 * Whether `test` holds for anything the value of `e` may come from: `e` itself, what its variables
 * and properties are assigned, what local functions return and, for a parameter, what the calls in
 * the file pass. Results of a query are not followed back into the query.
 */
export function derivesFrom(e: ts.Node, test: (n: ts.Node) => boolean): boolean {
  const seen = new Set<ts.Node>();
  const any = (nodes: readonly (ts.Node | undefined)[]): boolean =>
    nodes.some((n) => n !== undefined && follow(n));

  const follow = (n: ts.Node): boolean => {
    if (seen.has(n) || seen.size > MAX_STEPS) return false;
    seen.add(n);
    if (test(n)) return true;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      if (['query', 'execute'].includes(n.expression.name.text)) return false;
    }
    if (ts.isIdentifier(n) && isReference(n)) {
      const b = bindingOf(n);
      if (b && binding(b)) return true;
    }
    if (isAccess(n) && property(n)) return true;
    return ts.forEachChild(n, (child) => follow(child) || undefined) ?? false;
  };

  const binding = (b: Binding): boolean =>
    b.declarations.some((d) => {
      if (seen.has(d)) return false;
      seen.add(d);
      const f = ts.isFunctionDeclaration(d)
        ? d
        : ts.isVariableDeclaration(d) && d.initializer
          ? bare(d.initializer)
          : undefined;
      if (f && isFunc(f)) return any(returnsOf(f) ?? []);
      let source: ts.Node = d;
      while (ts.isBindingElement(source)) source = source.parent.parent;
      if (ts.isParameter(source)) return any(received(source));
      if (!ts.isVariableDeclaration(source)) return false;
      const loop = source.parent.parent;
      return any([source.initializer, ts.isForOfStatement(loop) ? loop.expression : undefined]);
    }) || any(writesOf(b).map((w) => (w.kind === 'value' ? w.value : undefined)));

  const received = (p: ts.ParameterDeclaration): (ts.Node | undefined)[] => {
    const f = p.parent;
    if (!isFunc(f)) return [];
    const o = outer(f);
    if (ts.isCallExpression(o.parent)) return [iteratedBy(o.parent, o)?.of];
    const name = ts.isFunctionDeclaration(f)
      ? f.name
      : ts.isVariableDeclaration(o.parent)
        ? o.parent.name
        : undefined;
    if (!name || !ts.isIdentifier(name)) return [];
    return (namesOf(f.getSourceFile()).references.get(name.text) ?? []).map((id) => {
      const call = outer(id).parent;
      return ts.isCallExpression(call) && call.expression !== id.parent
        ? call.arguments[f.parameters.indexOf(p)]
        : undefined;
    });
  };

  const property = (x: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
    let root: ts.Expression = x;
    while (isAccess(root)) root = bare(root.expression);
    if (!ts.isIdentifier(root)) return false;
    const path = x.getText();
    return any(
      (namesOf(x.getSourceFile()).references.get(root.text) ?? []).map((id) => {
        let n: ts.Node = outer(id);
        while (isAccess(n.parent) && n.parent.expression === n && n.getText() !== path)
          n = n.parent;
        const w = n.getText() === path ? writeAt(n) : undefined;
        return w?.kind === 'value' ? w.value : undefined;
      }),
    );
  };

  return follow(e);
}
