// Candidate generation: fuse syntactic evidence into ranked, human names.
// Scores are evidence weights, not model self-report.

import { splitWords, camel, pascal, upper, pluralize, isMangled, TYPE_NOUN, PROP_NOUN, BINARY_VERB, EVENT_NAMES, meaningfully } from './vocab.js';

const VERBS = new Set(['fetch', 'get', 'set', 'load', 'save', 'find', 'create', 'handle', 'add', 'remove', 'update', 'log', 'show', 'ask', 'parse', 'encode', 'decode', 'schedule', 'cancel', 'check', 'compare', 'warn', 'send', 'serialize', 'throw', 'build', 'render', 'init', 'validate', 'compute', 'calculate', 'transform', 'process']);
const GENERIC = new Set(['value', 'data', 'item', 'result', 'thing', 'object', 'variable', 'temp']);
const BINARY_RESULT = { '*': 'product', '+': 'sum', '-': 'difference', '/': 'quotient', '%': 'remainder', '**': 'power' };
const VERB_RESULT = { fetch: 'response', load: 'data', save: 'result', get: 'value', create: 'element', parse: 'data', serialize: 'text', handle: 'result', validate: 'result', multiply: 'product', add: 'sum', subtract: 'difference', divide: 'quotient', find: 'element', build: 'result', render: 'element', calculate: 'result', compute: 'result' };

export function candidatesFor(fact, ctx = {}) {
  switch (fact.kind) {
    case 'import':
      return importCandidates(fact);
    case 'catch':
      return scored([['error', 0.85, ['catch-binding']]]);
    case 'class':
      return classCandidates(fact);
    case 'function':
      return functionCandidates(fact, ctx);
    case 'param':
      return paramCandidates(fact, ctx);
    default:
      return variableCandidates(fact, ctx);
  }
}

function scored(list) {
  const seen = new Set();
  const out = [];
  for (const [raw, score, evidence, alts] of list) {
    if (!raw || seen.has(raw) || !meaningfully(raw)) continue;
    seen.add(raw);
    out.push({ name: raw, score: Math.min(0.95, Math.round(score * 100) / 100), evidence });
  }
  return out.sort((a, b) => b.score - a.score);
}

function importCandidates(fact) {
  const name = fact.importedName;
  if (!name || name === 'default' || name === '*') return [];
  if (!meaningfully(name)) return [];
  return scored([[camel(splitWords(name)), 0.9, ['imported-symbol']]]);
}

// ---- variables -------------------------------------------------------------

function variableCandidates(fact, ctx) {
  const out = [];
  if (fact.kind === 'const' && fact.program) out.push(...constantCandidates(fact).map((c) => [c.name, c.score, c.evidence]));
  if (fact.fn && fact.type === 'function') {
    for (const c of functionCandidates(fact, ctx)) out.push([c.name, Math.max(0.6, c.score - 0.05), c.evidence]);
  }
  if (fact.api && fact.api.noun && fact.api.type !== 'undefined') {
    const apiNoun = fact.selector ? camel(splitWords(fact.selector)) : fact.api.noun;
    out.push([compose(fact, apiNoun), 0.78, ['api:' + fact.api.matched]]);
  }

  if (fact.accumulator) out.push(['total', 0.85, ['accumulator']]);
  if (fact.counter || (fact.indexLike && fact.kind !== 'param')) out.push(['index', 0.72, ['loop-index']]);

  const noun = pickNoun(fact, ctx);

  if (fact.type === 'promise') out.push([noun.word || 'response', 0.8, ['promise', ...noun.evidence]]);
  if (fact.type === 'element') out.push([elementName(noun.word || 'element'), 0.78, ['dom-element', ...noun.evidence]]);
  if (fact.type === 'array') out.push([pluralize(noun.word || 'item'), 0.74, ['array-type', ...noun.evidence]]);
  if (fact.type === 'boolean') out.push([`is${pascal([noun.word || 'ready'])}`, 0.7, ['boolean-type', ...noun.evidence]]);

  if (noun.word) out.push([compose(fact, noun.word), 0.55 + (5 - noun.rank) * 0.055, noun.evidence]);

  if (fact.type === 'object' && fact.propsWritten.size >= 2) out.push(['state', 0.6, ['mutated-object']]);
  if (fact.type === 'object' && fact.propsWritten.size === 0 && fact.nouns.size >= 2) out.push(['config', 0.55, ['object-literal']]);

  if (fact.binary && BINARY_RESULT[fact.binary]) {
    out.push([BINARY_RESULT[fact.binary], 0.7, ['binary-expression:' + fact.binary]]);
  }
  if (fact.initCallName && ctx.calleeName) {
    const callee = ctx.calleeName(fact.initCallName);
    if (callee) {
      const head = splitWords(callee)[0];
      const noun2 = VERB_RESULT[head];
      if (noun2) out.push([noun2, 0.68, ['call-result:' + callee]]);
    }
  }

  const t = TYPE_NOUN[fact.type];
  if (t) out.push([compose(fact, t), 0.45, ['type-shape']]);

  if (fact.string) {
    if (fact.string.startsWith('http')) out.push(['endpoint', 0.62, ['url-literal']]);
    else if (/^[#.]/.test(fact.string)) out.push(['selector', 0.55, ['selector-literal']]);
  }
  out.push(['value', 0.3, ['fallback']]);
  return scored(out);
}

function constantCandidates(fact) {
  if (fact.string && /^https?:\/\//.test(fact.string)) {
    const w = splitWords(fact.string.includes('api') ? 'api url' : 'url');
    return scored([[upper(w), 0.85, ['url-constant']]]);
  }
  if (fact.string) {
    const w = splitWords(fact.string).slice(0, 2);
    return scored([[upper(w.length ? w : ['message']), 0.6, ['string-constant']]]);
  }
  if (fact.type === 'number') return scored([[upper([pickNoun(fact, {}).word || 'limit']), 0.55, ['numeric-constant']]]);
  if (fact.type === 'boolean') return scored([[upper(['is', pickNoun(fact, {}).word || 'enabled']), 0.55, ['boolean-constant']]]);
  if (fact.type === 'object') return scored([['CONFIG', 0.6, ['object-constant']]]);
  if (fact.type === 'array') return scored([[upper([pluralize(pickNoun(fact, {}).word || 'item')]), 0.55, ['array-constant']]]);
  return [];
}

function compose(fact, noun) {
  const w = splitWords(noun);
  if (!w.length) return 'value';
  if (fact.type === 'element' && !/element|node|el$/i.test(noun)) return camel([...w, 'element']);
  if (fact.type === 'array' && !/s$/.test(noun)) return camel([...w.slice(0, -1), pluralize(w[w.length - 1])]);
  return camel(w);
}

function elementName(noun) { return /element|node|el$/i.test(noun) ? noun : camel([...splitWords(noun), 'element']); }

// best noun with provenance; rank 0 (strong) .. 5 (weak)
export function pickNoun(fact, ctx = {}) {
  const add = (word, rank, evidence) => ({ word, rank, evidence: [evidence] });

  if (fact.storageKey) return add(camel(splitWords(fact.storageKey)), 0, 'storage-key');
  if (fact.selector) {
    const w = splitWords(fact.selector);
    if (w.length) return add(camel(w), 1, 'selector-literal');
  }
  if (fact.url) {
    const w = splitWords(fact.url);
    const tail = w[w.length - 1];
    if (tail && tail !== 'com' && tail !== 'https' && tail !== 'http') return add(tail, 1, 'url-path');
    return add('endpoint', 1, 'url');
  }
  if (fact.importedName && meaningfully(fact.importedName)) return add(camel(splitWords(fact.importedName)), 0, 'imported-symbol');

  const props = [...fact.propsWritten, ...fact.propsRead];
  const prop = props.find((p) => p && p !== 'length' && !['style', 'target', 'currentTarget'].includes(p) && p.length > 2);
  if (prop) {
    const mapped = PROP_NOUN[prop] || prop;
    const w = splitWords(mapped);
    if (w.length) return add(camel(w), 2, 'property-usage');
  }

  if (fact.fn && fact.fn.nouns && fact.fn.nouns.size) {
    const n = [...fact.fn.nouns].find((x) => !VERBS.has(x) && !GENERIC.has(x));
    if (n) return add(camel([n]), 2, 'call-argument-noun');
  }
  if (fact.nouns && fact.nouns.size) {
    const nonVerb = [...fact.nouns].find((n) => !VERBS.has(n) && !GENERIC.has(n));
    if (nonVerb) return add(camel([nonVerb]), 3, 'expression-nouns');
  }

  const noun = TYPE_NOUN[fact.type];
  if (noun) return add(noun, 4, 'type-shape');
  return { word: null, rank: 6, evidence: [] };
}

// ---- functions -------------------------------------------------------------

function functionCandidates(fact, ctx) {
  const out = [];
  const noun = pickNoun(fact, ctx);
  const fn = fact.fn || {};

  if (fact.eventHandler) {
    const evt = fact.eventName ? EVENT_NAMES[fact.eventName] || pascal(splitWords(fact.eventName)) : 'event';
    out.push([`handle${pascal([evt])}`, 0.9, ['event-handler']]);
  }
  if (fact.storageKey || fn.storageKey) {
    const w = splitWords(fact.storageKey || fn.storageKey);
    const n = pascal(w);
    out.push([`get${n}`, 0.85, ['storage-read']]);
    out.push([`save${n}`, 0.8, ['storage-save']]);
  }
  const chains = fn.chains || [];
  const hasFetch = chains.some((c) => c[c.length - 1] === 'fetch');
  const hasCreate = chains.some((c) => c[c.length - 1] === 'createElement');
  const hasParse = chains.some((c) => c[c.length - 1] === 'parse');
  const hasStringify = chains.some((c) => c[c.length - 1] === 'stringify');
  const hasValidate = fn.throws > 0;
  const returnsBool = fn.returnTypes && fn.returnTypes.has('boolean');
  const returnsArray = fn.returnTypes && fn.returnTypes.has('array');
  const hasQuery = chains.some((c) => ['querySelector', 'getElementById', 'querySelectorAll'].includes(c[c.length - 1]));

  if (hasFetch) out.push([`fetch${pascal([urlNoun(fact)])}`, 0.85, ['network-call']]);
  if (hasCreate) out.push([`create${pascal([noun.word || 'element'])}`, 0.85, ['dom-create']]);
  if (hasParse) out.push([`parse${pascal([noun.word || 'data'])}`, 0.8, ['parses-input']]);
  if (hasStringify) out.push([`serialize${pascal([noun.word || 'data'])}`, 0.8, ['serializes-value']]);
  if (hasValidate) out.push([`validate${pascal([noun.word || 'input'])}`, 0.8, ['throws-on-invalid']]);
  if (returnsBool) {
    const base = fn.comparesLength ? pluralNoun(fact, noun.word || 'item') : pluralNoun(fact, noun.word || 'value');
    out.push([`has${pascal([base])}`, 0.84, ['returns-boolean']]);
    out.push([`is${pascal([noun.word || 'valid'])}`, 0.7, ['returns-boolean']]);
  }
  if (returnsArray && !out.length) out.push([`get${pascal([pluralNoun(fact, noun.word || 'items')])}`, 0.7, ['returns-array']]);
  if (hasQuery) out.push([`get${pascal([noun.word || 'element'])}`, 0.72, ['dom-query']]);
  if (fn.binary && fn.params === 2 && !fact.eventHandler) {
    const verb = BINARY_VERB[fn.binary];
    if (verb && fn.binary !== '&&' && fn.binary !== '||') out.push([verb, 0.8, ['minimal-binary:' + fn.binary]]);
  }
  if (fn.awaits > 0) out.push([`load${pascal([noun.word || 'data'])}`, 0.68, ['async-work']]);
  if (fact.mutated) out.push([`update${pascal([noun.word || 'value'])}`, 0.62, ['mutates-input']]);

  if (noun.word) out.push([`handle${pascal([noun.word])}`, 0.5 + (5 - noun.rank) * 0.045, ['noun-fallback', ...noun.evidence]]);
  out.push(['processInput', 0.3, ['fallback']]);
  return scored(out);
}

function urlNoun(fact) {
  const w = splitWords(fact.url || '');
  const tail = w[w.length - 1];
  if (tail && !['https', 'http', 'api', 'com'].includes(tail)) return tail;
  const n = pickNoun(fact, {});
  return n.word || 'data';
}

function pluralNoun(fact, noun) {
  const w = splitWords(noun || 'items');
  if (!w.length) return 'items';
  const last = w[w.length - 1];
  return camel([...w.slice(0, -1), pluralize(last)]);
}

// ---- classes ---------------------------------------------------------------

function classCandidates(fact) {
  const m = new Set(fact.methods || []);
  const has = (...names) => names.some((n) => m.has(n));
  const out = [];
  if (has('render', 'mount', 'unmount')) out.push(['View', 0.82, ['render-methods']]);
  if (has('get') && has('set')) out.push(['Store', 0.85, ['get-set-methods']]);
  if (has('fetch', 'request', 'send')) out.push(['ApiClient', 0.82, ['http-methods']]);
  if (has('handle', 'dispatch')) out.push(['Controller', 0.75, ['dispatch-methods']]);
  if (has('validate', 'check')) out.push(['Validator', 0.72, ['validation-methods']]);
  if (has('parse')) out.push(['Parser', 0.75, ['parse-method']]);
  if (fact.extendsName && meaningfully(fact.extendsName)) {
    out.push([camel(splitWords(fact.extendsName)) + 'Adapter', 0.6, ['extends-known-base']]);
  }
  out.push(['Service', 0.35, ['fallback']]);
  return scored(out);
}

// ---- params ----------------------------------------------------------------

function paramCandidates(fact, ctx) {
  const out = [];
  const role = fact.callRole;
  if (role === 'event') out.push(['event', 0.9, ['event-target-usage']]);
  if (role === 'arrayCallback') {
    out.push(['item', 0.72, ['array-callback-arg']]);
    if (fact.paramIndex === 1) out.push(['index', 0.7, ['array-callback-index']]);
    if (fact.paramIndex === 2) out.push(['array', 0.65, ['array-callback-source']]);
  }
  if (role === 'promiseValue') out.push(['value', 0.7, ['promise-callback-value']]);
  if (role === 'error') out.push(['error', 0.75, ['promise-callback-error']]);
  if (role === 'key') out.push(['key', 0.8, ['lookup-key']]);
  if (role === 'value') out.push(['value', 0.75, ['stored-value']]);
  if (role === 'url') out.push(['url', 0.8, ['fetch-url']]);
  if (role === 'selector') out.push(['selector', 0.75, ['dom-selector']]);
  if (role === 'delay') out.push(['delay', 0.78, ['timer-delay']]);
  if (role === 'needle') out.push(['needle', 0.55, ['search-target']]);
  if (role === 'callback') out.push(['callback', 0.78, ['callback-arg']]);
  if (role === 'eventHandler') out.push(['event', 0.8, ['event-handler']]);

  const fnName = ctx.fnNames && fact.ownerFn ? ctx.fnNames.get(fact.ownerFn) : null;
  const fnWords = fnName ? splitWords(fnName) : [];
  const fnNoun = fnWords.length ? fnWords[fnWords.length - 1] : null;

  if (role === 'arrayCallback' && fact.paramIndex === 0 && fnNoun) {
    const n = singular(fnNoun);
    if (n) out.push([n, 0.62, ['callback-name']]);
  }

  if (fact.counter || fact.indexLike) out.push(['index', 0.72, ['index-usage']]);
  if (fact.accumulator) out.push(['total', 0.75, ['accumulator']]);

  const prop = [...fact.propsRead].find((p) => p && p.length > 2 && !['length', 'value', 'style'].includes(p));
  if (prop) {
    const w = splitWords(PROP_NOUN[prop] || prop);
    if (w.length) {
      const base = w[w.length - 1] === 'id' && w.length > 1 ? w.slice(0, -1) : w;
      out.push([camel([...base, ...(fnNoun ? [] : [])]) || camel(base), 0.62, ['property-usage']]);
      if (w[w.length - 1] === 'id' && fnNoun) out.push([camel([singular(fnNoun), 'id']), 0.6, ['id-by-name']]);
    }
  }

  const ownerMethod = fact.ownerMethod;
  if (ownerMethod === 'set' && fact.paramIndex === 0) out.push(['key', 0.75, ['setter-key']]);
  if (ownerMethod === 'set' && fact.paramIndex === 1) out.push(['newValue', 0.78, ['setter-value']]);
  if (ownerMethod === 'get' && fact.paramIndex === 0) out.push(['key', 0.72, ['getter-key']]);

  const binary = ctx.binaryOf && fact.ownerFn ? ctx.binaryOf(fact.ownerFn) : null;
  const ARITHMETIC = new Set(['*', '+', '-', '/', '%', '**']);
  if (binary && ARITHMETIC.has(binary) && fact.paramIndex >= 0 && fact.paramIndex < 2) {
    if (binary === '+') {
      const otherIsString = fact.stringUse || (fact.related && ctx.typeOf && ctx.typeOf(fact.related) === 'string');
      if (otherIsString) out.push(['suffix', 0.62, ['string-concat-operand']]);
    }
    else {
      out.push([fact.paramIndex === 0 ? 'value' : 'factor', 0.68, [binary + '-operand']]);
      out.push([fact.paramIndex === 0 ? 'left' : 'right', 0.55, [binary + '-operand-position']]);
    }
  }
  if (fact.numericUse) {
    if (fact.paramIndex === 0) out.push(['value', 0.5, ['numeric-param']]);
    if (fact.paramIndex === 1) out.push(['amount', 0.45, ['numeric-param']]);
  }
  if (fact.indexLike && !fact.counter) out.push(['collection', 0.58, ['indexed-container']]);
  if (fact.stringUse) out.push(['text', 0.5, ['string-usage']]);
  if (fact.arrayUse) {
    out.push(['items', 0.58, ['array-usage']]);
    out.push(['list', 0.5, ['array-usage']]);
    out.push(['collection', 0.46, ['array-usage']]);
  }
  if (fact.propsRead.size >= 2 && !prop) out.push(['options', 0.55, ['options-object']]);
  if (fact.type === 'boolean') out.push([`is${pascal([fnNoun || 'enabled'])}`, 0.45, ['boolean-param']]);

  if (fnNoun && (fact.stringUse || fact.url) && ['fetch', 'load', 'get', 'save', 'find', 'create', 'update', 'parse', 'validate'].includes(fnWords[0])) {
    out.push([camel([singular(fnNoun), 'id']), 0.64, ['related-to-function']]);
  }
  if (fact.related && ctx.nounOf && ['fetch', 'load'].includes(fnWords[0])) {
    const rel = ctx.nounOf(fact.related);
    if (rel) out.push([camel([singular(rel), 'id']), 0.67, ['related-value:' + fact.related]]);
  }

  out.push(['value', 0.3, ['fallback']]);
  return scored(out);
}

function singular(w) {
  if (!w) return null;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/ses$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
  return w;
}
