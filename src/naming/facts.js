// Evidence extraction: what does the code actually do with each binding?
// Everything here is syntactic + API-shape inference. No execution, no model.

import { analyze } from '../js/scope.js';
import { API, ARRAY_METHODS, PROMISE_METHODS, PROP_NOUN, EVENT_NAMES, lookupChain, splitWords, isMangled } from './vocab.js';

const ARITH = new Set(['+', '-', '*', '/', '%', '**', '<<', '>>', '>>>', '&', '|', '^']);
const COMPARE = new Set(['==', '===', '!=', '!==', '<', '>', '<=', '>=', 'instanceof', 'in']);
const STRING_METHODS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'split', 'replace', 'replaceAll', 'startsWith', 'endsWith', 'includes', 'slice', 'substring', 'padStart', 'padEnd', 'concat']);
const NUMBER_METHODS = new Set(['toFixed', 'toPrecision']);
const DOM_STRINGS = new Set(['click', 'input', 'change', 'submit', 'keydown', 'keyup']);

export function unitFacts(ast) {
  const info = analyze(ast);
  const facts = new Map();
  const ownerFn = new Map();

  const up = (node, n = 1) => {
    let cur = node;
    for (let i = 0; i < n && cur; i++) cur = info.parent.get(cur);
    return cur || null;
  };

  const nearestFn = (node) => {
    let cur = info.parent.get(node);
    for (let i = 0; i < 8 && cur; i++) {
      if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(cur.type)) return cur;
      cur = info.parent.get(cur);
    }
    return null;
  };

  for (const b of info.bindings) {
    const declId = b.ids[0];
    const p = info.parent.get(declId);
    const f = {
      name: b.name, kind: b.kind, scopeKind: b.scope.kind, refs: b.refs.length,
      program: b.scope.kind === 'program', binding: b, declId,
      type: 'unknown', nouns: new Set(), propsRead: new Set(), propsWritten: new Set(),
      chain: null, api: null, literal: undefined, string: null, number: undefined, bool: undefined,
      paramIndex: -1, ownerFn: null, fnNode: null, fn: null, cls: null,
      importedName: null, importedFrom: null,
      eventHandler: false, eventName: null, callbackRole: null,
      accumulator: false, counter: false, indexLike: false,
      booleanUse: false, numericUse: false, stringUse: false, arrayUse: false, called: false,
      constructed: false, returned: false, reassigned: false, mutated: false, comparedLiteral: null,
      callRole: null, storageKey: null, selector: null, url: null,
      chainCalls: new Set(), throws: 0, awaits: 0, news: 0,
      returnTypes: new Set(), methods: [], extendsName: null, fieldCount: 0,
      mangled: isMangled(b.name),
    };

    // declaration shape
    if (p && p.type === 'ImportSpecifier') {
      f.importedName = p.imported && (p.imported.name || p.imported.value);
      f.importedFrom = up(declId, 2) && up(declId, 2).source ? up(declId, 2).source.value : null;
    } else if (p && (p.type === 'ImportDefaultSpecifier' || p.type === 'ImportNamespaceSpecifier')) {
      f.importedName = p.type === 'ImportDefaultSpecifier' ? 'default' : '*';
      const decl = up(declId, 1);
      f.importedFrom = decl && decl.source ? decl.source.value : null;
    } else if (p && p.type === 'VariableDeclarator') {
      const ex = exprInfo(p.init, info);
      Object.assign(f, { type: ex.type, chain: ex.chain, api: ex.api, literal: ex.literal, string: ex.string });
      mergeNouns(f.nouns, ex.nouns);
      if (ex.literal !== undefined) {
        if (typeof ex.literal === 'number') f.number = ex.literal;
        if (typeof ex.literal === 'boolean') f.bool = ex.literal;
      }
      if (p.init && ['FunctionExpression', 'ArrowFunctionExpression'].includes(p.init.type)) f.fnNode = p.init;
      if (p.init && p.init.type === 'CallExpression' && p.init.callee.type === 'Identifier') f.initCallName = p.init.callee.name;
      if (p.init && p.init.type === 'BinaryExpression') f.binary = p.init.operator;
      if (p.init && p.init.type === 'CallExpression' && p.init.arguments[0] && p.init.arguments[0].type === 'Literal') {
        const api = lookupChain(chainOf(p.init.callee));
        if (api && api.role === 'selector' && typeof p.init.arguments[0].value === 'string') f.selector = p.init.arguments[0].value;
        if (api && api.role === 'storageKey' && typeof p.init.arguments[0].value === 'string') f.storageKey = p.init.arguments[0].value;
      }
      if (p.init && p.init.type === 'Literal' && typeof p.init.value === 'string') {
        const s = p.init.value;
        f.string = s;
        if (/^https?:\/\//.test(s)) f.url = s;
        else if (/^[#.]?[A-Za-z][\w-]*$/.test(s) && !s.includes(' ')) f.selector = s;
      }
    } else if (p && ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(p.type)) {
      if (p.id === declId) f.fnNode = p;          // params are not functions
    } else if (p && p.type === 'VariableDeclarator' && p.init && ['FunctionExpression', 'ArrowFunctionExpression'].includes(p.init.type)) {
      if (b.kind !== 'param') f.fnNode = p.init;
    } else if (p && p.type === 'ClassDeclaration') {
      if (p.id === declId || b.kind === 'class') f.fnNode = p;
    }

    if (!f.fnNode && ['function', 'class', 'param'].includes(b.kind)) {
      const fn = nearestFn(declId);
      if (fn) f.ownerFn = fn;
    }
    if (b.kind === 'param' && f.ownerFn) {
      const ownerParent = info.parent.get(f.ownerFn);
      if (ownerParent && ownerParent.type === 'MethodDefinition' && ownerParent.key && ownerParent.key.type === 'Identifier') f.ownerMethod = ownerParent.key.name;
      const idx = f.ownerFn.params.findIndex((param) => param === declId || (param.start <= declId.start && param.end >= declId.end));
      f.paramIndex = idx;
    }
    if (b.kind === 'catch') f.type = 'error';
    if (f.fnNode && f.fnNode.type === 'ClassDeclaration') {
      f.cls = classFacts(f.fnNode);
      f.methods = f.cls.methods;
      f.extendsName = f.cls.extendsName;
      f.fieldCount = f.cls.fieldCount;
    }
    if (f.fnNode && f.fnNode.params && f.fnNode.type !== 'ClassDeclaration') {
      f.fn = fnFacts(f.fnNode, info);
      for (const t of f.fn.returnTypes) f.returnTypes.add(t);
    }

    facts.set(b, f);
  }

  // ownership links: function node -> its binding, and params grouped by their function
  const paramsOfFn = new Map();
  for (const [b, f] of facts) {
    if (f.fnNode && f.fnNode.type !== 'ClassDeclaration') ownerFn.set(f.fnNode, b);
    if (f.ownerFn) {
      if (!paramsOfFn.has(f.ownerFn)) paramsOfFn.set(f.ownerFn, []);
      paramsOfFn.get(f.ownerFn).push(f);
    }
  }

  // a function used as an event handler determines the first param of its handler
  const annotateParams = (fnNode, role) => {
    const list = paramsOfFn.get(fnNode) || [];
    for (const pf of list) {
      if (pf.paramIndex === 0) pf.callRole = pf.callRole || role;
      if (pf.paramIndex === 1 && role === 'arrayCallback') pf.callRole = pf.callRole || 'callbackIndex';
      if (pf.paramIndex === 2 && role === 'arrayCallback') pf.callRole = pf.callRole || 'callbackArray';
    }
  };

  // annotate params of functions used as handlers/callbacks
  for (const [b, f] of facts) {
    for (const r of b.refs) {
      const p = info.parent.get(r);
      if (!p || p.type !== 'CallExpression') continue;
      const idx = p.arguments.indexOf(r);
      if (idx < 0) continue;
      const chain = chainOf(p.callee);
      const role = argRole(chain, idx, p.arguments[0]);
      if (role) {
        f.callRole = role;
        if (role === 'eventHandler') {
          f.eventHandler = true;
          const lit = p.arguments[0];
          if (lit && lit.type === 'Literal' && typeof lit.value === 'string') {
            f.eventName = EVENT_NAMES[lit.value] ? lit.value : null;
          }
          if (f.fnNode) annotateParams(f.fnNode, 'event');
        }
        if (role === 'arrayCallback' && f.fnNode) annotateParams(f.fnNode, 'arrayCallback');
        if (role === 'promiseValue' && f.fnNode) annotateParams(f.fnNode, 'promiseValue');
        if (role === 'callback' && f.fnNode) annotateParams(f.fnNode, 'callback');
      }
    }
  }

  // inline callbacks have no binding of their own: annotate their params by scan
  for (const node of info.nodes) {
    if (node.type !== 'CallExpression') continue;
    const chain = chainOf(node.callee);
    if (!chain || !chain.length) continue;
    const last = chain[chain.length - 1];
    let role = null;
    let cb = null;
    if (last === 'addEventListener' || last === 'removeEventListener') { role = 'eventHandler'; cb = node.arguments[1]; }
    else if (last === 'setTimeout' || last === 'setInterval') { role = 'callback'; cb = node.arguments[0]; }
    else if (ARRAY_METHODS.has(last)) { role = 'arrayCallback'; cb = node.arguments[0]; }
    else if (PROMISE_METHODS.has(last)) { role = last === 'catch' ? 'error' : 'promiseValue'; cb = node.arguments[0]; }
    if (!role || !cb) continue;
    let fnNode = null;
    if (cb.type === 'FunctionExpression' || cb.type === 'ArrowFunctionExpression') fnNode = cb;
    else if (cb.type === 'Identifier') {
      const bb = info.bindingOf.get(cb);
      const bf = bb && facts.get(bb);
      if (bf && bf.fnNode) fnNode = bf.fnNode;
    }
    if (fnNode) annotateParams(fnNode, role === 'eventHandler' ? 'event' : role);
  }

  // usage evidence
  for (const [b, f] of facts) {
    for (const r of b.refs) {
      const p = info.parent.get(r);
      if (!p) continue;
      const gp = info.parent.get(p);

      if (p.type === 'MemberExpression' && p.object === r) {
        if (!p.computed && p.property.type === 'Identifier') {
          f.propsRead.add(p.property.name);
          if (p.property.name === 'length') f.arrayUse = true;
          if (p.property.name === 'checked') f.type = f.type === 'unknown' ? 'boolean' : f.type;
        } else f.indexLike = true;
        continue;
      }
      if (p.type === 'MemberExpression' && p.property === r && !p.computed) continue;

      if (p.type === 'CallExpression' && p.callee === r) { f.called = true; f.chainCalls.add('self'); }
      if (p.type === 'NewExpression' && p.callee === r) f.constructed = true;

      if (p.type === 'CallExpression' && p.arguments.includes(r)) {
        const idx = p.arguments.indexOf(r);
        const chain = chainOf(p.callee);
        const role = argRole(chain, idx, p.arguments[0]);
        if (role) f.callRole = f.callRole || role;
        const api = lookupChain(chain);
        if (api && api.matched === 'JSON.parse') f.stringUse = true;
      }

      if ((p.type === 'BinaryExpression' || p.type === 'LogicalExpression')) {
        const other = p.left === r ? p.right : p.left;
        const ot = exprInfo(other, info);
        if (p.operator === '+') {
          if (ot.type === 'string' || (other.type === 'Literal' && typeof other.value === 'string')) f.stringUse = true;
          else f.numericUse = true;
        } else if (ARITH.has(p.operator)) f.numericUse = true;
        if (COMPARE.has(p.operator)) f.booleanUse = true;
        if (other.type === 'Literal' && typeof other.value === 'string') {
          f.comparedLiteral = other.value;
          mergeNouns(f.nouns, wordsOf(other.value));
        }
        const rel = firstIdent(other);
        if (rel && rel !== b.name) f.related = f.related || rel;
      }

      if (p.type === 'AssignmentExpression') {
        if (p.left === r) {
          f.reassigned = true;
          if (p.operator === '+=') f.accumulator = true;
        }
        if (p.left.type === 'MemberExpression' && p.left.object === r && !p.left.computed && p.left.property.type === 'Identifier') {
          f.propsWritten.add(p.left.property.name);
          f.mutated = true;
        }
        if (p.left.type === 'MemberExpression' && p.left.object === r) f.mutated = true;
      }

      if (p.type === 'UpdateExpression' && p.argument === r) f.counter = true;
      if (p.type === 'UnaryExpression' && p.operator === '!') f.booleanUse = true;
      if (p.type === 'TemplateLiteral' || (p.type === 'BinaryExpression' && p.operator === '+')) f.stringUse = f.stringUse || false;

      if (p.type === 'ReturnStatement' && p.argument === r) f.returned = true;
      if (p.type === 'IfStatement' && p.test === r) f.booleanUse = true;
      if (p.type === 'WhileStatement' || p.type === 'DoWhileStatement') f.booleanUse = true;

      if (p.type === 'ForStatement') {
        if (p.test === r || p.update === r || p.init === r) { f.indexLike = true; f.counter = true; }
      }
      if ((p.type === 'ForInStatement' || p.type === 'ForOfStatement') && p.left === r) f.indexLike = true;
      if (p.type === 'Property' && p.value === r) continue;
      if (p.type === 'AssignmentPattern' && p.left === r) continue;
      if (p.type === 'ArrayExpression' || p.type === 'ArrayPattern') continue;
      if (p.type === 'ConditionalExpression' && p.test === r) f.booleanUse = true;

      // storage key / selector / url literal inside a call or property chain
      if (p.type === 'CallExpression' && p.callee.type === 'MemberExpression') {
        const chain = chainOf(p.callee);
        const api = lookupChain(chain);
        if (api && api.role === 'storageKey' && p.arguments[0] === r) {
          const lit = exprInfo(p.arguments[0], info);
          if (lit.string) { f.storageKey = lit.string; mergeNouns(f.nouns, wordsOf(lit.string)); }
        }
        if (api && api.role === 'selector' && p.arguments[0] === r) {
          const lit = exprInfo(p.arguments[0], info);
          if (lit.string) { f.selector = lit.string; mergeNouns(f.nouns, wordsOf(lit.string)); }
        }
      }
    }
  }

  // propagate nouns from referenced bindings into the function's own vocabulary
  const byName = new Map();
  for (const [b, f] of facts) if (!byName.has(b.name)) byName.set(b.name, f);
  for (const [, f] of facts) {
    if (!f.fn) continue;
    for (const name of f.fn.argNames || []) {
      const src = byName.get(name);
      if (!src) continue;
      for (const n of src.nouns) f.nouns.add(n);
      if (src.url) f.url = f.url || src.url;
      if (src.storageKey) f.storageKey = f.storageKey || src.storageKey;
    }
  }

  // function-local facts: storage keys / selectors / urls inside the function body
  for (const [, f] of facts) {
    if (!f.fn) continue;
    if (f.fn.storageKey) { f.storageKey = f.storageKey || f.fn.storageKey; mergeNouns(f.nouns, wordsOf(f.fn.storageKey)); }
    if (f.fn.selector) { f.selector = f.selector || f.fn.selector; mergeNouns(f.nouns, wordsOf(f.fn.selector)); }
  }

  return { info, facts, ownerFn };
}

// ---- expression inference -------------------------------------------------

export function exprInfo(node, info, depth = 0) {
  const out = { type: 'unknown', nouns: new Set(), literal: undefined, string: null, number: undefined, bool: undefined, chain: null, api: null };
  if (!node || depth > 4) return out;

  switch (node.type) {
    case 'Literal':
      out.literal = node.value;
      if (typeof node.value === 'string') { out.type = 'string'; out.string = node.value; mergeNouns(out.nouns, wordsOf(node.value)); }
      else if (typeof node.value === 'number') { out.type = 'number'; out.number = node.value; }
      else if (typeof node.value === 'boolean') { out.type = 'boolean'; out.bool = node.value; }
      else if (node.value === null) out.type = 'null';
      else if (node.regex) out.type = 'regex';
      break;
    case 'TemplateLiteral':
      out.type = 'string';
      for (const q of node.quasis) mergeNouns(out.nouns, wordsOf(q.value.cooked || ''));
      break;
    case 'BinaryExpression': {
      const l = exprInfo(node.left, info, depth + 1);
      const r = exprInfo(node.right, info, depth + 1);
      if (node.operator === '+') {
        if (l.type === 'string' || r.type === 'string') { out.type = 'string'; mergeNouns(out.nouns, l.nouns); mergeNouns(out.nouns, r.nouns); }
        else { out.type = 'number'; mergeNouns(out.nouns, l.nouns); mergeNouns(out.nouns, r.nouns); }
      } else if (COMPARE.has(node.operator) || node.operator === 'instanceof' || node.operator === 'in') out.type = 'boolean';
      else if (ARITH.has(node.operator)) out.type = 'number';
      else out.type = l.type !== 'unknown' ? l.type : r.type;
      break;
    }
    case 'LogicalExpression': {
      const l = exprInfo(node.left, info, depth + 1);
      const r = exprInfo(node.right, info, depth + 1);
      out.type = l.type !== 'unknown' ? l.type : r.type;
      mergeNouns(out.nouns, l.nouns); mergeNouns(out.nouns, r.nouns);
      break;
    }
    case 'UnaryExpression':
      if (node.operator === '!') out.type = 'boolean';
      else if (node.operator === 'typeof') out.type = 'string';
      else if (node.operator === '-' || node.operator === '+') out.type = 'number';
      else if (node.operator === 'void') out.type = 'undefined';
      else { const a = exprInfo(node.argument, info, depth + 1); Object.assign(out, a); }
      break;
    case 'UpdateExpression':
      out.type = 'number';
      break;
    case 'ConditionalExpression': {
      const a = exprInfo(node.consequent, info, depth + 1);
      const b = exprInfo(node.alternate, info, depth + 1);
      out.type = a.type !== 'unknown' && a.type === b.type ? a.type : 'unknown';
      mergeNouns(out.nouns, a.nouns); mergeNouns(out.nouns, b.nouns);
      break;
    }
    case 'ArrayExpression':
      out.type = 'array';
      for (const el of node.elements) mergeNouns(out.nouns, exprInfo(el, info, depth + 1).nouns);
      break;
    case 'ObjectExpression':
      out.type = 'object';
      for (const p of node.properties) {
        if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier') mergeNouns(out.nouns, [p.key.name]);
      }
      break;
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      out.type = 'function';
      break;
    case 'ClassExpression':
      out.type = 'object';
      if (node.id) mergeNouns(out.nouns, wordsOf(node.id.name));
      break;
    case 'NewExpression': {
      const chain = chainOf(node.callee);
      const api = lookupChain(chain);
      const name = chain ? chain[chain.length - 1] : '';
      out.type = api && api.type !== 'undefined' ? api.type : 'object';
      if (name === 'Promise') out.type = 'promise';
      if (name === 'Date') { out.type = 'date'; mergeNouns(out.nouns, ['date']); }
      if (name === 'Error' || /error$/i.test(name)) { out.type = 'error'; mergeNouns(out.nouns, ['error']); }
      if (name === 'URL') { out.type = 'url'; mergeNouns(out.nouns, ['url']); }
      mergeNouns(out.nouns, wordsOf(name));
      if (api) { out.api = api; mergeNouns(out.nouns, wordsOf(api.noun)); }
      break;
    }
    case 'AwaitExpression': {
      const a = exprInfo(node.argument, info, depth + 1);
      Object.assign(out, a, { type: a.type === 'promise' ? 'object' : a.type, awaited: true });
      break;
    }
    case 'CallExpression': {
      const chain = chainOf(node.callee);
      const api = lookupChain(chain);
      out.chain = chain;
      out.api = api;
      if (api) {
        out.type = api.type || 'unknown';
        mergeNouns(out.nouns, wordsOf(api.noun));
        mergeNouns(out.nouns, wordsOf(api.verb));
      } else if (chain) {
        const last = chain[chain.length - 1];
        if (last === 'json') out.type = 'promise';
        else if (last === 'text' && chain.includes('response')) out.type = 'string';
        else if (['map', 'filter', 'slice', 'concat', 'sort', 'flat', 'flatMap'].includes(last)) out.type = 'array';
        else if (['join', 'toString'].includes(last)) out.type = 'string';
        else if (NUMBER_METHODS.has(last)) out.type = 'string';
        else if (STRING_METHODS.has(last)) out.type = 'string';
        else if (last === 'then') out.type = 'promise';
        else mergeNouns(out.nouns, wordsOf(last));
      }
      // arguments can carry the strongest noun (e.g. fetch(`${API}/users`))
      for (const a of node.arguments) {
        const ai = exprInfo(a, info, depth + 1);
        mergeNouns(out.nouns, ai.nouns);
        if (ai.string && !out.string) out.string = ai.string;
      }
      break;
    }
    case 'MemberExpression': {
      const chain = chainOf(node);
      out.chain = chain;
      const api = lookupChain(chain);
      if (api) { out.api = api; out.type = api.type || 'unknown'; mergeNouns(out.nouns, wordsOf(api.noun)); }
      const prop = !node.computed && node.property.type === 'Identifier' ? node.property.name : null;
      if (prop) {
        if (PROP_NOUN[prop]) mergeNouns(out.nouns, wordsOf(PROP_NOUN[prop]));
        else mergeNouns(out.nouns, wordsOf(prop));
        if (prop === 'length') out.type = 'number';
        else if (prop === 'value' || prop === 'textContent' || prop === 'innerText' || prop === 'innerHTML') out.type = 'string';
        else if (prop === 'checked') out.type = 'boolean';
        else if (prop === 'files') out.type = 'array';
      }
      break;
    }
    case 'Identifier':
      mergeNouns(out.nouns, wordsOf(node.name));
      break;
    case 'AssignmentExpression':
      Object.assign(out, exprInfo(node.right, info, depth + 1));
      break;
    case 'SequenceExpression': {
      const last = exprInfo(node.expressions[node.expressions.length - 1], info, depth + 1);
      Object.assign(out, last);
      break;
    }
  }
  return out;
}

function fnFacts(fnNode, info) {
  const out = {
    returnTypes: new Set(), returns: [], chains: [], storageKey: null, selector: null, nouns: new Set(),
    eventNames: [], throws: 0, awaits: 0, news: 0, propWrites: new Set(), params: fnNode.params.length,
    binary: null, hasLoop: false, mutatesParam: false, comparesLength: false, argNames: [],
  };
  const body = fnNode.body;
  const add = (node) => {
    switch (node.type) {
      case 'ReturnStatement': {
        const e = exprInfo(node.argument, info);
        out.returns.push(e);
        out.returnTypes.add(e.type);
        if (node.argument && node.argument.type === 'BinaryExpression' && !out.binary) out.binary = node.argument.operator;
        break;
      }
      case 'ThrowStatement': out.throws++; break;
      case 'AwaitExpression': out.awaits++; break;
      case 'NewExpression': out.news++; break;
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'WhileStatement': out.hasLoop = true; break;
      case 'BinaryExpression': {
        const lenSide = (x) => x && x.type === 'MemberExpression' && !x.computed && x.property.type === 'Identifier' && x.property.name === 'length';
        if (lenSide(node.left) || lenSide(node.right)) out.comparesLength = true;
        break;
      }
      case 'CallExpression': {
        const chain = chainOf(node.callee);
        if (chain) {
          out.chains.push(chain);
          for (const a of node.arguments) {
            for (const n of exprInfo(a, info).nouns) out.nouns.add(n);
            const id = firstIdent(a);
            if (id && !out.argNames.includes(id)) out.argNames.push(id);
          }
          const api = lookupChain(chain);
          if (api) {
            if (api.role === 'storageKey' && node.arguments[0] && node.arguments[0].type === 'Literal') out.storageKey = node.arguments[0].value;
            if (api.role === 'selector' && node.arguments[0] && node.arguments[0].type === 'Literal') out.selector = node.arguments[0].value;
          }
          if (chain[chain.length - 1] === 'addEventListener' && node.arguments[0] && node.arguments[0].type === 'Literal') {
            out.eventNames.push(node.arguments[0].value);
          }
        }
        break;
      }
      case 'AssignmentExpression':
        if (node.left.type === 'MemberExpression' && node.left.object.type === 'Identifier' && !node.left.computed) out.propWrites.add(node.left.property.name);
        break;
    }
  };
  if (body.type === 'BlockStatement') walkOwn(body, add);
  else add({ type: 'ReturnStatement', argument: body });
  for (const p of fnNode.params) {
    if (p.type === 'AssignmentPattern' || p.type === 'ObjectPattern' || p.type === 'ArrayPattern') out.mutatesParam = out.mutatesParam || true;
  }
  out.returnTypes = new Set([...out.returnTypes].filter((t) => t !== 'unknown'));
  return out;
}

function classFacts(node) {
  const methods = [];
  let fieldCount = 0;
  let extendsName = null;
  if (node.superClass && node.superClass.type === 'Identifier') extendsName = node.superClass.name;
  for (const m of node.body.body) {
    if (m.type === 'MethodDefinition' || m.type === 'PropertyDefinition') {
      if (m.key && m.key.type === 'Identifier') methods.push(m.key.name);
      if (m.type === 'PropertyDefinition') fieldCount++;
    }
  }
    return { methods, extendsName, fieldCount, constructorParams: (methods.includes('constructor') ? 1 : 0) };
}

// walk a function body without descending into nested functions (they get their own facts)
function walkOwn(node, cb) {
  if (!node) return;
  if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ClassDeclaration', 'ClassExpression'].includes(node.type)) return;
  cb(node);
  for (const k of Object.keys(node)) {
    if (k === 'start' || k === 'end' || k === 'loc' || k === 'type') continue;
    const v = node[k];
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walkOwn(c, cb); }
    else if (typeof v.type === 'string') walkOwn(v, cb);
  }
}

function firstIdent(node) {
  if (!node || typeof node.type !== 'string') return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' || node.type === 'CallExpression') return null;
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      for (const c of v) { const r = firstIdent(c); if (r) return r; }
    } else {
      const r = firstIdent(v);
      if (r) return r;
    }
  }
  return null;
}

export function chainOf(node) {
  const out = [];
  let n = node;
  for (let i = 0; i < 12 && n; i++) {
    if (n.type === 'MemberExpression') {
      if (n.computed) return out.length ? out : null;
      const p = n.property;
      if (p.type === 'Identifier') out.unshift(p.name);
      else if (p.type === 'Literal' && typeof p.value === 'string') out.unshift(p.value);
      n = n.object;
      continue;
    }
    if (n.type === 'Identifier') out.unshift(n.name);
    else if (n.type === 'ThisExpression') out.unshift('this');
    break;
  }
  return out.length ? out : null;
}

function argRole(chain, idx, firstArg) {
  if (!chain || !chain.length) return null;
  const last = chain[chain.length - 1];
  if (last === 'addEventListener') return idx === 1 ? 'eventHandler' : idx === 0 ? 'eventName' : null;
  if (last === 'removeEventListener') return idx === 1 ? 'eventHandler' : null;
  if (last === 'setTimeout' || last === 'setInterval') return idx === 0 ? 'callback' : idx === 1 ? 'delay' : null;
  if (ARRAY_METHODS.has(last)) return idx === 0 ? 'arrayCallback' : null;
  if (PROMISE_METHODS.has(last)) return idx === 0 ? (last === 'catch' ? 'error' : 'promiseValue') : null;
  if (last === 'fetch') return idx === 0 ? 'url' : null;
  if (last === 'getItem' || last === 'removeItem') return idx === 0 ? 'key' : null;
  if (last === 'setItem') return idx === 0 ? 'key' : idx === 1 ? 'value' : null;
  if (['querySelector', 'querySelectorAll', 'getElementById', 'closest', 'matches'].includes(last)) return idx === 0 ? 'selector' : null;
  if (last === 'includes' || last === 'indexOf') return idx === 0 ? 'needle' : null;
  return null;
}

// ---- helpers ---------------------------------------------------------------

export function wordsOf(s) {
  if (!s) return [];
  return splitWords(String(s));
}

function mergeNouns(set, arr) {
  for (const w of arr || []) if (w && w.length > 1) set.add(w);
}
