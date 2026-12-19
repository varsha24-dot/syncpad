// Rich-text documents are Quill Deltas: a list of inserts with attributes.
// Deltas also describe *changes* (retain / insert / delete) and support
// compose + transform, which is exactly what operational transformation needs.
import Delta from 'quill-delta';

export { Delta };

export const MAX_DOC_LENGTH = 2_000_000; // characters + embeds

// Plain text of a document (for search, previews and .txt export)
export function deltaToText(delta) {
  return delta.ops.map((o) => (typeof o.insert === 'string' ? o.insert : '')).join('');
}

// Old plain-text documents → Delta. Markdown-style lines become real formatting.
export function textToDelta(text) {
  const d = new Delta();
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  for (const raw of lines) {
    let m, attrs, t = raw;
    if ((m = raw.match(/^(#{1,3})\s+(.*)$/))) { t = m[2]; attrs = { header: m[1].length }; }
    else if ((m = raw.match(/^(\s*)[-*•]\s+(.*)$/))) { t = m[2]; attrs = { list: 'bullet', ...indent(m[1]) }; }
    else if ((m = raw.match(/^(\s*)\d+[.)]\s+(.*)$/))) { t = m[2]; attrs = { list: 'ordered', ...indent(m[1]) }; }
    if (t) d.insert(t);
    d.insert('\n', attrs);
  }
  return d;
}
const indent = (sp) => (sp.length >= 2 ? { indent: Math.min(Math.floor(sp.length / 2), 8) } : {});

// Only allow the kinds of content the editor understands.
const EMBEDS = {
  image: (v) => typeof v === 'string' && (/^data:image\/(png|jpeg|gif|webp);base64,/.test(v) || /^https?:\/\//.test(v)),
  video: (v) => typeof v === 'string' && /^https?:\/\//.test(v),
};

export function checkOps(ops) {
  if (!Array.isArray(ops)) throw new Error('op must be a list');
  for (const o of ops) {
    if (!o || typeof o !== 'object') throw new Error('bad op');
    if (o.attributes !== undefined && (typeof o.attributes !== 'object' || o.attributes === null)) throw new Error('bad attributes');
    if (typeof o.insert === 'string') continue;
    if (o.insert && typeof o.insert === 'object') {
      const keys = Object.keys(o.insert);
      if (keys.length !== 1 || !EMBEDS[keys[0]] || !EMBEDS[keys[0]](o.insert[keys[0]])) throw new Error('unsupported embed');
      continue;
    }
    if (Number.isInteger(o.retain) && o.retain > 0) continue;
    if (Number.isInteger(o.delete) && o.delete > 0) continue;
    throw new Error('bad op component');
  }
  return new Delta(ops);
}

// How many characters of the existing document a change touches.
export function baseLength(change) {
  let n = 0;
  for (const o of change.ops) n += o.retain || o.delete || 0;
  return n;
}

// Is this a whole, valid document (ends with a newline, inserts only)?
export function isDocument(delta) {
  if (!delta.ops.length) return false;
  if (delta.ops.some((o) => o.insert === undefined)) return false;
  const last = delta.ops[delta.ops.length - 1];
  return typeof last.insert === 'string' && last.insert.endsWith('\n');
}

export function asDocument(json, fallbackText) {
  if (json && Array.isArray(json.ops)) return new Delta(json.ops);
  if (Array.isArray(json)) return new Delta(json);
  return textToDelta(fallbackText);
}
