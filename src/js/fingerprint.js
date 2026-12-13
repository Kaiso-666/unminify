// Normalised AST fingerprint: identifier names replaced by binding identity, so a valid rename
// leaves it unchanged while any structural drift changes it.

import { analyze } from './scope.js';

const SKIP = new Set(['start', 'end', 'loc', 'range', 'raw', 'shorthand', 'regex', 'sourceType', 'directive', 'leadingComments', 'trailingComments', 'comments']);

export function fingerprint(ast) {
  const { bindingOf } = analyze(ast);
  const out = [];

  const emit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    const t = node.type;

    if (t === 'Identifier') {
      const b = bindingOf.get(node);
      out.push(b ? `I${b.idx}` : `U${node.name}`);
      return;
    }
    if (t === 'PrivateIdentifier') { out.push(`P#${node.name}`); return; }
    if (t === 'Literal') {
      out.push(`L${node.raw !== undefined ? node.raw : JSON.stringify(node.value)}`);
      return;
    }
    if (t === 'TemplateElement') { out.push(`T${node.value.raw}`); return; }

    if (t === 'Property' || t === 'MethodDefinition' || t === 'PropertyDefinition') {
      const key = node.computed ? '' : node.key.type === 'Identifier' ? `K${node.key.name}` : node.key.type === 'Literal' ? `K${JSON.stringify(node.key.value)}` : '';
      out.push(`(${t}${key}`);
      if (node.computed) emit(node.key);
      for (const k of ['kind', 'method', 'static', 'async', 'generator', 'value']) {
        const v = node[k];
        if (v && typeof v === 'object') emit(v);
        else if (v !== undefined && v !== false) out.push(`${k}=${String(v)}`);
      }
      out.push(')');
      return;
    }

    if (t === 'ImportSpecifier' || t === 'ImportDefaultSpecifier' || t === 'ImportNamespaceSpecifier') {
      const lb = bindingOf.get(node.local);
      const imp = node.imported ? (node.imported.type === 'Literal' ? JSON.stringify(node.imported.value) : node.imported.name) : '';
      out.push(`(I${t}${imp}|${lb ? 'I' + lb.idx : ''})`);
      return;
    }
    if (t === 'ExportSpecifier') {
      const lb = bindingOf.get(node.local);
      const exp = node.exported ? (node.exported.type === 'Literal' ? JSON.stringify(node.exported.value) : node.exported.name) : '';
      out.push(`(E${lb ? 'I' + lb.idx : '?'}|${exp})`);
      return;
    }

    if (t === 'MemberExpression') {
      emit(node.object);
      if (node.computed) { out.push('['); emit(node.property); out.push(']'); }
      else out.push(`M${node.property.name || node.property.value}`);
      out.push(node.optional ? 'opt' : '');
      return;
    }

    if (t === 'CallExpression' || t === 'NewExpression' || t === 'ImportExpression') {
      out.push(`(${t}`);
      emit(node.callee || node.source);
      for (const a of node.arguments || []) emit(a);
      out.push(')');
      return;
    }

    out.push(`(${t}`);
    for (const k of Object.keys(node)) {
      if (SKIP.has(k) || k === 'type' || k === 'key') continue;
      const v = node[k];
      if (v && typeof v === 'object') {
        if (Array.isArray(v)) { for (const c of v) emit(c); }
        else emit(v);
      } else if (v !== undefined) {
        out.push(`${k}=${typeof v === 'string' ? v : String(v)}`);
      }
    }
    out.push(')');
  };

  emit(ast);
  return out.join('');
}
