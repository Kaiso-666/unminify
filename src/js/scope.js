// Scope analysis: every binding + reference, so renames are binding-exact, never textual.
// Two phases: declare scopes/bindings, then resolve references through the scope chain.

import { KEYWORDS } from './lexer.js';

const FUNCISH = new Set(['function', 'program', 'class-static']);

class Scope {
  constructor(parent, kind, node) {
    this.parent = parent;
    this.kind = kind;
    this.node = node;
    this.names = new Map();
  }
}

export function analyze(program) {
  const root = new Scope(null, 'program', program);
  const bindings = [];
  const bindingIds = new WeakSet();
  const bindingOf = new Map();
  const parent = new Map();
  const scopeOf = new Map();
  const nodes = [];

  const varScope = (s) => {
    for (let x = s; x; x = x.parent) if (FUNCISH.has(x.kind)) return x;
    return root;
  };

  const declare = (scope, id, kind, parentNode) => {
    if (!id || id.type !== 'Identifier') return null;
    let b = scope.names.get(id.name);
    if (b) {
      b.ids.push(id);
    } else {
      b = { name: id.name, kind, scope, ids: [], refs: [], idx: bindings.length };
      bindings.push(b);
      scope.names.set(id.name, b);
      b.ids.push(id);
    }
    bindingIds.add(id);
    bindingOf.set(id, b);
    scopeOf.set(id, scope);
    if (parentNode) parent.set(id, parentNode);
    return b;
  };

  // collect pattern bindings; returns default-value expressions to visit after declaration
  const declarePattern = (pat, scope, kind, owner, acc = []) => {
    if (!pat) return acc;
    switch (pat.type) {
      case 'Identifier':
        declare(scope, pat, kind, owner);
        break;
      case 'ObjectPattern':
        for (const p of pat.properties) {
          if (p.type === 'RestElement') declarePattern(p.argument, scope, kind, p, acc);
          else { if (p.computed) acc.push(p.key); declarePattern(p.value, scope, kind, p, acc); }
        }
        break;
      case 'ArrayPattern':
        for (const el of pat.elements) declarePattern(el, scope, kind, pat, acc);
        break;
      case 'AssignmentPattern':
        declarePattern(pat.left, scope, kind, pat, acc);
        acc.push(pat.right);
        break;
      case 'RestElement':
        declarePattern(pat.argument, scope, kind, pat, acc);
        break;
      default:
        acc.push(pat);
    }
    return acc;
  };

  const newScope = (s, kind, node) => new Scope(s, kind, node);

  const params = (list, fs) => {
    const extra = [];
    for (const p of list) declarePattern(p, fs, 'param', null, extra);
    for (const x of extra) visit(x, fs);
  };

  const visit = (node, scope) => {
    if (!node || typeof node.type !== 'string') return;
    nodes.push(node);
    scopeOf.set(node, scope);

    const go = (child, s = scope) => visit(child, s);
    const goList = (list, s = scope) => { if (list) for (const c of list) go(c, s); };

    switch (node.type) {
      case 'Program':
        goList(node.body);
        break;

      case 'BlockStatement': {
        const bs = newScope(scope, 'block', node);
        goList(node.body, bs);
        break;
      }

      case 'ExpressionStatement':
        go(node.expression);
        break;

      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? varScope(scope) : scope;
        const defaults = [];
        for (const d of node.declarations) declarePattern(d.id, target, node.kind, d, defaults);
        for (const d of node.declarations) if (d.init) go(d.init);
        goList(defaults);
        break;
      }

      case 'FunctionDeclaration': {
        if (node.id) declare(scope, node.id, 'function', node);
        const fs = newScope(scope, 'function', node);
        params(node.params, fs);
        if (node.body) go(node.body, fs);
        break;
      }

      case 'FunctionExpression': {
        const fs = newScope(scope, 'function', node);
        if (node.id) declare(fs, node.id, 'function-name', node);
        params(node.params, fs);
        if (node.body) go(node.body, fs);
        break;
      }

      case 'ArrowFunctionExpression': {
        const fs = newScope(scope, 'arrow', node);
        params(node.params, fs);
        go(node.body, fs);
        break;
      }

      case 'ClassDeclaration':
      case 'ClassExpression': {
        if (node.type === 'ClassDeclaration' && node.id) declare(scope, node.id, 'class', node);
        if (node.superClass) go(node.superClass);
        const cs = newScope(scope, 'class', node);
        if (node.id) declare(cs, node.id, 'class-name', node);
        if (node.body) for (const m of node.body.body) go(m, cs);
        break;
      }

      case 'MethodDefinition':
      case 'PropertyDefinition': {
        if (node.computed) go(node.key);
        if (node.value) go(node.value);
        break;
      }

      case 'StaticBlock': {
        const fs = newScope(scope, 'class-static', node);
        goList(node.body, fs);
        break;
      }

      case 'Property':
        if (node.computed) go(node.key);
        go(node.value);
        break;

      case 'ObjectExpression':
        goList(node.properties);
        break;

      case 'ObjectPattern':
      case 'ArrayPattern':
      case 'AssignmentPattern':
        // reached only for assignment targets, not declarations
        goList(node.properties || node.elements);
        if (node.left) go(node.left);
        if (node.right) go(node.right);
        if (node.argument) go(node.argument);
        break;

      case 'RestElement':
        if (node.argument) go(node.argument);
        break;

      case 'AssignmentExpression':
        go(node.left);
        go(node.right);
        break;

      case 'UpdateExpression':
      case 'UnaryExpression':
      case 'AwaitExpression':
      case 'YieldExpression':
      case 'SpreadElement':
      case 'ChainExpression':
      case 'ParenthesizedExpression':
        go(node.argument || node.expression);
        break;

      case 'BinaryExpression':
      case 'LogicalExpression':
        go(node.left);
        go(node.right);
        break;

      case 'ConditionalExpression':
        go(node.test); go(node.consequent); go(node.alternate);
        break;

      case 'CallExpression':
      case 'NewExpression':
        go(node.callee);
        goList(node.arguments);
        break;

      case 'MemberExpression':
        go(node.object);
        if (node.computed) go(node.property);
        break;

      case 'TaggedTemplateExpression':
        go(node.tag); go(node.quasi);
        break;

      case 'TemplateLiteral':
        goList(node.expressions);
        break;

      case 'SequenceExpression':
        goList(node.expressions);
        break;

      case 'IfStatement':
        go(node.test); go(node.consequent); if (node.alternate) go(node.alternate);
        break;

      case 'ForStatement': {
        const fs = newScope(scope, 'block', node);
        if (node.init) go(node.init, fs);
        if (node.test) go(node.test, fs);
        if (node.update) go(node.update, fs);
        if (node.body) go(node.body, fs);
        break;
      }

      case 'ForInStatement':
      case 'ForOfStatement': {
        const fs = newScope(scope, 'block', node);
        if (node.left.type === 'VariableDeclaration') go(node.left, fs);
        else go(node.left, fs);
        go(node.right, fs);
        go(node.body, fs);
        break;
      }

      case 'WhileStatement':
      case 'DoWhileStatement':
        go(node.test); go(node.body);
        break;

      case 'SwitchStatement': {
        go(node.discriminant);
        const ss = newScope(scope, 'block', node);
        for (const c of node.cases) {
          if (c.test) go(c.test, ss);
          goList(c.consequent, ss);
        }
        break;
      }

      case 'TryStatement':
        go(node.block);
        if (node.handler) go(node.handler);
        if (node.finalizer) go(node.finalizer);
        break;

      case 'CatchClause': {
        const cs = newScope(scope, 'catch', node);
        const extra = declarePattern(node.param, cs, 'catch', node, []);
        goList(extra, cs);
        if (node.body) go(node.body, cs);
        break;
      }

      case 'ReturnStatement':
      case 'ThrowStatement':
        if (node.argument) go(node.argument);
        break;

      case 'LabeledStatement':
        go(node.body);
        break;

      case 'WithStatement':
        go(node.object); go(node.body);
        break;

      case 'ImportDeclaration':
        for (const sp of node.specifiers) go(sp);
        break;

      case 'ImportSpecifier':
      case 'ImportDefaultSpecifier':
      case 'ImportNamespaceSpecifier':
        if (node.local) declare(scope, node.local, 'import', node);
        break;

      case 'ExportNamedDeclaration':
        if (node.declaration) go(node.declaration);
        for (const sp of node.specifiers || []) go(sp);
        break;

      case 'ExportSpecifier':
        if (node.local) go(node.local);
        break;

      case 'ExportDefaultDeclaration':
        go(node.declaration);
        break;

      case 'ExportAllDeclaration':
        break;

      default: {
        // unknown node (JSX etc.): keep scope structure, walk node-valued fields
        for (const k of Object.keys(node)) {
          const v = node[k];
          if (!v || typeof v !== 'object') continue;
          if (Array.isArray(v)) goList(v);
          else if (typeof v.type === 'string') go(v);
        }
      }
    }
  };

  visit(program, root);

  // parent map for every node
  for (const n of nodes) {
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === 'string' && !parent.has(c)) parent.set(c, n);
      } else if (typeof v.type === 'string' && !parent.has(v)) parent.set(v, n);
    }
  }

  const resolve = (scope, name) => {
    for (let s = scope; s; s = s.parent) {
      const b = s.names.get(name);
      if (b) return b;
    }
    return null;
  };

  for (const n of nodes) {
    if (n.type !== 'Identifier' || bindingIds.has(n)) continue;
    const p = parent.get(n);
    if (!p) continue;
    if (p.type === 'MemberExpression' && p.property === n && !p.computed) continue;
    if (p.type === 'Property' && p.key === n && !p.computed) continue;
    if (p.type === 'MethodDefinition' && p.key === n && !p.computed) continue;
    if (p.type === 'PropertyDefinition' && p.key === n && !p.computed) continue;
    if (p.type === 'LabeledStatement' && p.label === n) continue;
    if ((p.type === 'BreakStatement' || p.type === 'ContinueStatement') && p.label === n) continue;
    if (p.type === 'ImportSpecifier' && p.imported === n && p.local !== n) continue;
    if (p.type === 'ImportDefaultSpecifier' || p.type === 'ImportNamespaceSpecifier') continue;
    if (p.type === 'ExportSpecifier' && p.exported === n && p.local !== n) continue;
    if (p.type === 'MetaProperty') continue;
    if ((p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' || p.type === 'ClassDeclaration' || p.type === 'ClassExpression') && p.id === n) continue;
    const scope = scopeOf.get(n) || scopeOf.get(p) || root;
    const b = resolve(scope, n.name);
    if (!b) continue;
    b.refs.push(n);
    bindingOf.set(n, b);
  }

  return { root, bindings, bindingOf, bindingIds, parent, scopeOf, nodes, locked: apiLocked(program) };
}

function collectLocked(expr, out) {
  if (!expr) return;
  switch (expr.type) {
    case 'Identifier':
      out.add(expr.name);
      break;
    case 'ObjectExpression':
      for (const p of expr.properties) {
        // only shorthand values ARE the exported binding; `{key: value}` keeps `key` regardless
        if (p.type === 'SpreadElement') collectLocked(p.argument, out);
        else if (p.shorthand) collectLocked(p.value, out);
      }
      break;
    case 'ArrayExpression':
      for (const e of expr.elements) collectLocked(e, out);
      break;
    case 'AssignmentExpression':
      collectLocked(expr.right, out);
      break;
    case 'CallExpression':
      for (const a of expr.arguments) collectLocked(a, out);
      break;
    case 'ConditionalExpression':
      collectLocked(expr.consequent, out);
      collectLocked(expr.alternate, out);
      break;
    case 'LogicalExpression':
      collectLocked(expr.left, out);
      collectLocked(expr.right, out);
      break;
  }
}

export function apiLocked(program) {
  const locked = new Set();
  const declNames = (d, out) => {
    const add = (pat) => {
      if (!pat) return;
      if (pat.type === 'Identifier') out.add(pat.name);
      else if (pat.type === 'ObjectPattern') pat.properties.forEach((p) => add(p.value || p.argument));
      else if (pat.type === 'ArrayPattern') pat.elements.forEach(add);
      else if (pat.type === 'AssignmentPattern') add(pat.left);
      else if (pat.type === 'RestElement') add(pat.argument);
    };
    if (!d) return;
    if (d.type === 'VariableDeclaration') d.declarations.forEach((x) => add(x.id));
    else add(d.id);
  };

  for (const st of program.body) {
    if (st.type === 'ExportNamedDeclaration') {
      if (st.declaration) declNames(st.declaration, locked);
      for (const sp of st.specifiers || []) if (sp.local) locked.add(sp.local.name);
    } else if (st.type === 'ExpressionStatement' && st.expression.type === 'AssignmentExpression') {
      const m = moduleRoot(st.expression.left);
      if (m) collectLocked(st.expression.right, locked);
    } else if (st.type === 'ImportDeclaration') {
      // imports keep their local name? no: rename is safe as long as specifier rewrites; not locked
    }
  }
  // exported declarations nested in `export default` are not name-locked
  return locked;
}

function moduleRoot(left) {
  let n = left;
  while (n && n.type === 'MemberExpression') {
    if (!n.computed && n.property.type === 'Identifier') {
      if (['exports', 'module', 'window', 'globalThis', 'global', 'self'].includes(n.property.name)) return true;
    }
    n = n.object;
  }
  return n && n.type === 'Identifier' && ['exports', 'module', 'window', 'globalThis', 'global', 'self'].includes(n.name);
}

export function isReserved(name) {
  return KEYWORDS.has(name);
}
