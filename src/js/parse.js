import * as acorn from 'acorn';

const BASE = {
  ecmaVersion: 'latest',
  allowHashBang: true,
  allowAwaitOutsideFunction: true,
  allowReturnOutsideFunction: true,
  allowImportExportEverywhere: true,
  locations: false,
  preserveParens: true,
};

// Parse module first, then sloppy script. Returns {ast}` or {error, partial:true}`.
export function parseJs(code) {
  try {
    return { ast: acorn.parse(code, { ...BASE, sourceType: 'module' }) };
  } catch (e1) {
    try {
      return { ast: acorn.parse(code, { ...BASE, sourceType: 'script' }) };
    } catch (e2) {
      return { error: e2, first: e1 };
    }
  }
}
