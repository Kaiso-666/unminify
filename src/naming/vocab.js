// Semantic vocabulary: what an API/property/operator tells us about a value's role,
// and the naming grammar built from it. Pure data + tiny helpers, no AST.

export const STOP = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'be', 'this', 'that',
  'with', 'from', 'by', 'at', 'as', 'it', 'its',
]);

// API call chain (last segments) -> role. Keys are tried longest-first by lookupChain().
export const API = {
  'fetch': { verb: 'fetch', noun: 'response', type: 'promise' },
  'axios.get': { verb: 'fetch', noun: 'response', type: 'promise' },
  'axios.post': { verb: 'send', noun: 'response', type: 'promise' },
  'JSON.parse': { verb: 'parse', noun: 'data', type: 'object' },
  'JSON.stringify': { verb: 'serialize', noun: 'data', type: 'string' },
  'localStorage.getItem': { verb: 'load', noun: 'storedValue', type: 'string', role: 'storageKey' },
  'localStorage.setItem': { verb: 'save', noun: 'storedValue', type: 'undefined', role: 'storageWrite' },
  'sessionStorage.getItem': { verb: 'load', noun: 'storedValue', type: 'string', role: 'storageKey' },
  'document.querySelector': { verb: 'find', noun: 'element', type: 'element', role: 'selector' },
  'document.querySelectorAll': { verb: 'find', noun: 'elements', type: 'array', role: 'selector' },
  'document.getElementById': { verb: 'get', noun: 'element', type: 'element', role: 'selector' },
  'document.createElement': { verb: 'create', noun: 'element', type: 'element' },
  'document.createTextNode': { verb: 'create', noun: 'textNode', type: 'element' },
  'document.addEventListener': { verb: 'handle', noun: 'event', type: 'undefined', role: 'eventHandler' },
  'addEventListener': { verb: 'handle', noun: 'event', type: 'undefined', role: 'eventHandler' },
  'removeEventListener': { verb: 'remove', noun: 'listener', type: 'undefined' },
  'setTimeout': { verb: 'schedule', noun: 'timer', type: 'number', role: 'timer' },
  'setInterval': { verb: 'schedule', noun: 'interval', type: 'number' },
  'clearTimeout': { verb: 'cancel', noun: 'timer', type: 'undefined' },
  'Math.random': { noun: 'random', type: 'number' },
  'Math.floor': { noun: 'number', type: 'number' },
  'Math.round': { noun: 'number', type: 'number' },
  'Math.abs': { noun: 'magnitude', type: 'number' },
  'Math.max': { noun: 'maximum', type: 'number' },
  'Math.min': { noun: 'minimum', type: 'number' },
  'Date.now': { noun: 'timestamp', type: 'number' },
  'console.log': { verb: 'log', noun: 'message', type: 'undefined' },
  'console.error': { verb: 'log', noun: 'error', type: 'undefined' },
  'console.warn': { verb: 'warn', noun: 'warning', type: 'undefined' },
  'JSON.parseAsync': { verb: 'parse', noun: 'data', type: 'promise' },
  'Promise.all': { noun: 'results', type: 'promise' },
  'Promise.resolve': { noun: 'promiseValue', type: 'promise' },
  'Object.keys': { noun: 'keys', type: 'array' },
  'Object.values': { noun: 'values', type: 'array' },
  'Object.entries': { noun: 'entries', type: 'array' },
  'Array.from': { noun: 'items', type: 'array' },
  'Array.isArray': { verb: 'check', noun: 'isArray', type: 'boolean' },
  'parseInt': { noun: 'number', type: 'number' },
  'parseFloat': { noun: 'number', type: 'number' },
  'Number': { noun: 'number', type: 'number' },
  'String': { noun: 'text', type: 'string' },
  'Boolean': { noun: 'flag', type: 'boolean' },
  'isNaN': { verb: 'check', noun: 'isNumber', type: 'boolean' },
  'alert': { verb: 'show', noun: 'message', type: 'undefined' },
  'confirm': { verb: 'ask', noun: 'confirmation', type: 'boolean' },
  'prompt': { verb: 'ask', noun: 'answer', type: 'string' },
  'require': { noun: 'module', type: 'module' },
  'import': { noun: 'module', type: 'promise' },
  'encodeURIComponent': { verb: 'encode', noun: 'encodedValue', type: 'string' },
  'decodeURIComponent': { verb: 'decode', noun: 'decodedValue', type: 'string' },
  'json': { verb: 'parse', noun: 'payload', type: 'promise' },
  'text': { verb: 'read', noun: 'bodyText', type: 'promise' },
  'crypto.randomUUID': { noun: 'id', type: 'string' },
  'performance.now': { noun: 'timestamp', type: 'number' },
};

export const ARRAY_METHODS = new Set(['map', 'filter', 'forEach', 'reduce', 'some', 'every', 'find', 'findIndex', 'flatMap', 'sort']);
export const STRING_METHODS = new Set(['toUpperCase', 'toLowerCase', 'trim', 'split', 'replace', 'replaceAll', 'startsWith', 'endsWith', 'includes', 'slice', 'substring', 'padStart', 'padEnd']);
export const NUMBER_METHODS = new Set(['toFixed', 'toPrecision']);
export const PROMISE_METHODS = new Set(['then', 'catch', 'finally']);

export const PROP_NOUN = {
  length: 'items', value: 'value', textContent: 'text', innerHTML: 'html', innerText: 'text',
  checked: 'checked', id: 'id', name: 'name', url: 'url', href: 'url', src: 'source',
  token: 'token', user: 'user', userId: 'userId', email: 'email', password: 'password',
  price: 'price', quantity: 'quantity', qty: 'quantity', total: 'total', count: 'count',
  items: 'items', list: 'list', data: 'data', error: 'error', message: 'message',
  status: 'status', headers: 'headers', body: 'body', result: 'result', results: 'results',
  files: 'files', file: 'file', path: 'path', key: 'key', keys: 'keys', dataset: 'dataset',
  style: 'style', classList: 'classList', children: 'children', parent: 'parent',
  target: 'target', currentTarget: 'target', type: 'type', options: 'options', config: 'config',
  settings: 'settings', timeout: 'timeout', delay: 'delay', interval: 'interval',
  timestamp: 'timestamp', createdAt: 'createdAt', updatedAt: 'updatedAt', role: 'role',
  label: 'label', title: 'title', description: 'description', image: 'image', icon: 'icon',
  index: 'index', size: 'size', width: 'width', height: 'height', x: 'x', y: 'y',
  address: 'address', phone: 'phone', date: 'date', time: 'time', amount: 'amount',
};

export const EVENT_NAMES = {
  click: 'click', dblclick: 'doubleClick', mousedown: 'mouseDown', mouseup: 'mouseUp',
  mousemove: 'mouseMove', mouseenter: 'mouseEnter', mouseleave: 'mouseLeave',
  keydown: 'keyDown', keyup: 'keyUp', keypress: 'keyPress', input: 'input', change: 'change',
  submit: 'submit', focus: 'focus', blur: 'blur', scroll: 'scroll', resize: 'resize',
  load: 'load', error: 'error', touchstart: 'touchStart', touchend: 'touchEnd', wheel: 'wheel',
  'visibilitychange': 'visibilityChange', popstate: 'popState', hashchange: 'hashChange',
};

export const BINARY_VERB = {
  '+': 'add', '-': 'subtract', '*': 'multiply', '/': 'divide', '%': 'modulo',
  '**': 'power', '==': 'compare', '===': 'compare', '<': 'compare', '>': 'compare',
  '&&': 'combine', '||': 'fallback',
};

export const TYPE_NOUN = {
  string: 'text', number: 'value', boolean: 'flag', array: 'items', object: 'data',
  element: 'element', promise: 'response', function: 'callback', regex: 'pattern',
  date: 'date', error: 'error', map: 'map', set: 'set', url: 'url', module: 'module',
  undefined: 'result', null: 'value', unknown: null,
};

export const KNOWN_WORDS = new Set([
  ...Object.keys(PROP_NOUN), ...Object.values(TYPE_NOUN), 'total', 'index', 'key', 'event',
  'error', 'text', 'response', 'request', 'data', 'config', 'options', 'token', 'user',
]);

export function splitWords(s) {
  if (!s) return [];
  let x = String(s).replace(/^[#$_]+/, '').replace(/^0x/i, '');
  if (!x) return [];
  if (/^[0-9a-f]+$/i.test(x) && x.length >= 3) return []; // mangled hex tail
  if (/^\d+$/.test(x)) return [];
  x = x
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .toLowerCase()
    .trim();
  if (!x) return [];
  return x.split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w));
}

export function isMangled(name) {
  if (!name) return false;
  if (/^_0x[0-9a-f]+$/i.test(name)) return true;
  if (/^\$+$/.test(name)) return true;
  if (name.length <= 2) return true;
  if (/^[_$][a-z]\d*$/i.test(name)) return true;
  if (/^[a-z]\d+$/i.test(name)) return true;
  if (/^[a-z]{1,2}[0-9]+$/i.test(name)) return true;
  return false;
}

export const camel = (words) => words.map((w, i) => (i ? cap(w) : w)).join('');
export const pascal = (words) => words.map(cap).join('');
export const upper = (words) => words.map((w) => w.toUpperCase()).join('_');
const cap = (w) => (w ? w[0].toUpperCase() + w.slice(1) : w);

export function pluralize(noun) {
  if (!noun) return noun;
  if (/s$/.test(noun)) return noun;                    // already plural (items, status)
  if (/(x|z|ch|sh)$/.test(noun)) return noun + 'es';
  if (/[^aeiou]y$/.test(noun)) return noun.slice(0, -1) + 'ies';
  return noun + 's';
}

export function lookupChain(chain) {
  if (!chain || !chain.length) return null;
  const joined = chain.join('.');
  for (let i = 0; i < chain.length; i++) {
    const key = chain.slice(i).join('.');
    if (API[key]) return { ...API[key], matched: key };
  }
  if (API[chain[chain.length - 1]]) return { ...API[chain[chain.length - 1]], matched: chain[chain.length - 1] };
  return null;
}

export function meaningfully(name) {
  if (!name || typeof name !== 'string') return false;
  if (isMangled(name)) return false;
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && name.length > 1;
}
