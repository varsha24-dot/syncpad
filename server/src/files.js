// Uploads: turn a file from the user's device into HTML that the editor
// converts to rich text.  Downloads: turn a rich-text document (Quill Delta)
// into PDF, Word, Markdown, plain text, HTML or RTF, keeping formatting.
import { createRequire } from 'node:module';
import mammoth from 'mammoth';
import PDFDocument from 'pdfkit';
import {
  Document, Packer, Paragraph, TextRun, Tab, HeadingLevel, AlignmentType, LevelFormat,
  ExternalHyperlink, ImageRun, ShadingType, BorderStyle,
} from 'docx';
import { Delta, deltaToText } from './rich.js';

const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js'); // the package's index runs a self-test
const FONT_DIR = require.resolve('dejavu-fonts-ttf/package.json').replace(/package\.json$/, 'ttf/');

export const MAX_UPLOAD = 20 * 1024 * 1024; // 20 MB
export class UserError extends Error {}

// Fonts offered in the editor (keep in sync with client/src/editorSetup.js)
export const FONTS = {
  inter: { css: "'Inter', sans-serif", word: 'Inter', pdf: 'sans' },
  roboto: { css: "'Roboto', sans-serif", word: 'Roboto', pdf: 'sans' },
  poppins: { css: "'Poppins', sans-serif", word: 'Poppins', pdf: 'sans' },
  montserrat: { css: "'Montserrat', sans-serif", word: 'Montserrat', pdf: 'sans' },
  oswald: { css: "'Oswald', sans-serif", word: 'Oswald', pdf: 'sans' },
  arial: { css: 'Arial, Helvetica, sans-serif', word: 'Arial', pdf: 'sans' },
  lora: { css: "'Lora', serif", word: 'Lora', pdf: 'serif' },
  merriweather: { css: "'Merriweather', serif", word: 'Merriweather', pdf: 'serif' },
  playfair: { css: "'Playfair Display', serif", word: 'Playfair Display', pdf: 'serif' },
  times: { css: "'Times New Roman', Times, serif", word: 'Times New Roman', pdf: 'serif' },
  mono: { css: "'JetBrains Mono', monospace", word: 'Consolas', pdf: 'mono' },
  caveat: { css: "'Caveat', cursive", word: 'Segoe Print', pdf: 'sans' },
};
const DEFAULT_FONT = 'inter';

// ================================================================ upload
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const textToHtml = (t) =>
  t.replace(/\r\n?/g, '\n').split('\n').map((l) => (l.trim() ? `<p>${esc(l)}</p>` : '<p><br></p>')).join('');

// Small Markdown reader: headings, lists, quotes, code, bold/italic/links
export function markdownToHtml(md) {
  const inline = (s) => esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img alt="$1" src="$2">')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '<strong>$1$2</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>');
  const out = [];
  let list = null, code = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (code !== null) {
      if (/^```/.test(line)) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else code.push(line);
      continue;
    }
    let m;
    if (/^```/.test(line)) { closeList(); code = []; }
    else if ((m = line.match(/^(#{1,6})\s+(.*)/))) { closeList(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); }
    else if ((m = line.match(/^\s*[-*+]\s+\[( |x)\]\s+(.*)/i))) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li data-list="${m[1].trim() ? 'checked' : 'unchecked'}">${inline(m[2])}</li>`); }
    else if ((m = line.match(/^\s*[-*+]\s+(.*)/))) { if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^>\s?(.*)/))) { closeList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); }
    else if (/^(---|\*\*\*)\s*$/.test(line)) { closeList(); out.push('<p>―――</p>'); }
    else { closeList(); out.push(line.trim() ? `<p>${inline(line)}</p>` : '<p><br></p>'); }
  }
  if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  closeList();
  return out.join('');
}

export function rtfToText(rtf) {
  let s = rtf.replace(/\{\\\*[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '');
  s = s.replace(/\{\\(fonttbl|colortbl|stylesheet|info)[\s\S]*?\}\s*\}/g, '');
  s = s.replace(/\\par[d]?\b ?/g, (x) => (x.startsWith('\\pard') ? '' : '\n'))
    .replace(/\\line\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode(n < 0 ? +n + 65536 : +n))
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\([{}\\])/g, '$1').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '');
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

export const IMPORT_TYPES = ['.docx', '.pdf', '.txt', '.md', '.markdown', '.html', '.htm', '.rtf', '.csv', '.json', '.log'];

export async function convertFile(buffer, filename) {
  const dot = filename.lastIndexOf('.');
  const ext = dot >= 0 ? filename.slice(dot).toLowerCase() : '';
  const title = (dot > 0 ? filename.slice(0, dot) : filename).trim().slice(0, 120) || 'Uploaded document';
  let html;
  if (ext === '.docx') {
    // keeps headings, bold/italic/underline, lists, links, tables (as text) and images
    html = (await mammoth.convertToHtml({ buffer })).value;
  } else if (ext === '.pdf') {
    const text = (await pdfParse(buffer)).text.replace(/\f/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) throw new UserError('This PDF has no selectable text (it may be a scanned image).');
    html = textToHtml(text);
  } else if (ext === '.html' || ext === '.htm') {
    html = buffer.toString('utf8').replace(/<(script|style|iframe|object)[\s\S]*?<\/\1>/gi, '');
    const m = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    if (m) html = m[1];
  } else if (ext === '.md' || ext === '.markdown') {
    html = markdownToHtml(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  } else if (ext === '.rtf') {
    html = textToHtml(rtfToText(buffer.toString('latin1')));
  } else if (['.txt', '.csv', '.json', '.log'].includes(ext)) {
    html = textToHtml(buffer.toString('utf8').replace(/^\uFEFF/, ''));
  } else if (ext === '.doc') {
    throw new UserError('Old .doc files are not supported. In Word, use File → Save As → .docx, then upload that.');
  } else {
    throw new UserError(`Can't upload ${ext || 'this file'}. Supported: ${IMPORT_TYPES.join(', ')}`);
  }
  if (html.length > 30 * 1024 * 1024) throw new UserError('That document is too large.');
  return { title, html };
}

// ================================================================ download
// Split a document into lines: { runs: [{ text | image, attrs }], attrs }
function toLines(doc) {
  const lines = [];
  new Delta(doc.ops).eachLine((line, attrs) => {
    const runs = line.ops.map((o) =>
      typeof o.insert === 'string' ? { text: o.insert, attrs: o.attributes || {} } : { embed: o.insert, attrs: o.attributes || {} });
    lines.push({ runs, attrs: attrs || {} });
  });
  return lines;
}

// colour helpers ("#abc", "#aabbcc", "rgb(1,2,3)")
function hex(c) {
  if (!c || typeof c !== 'string') return null;
  let m = c.match(/^#([0-9a-f]{3})$/i);
  if (m) return m[1].split('').map((x) => x + x).join('').toUpperCase();
  if ((m = c.match(/^#([0-9a-f]{6})$/i))) return m[1].toUpperCase();
  if ((m = c.match(/^rgba?\((\d+)\D+(\d+)\D+(\d+)/i))) return [m[1], m[2], m[3]].map((n) => (+n).toString(16).padStart(2, '0')).join('').toUpperCase();
  return null;
}
const px = (size) => (size && /^\d+(\.\d+)?px$/.test(size) ? parseFloat(size) : null);
const HEADER_PT = { 1: 26, 2: 20, 3: 16, 4: 14, 5: 12, 6: 11 };
const BODY_PT = 11.5;

function dataImage(src) {
  const m = typeof src === 'string' && src.match(/^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/);
  if (!m) return null;
  return { type: m[1] === 'jpeg' ? 'jpg' : m[1], buf: Buffer.from(m[2], 'base64') };
}
function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  if (buf.slice(0, 3).toString() === 'GIF') return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  return { w: 600, h: 400 };
}

// numbering for ordered lists (per indent level, restarts after other lines)
function makeCounter() {
  const counts = [];
  return (attrs) => {
    const lvl = attrs.indent || 0;
    if (attrs.list !== 'ordered') { counts.length = 0; return null; }
    counts.length = lvl + 1;
    counts[lvl] = (counts[lvl] || 0) + 1;
    return counts[lvl];
  };
}

// ---------------------------------------------------------------- HTML
function inlineHtml(run) {
  if (run.embed) {
    if (run.embed.image) return `<img src="${esc(run.embed.image)}" alt="" style="max-width:100%">`;
    if (run.embed.video) return `<p><a href="${esc(run.embed.video)}">${esc(run.embed.video)}</a></p>`;
    return '';
  }
  const a = run.attrs;
  let h = esc(run.text);
  if (a.code) h = `<code>${h}</code>`;
  if (a.bold) h = `<strong>${h}</strong>`;
  if (a.italic) h = `<em>${h}</em>`;
  if (a.underline) h = `<u>${h}</u>`;
  if (a.strike) h = `<s>${h}</s>`;
  if (a.script === 'sub') h = `<sub>${h}</sub>`;
  if (a.script === 'super') h = `<sup>${h}</sup>`;
  const st = [];
  if (a.color) st.push(`color:${a.color}`);
  if (a.background) st.push(`background:${a.background}`);
  if (a.font && FONTS[a.font]) st.push(`font-family:${FONTS[a.font].css}`);
  if (a.size) st.push(`font-size:${a.size}`);
  if (st.length) h = `<span style="${esc(st.join(';'))}">${h}</span>`;
  if (a.link) h = `<a href="${esc(a.link)}">${h}</a>`;
  return h;
}

function toHtml(title, doc) {
  const lines = toLines(doc);
  const number = makeCounter();
  let body = '', list = null, code = null;
  const close = () => {
    if (list) { body += `</${list}>\n`; list = null; }
    if (code !== null) { body += `<pre>${esc(code.join('\n'))}</pre>\n`; code = null; }
  };
  for (const l of lines) {
    const a = l.attrs;
    number(a);
    if (a['code-block']) {
      if (list) { body += `</${list}>\n`; list = null; }
      (code ??= []).push(l.runs.map((r) => r.text || '').join(''));
      continue;
    }
    const st = [];
    if (a.align) st.push(`text-align:${a.align}`);
    if (a.indent) st.push(`margin-left:${a.indent * 2}em`);
    if (a.lineheight) st.push(`line-height:${a.lineheight}`);
    const style = st.length ? ` style="${st.join(';')}"` : '';
    const inner = l.runs.map(inlineHtml).join('') || '<br>';
    if (a.list) {
      const want = a.list === 'ordered' ? 'ol' : 'ul';
      if (list !== want) { close(); body += `<${want}>\n`; list = want; }
      const box = a.list === 'checked' ? '☑ ' : a.list === 'unchecked' ? '☐ ' : '';
      body += `  <li${style}${box ? ' class="check"' : ''}>${box}${inner}</li>\n`;
      continue;
    }
    close();
    if (a.header) body += `<h${a.header}${style}>${inner}</h${a.header}>\n`;
    else if (a.blockquote) body += `<blockquote${style}>${inner}</blockquote>\n`;
    else body += `<p${style}>${inner}</p>\n`;
  }
  close();
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Roboto:wght@400;700&family=Poppins:wght@400;700&family=Montserrat:wght@400;700&family=Oswald:wght@400;700&family=Lora:wght@400;700&family=Merriweather:wght@400;700&family=Playfair+Display:wght@400;700&family=JetBrains+Mono&family=Caveat:wght@400;700&display=swap">
<style>body{font:16px/1.6 ${FONTS[DEFAULT_FONT].css};max-width:800px;margin:48px auto;padding:0 24px;color:#1d1830}
h1,h2,h3{line-height:1.25}blockquote{border-left:4px solid #b8a4ff;margin:0 0 1em;padding:4px 16px;color:#4b4566}
pre{background:#f3f0fb;padding:14px;border-radius:8px;overflow:auto}code{background:#f3f0fb;padding:1px 4px;border-radius:4px}
li.check{list-style:none}p{margin:0 0 .6em}</style></head>
<body>
${body}</body></html>
`;
}

// ---------------------------------------------------------------- Markdown
function toMarkdown(doc) {
  const out = [];
  const number = makeCounter();
  let inCode = false;
  for (const l of toLines(doc)) {
    const a = l.attrs;
    const n = number(a);
    if (a['code-block']) {
      if (!inCode) { out.push('```'); inCode = true; }
      out.push(l.runs.map((r) => r.text || '').join(''));
      continue;
    }
    if (inCode) { out.push('```'); inCode = false; }
    let t = l.runs.map((r) => {
      if (r.embed) return r.embed.image ? `![](${r.embed.image})` : r.embed.video || '';
      let s = r.text, at = r.attrs;
      if (!s.trim()) return s;
      if (at.code) s = '`' + s + '`';
      if (at.bold) s = `**${s}**`;
      if (at.italic) s = `*${s}*`;
      if (at.strike) s = `~~${s}~~`;
      if (at.link) s = `[${s}](${at.link})`;
      return s;
    }).join('');
    const ind = '  '.repeat(a.indent || 0);
    if (a.header) t = `${'#'.repeat(a.header)} ${t}`;
    else if (a.list === 'bullet') t = `${ind}- ${t}`;
    else if (a.list === 'ordered') t = `${ind}${n}. ${t}`;
    else if (a.list === 'checked') t = `${ind}- [x] ${t}`;
    else if (a.list === 'unchecked') t = `${ind}- [ ] ${t}`;
    else if (a.blockquote) t = `> ${t}`;
    out.push(t);
    if (!a.list) out.push(''); // blank line ends a Markdown paragraph
  }
  if (inCode) out.push('```');
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

// ---------------------------------------------------------------- RTF
function toRtf(doc) {
  const colors = ['000000'];
  const fonts = ['Calibri'];
  const colorIx = (c) => { const h = hex(c); if (!h) return 0; let i = colors.indexOf(h); if (i < 0) { colors.push(h); i = colors.length - 1; } return i + 1; };
  const fontIx = (f) => { const name = FONTS[f]?.word; if (!name) return 0; let i = fonts.indexOf(name); if (i < 0) { fonts.push(name); i = fonts.length - 1; } return i; };
  const enc = (s) => s.replace(/[\\{}]/g, '\\$&').replace(/\t/g, '\\tab ').replace(/[^\x20-\x7e]/g, (c) => {
    const n = c.charCodeAt(0);
    return `\\u${n > 32767 ? n - 65536 : n}?`;
  });
  const number = makeCounter();
  let body = '';
  for (const l of toLines(doc)) {
    const a = l.attrs;
    const n = number(a);
    let pard = '\\pard\\sa120';
    if (a.align) pard += { center: '\\qc', right: '\\qr', justify: '\\qj' }[a.align] || '';
    const indent = (a.indent || 0) * 360 + (a.list ? 360 : 0) + (a.blockquote ? 360 : 0);
    if (indent) pard += `\\li${indent}`;
    if (a.list) pard += '\\fi-240';
    let prefix = '';
    if (a.list === 'bullet') prefix = '\\bullet\\tab ';
    else if (a.list === 'ordered') prefix = `${n}.\\tab `;
    else if (a.list === 'checked') prefix = '\\u9745?\\tab ';
    else if (a.list === 'unchecked') prefix = '\\u9744?\\tab ';
    const hsize = a.header ? HEADER_PT[a.header] * 2 : null;
    const runs = l.runs.map((r) => {
      if (r.embed) return '';
      const at = r.attrs;
      let f = '';
      if (at.bold || a.header) f += '\\b';
      if (at.italic) f += '\\i';
      if (at.underline || at.link) f += '\\ul';
      if (at.strike) f += '\\strike';
      if (at.script === 'super') f += '\\super';
      if (at.script === 'sub') f += '\\sub';
      const sz = hsize || (px(at.size) ? Math.round(px(at.size) * 1.5) : null);
      if (sz) f += `\\fs${sz}`;
      if (at.color) f += `\\cf${colorIx(at.color)}`;
      if (at.font) f += `\\f${fontIx(at.font)}`;
      if (a['code-block'] || at.code) f += `\\f${fontIx('mono')}`;
      return `{${f} ${enc(r.text)}}`;
    }).join('');
    body += `{${pard} ${prefix}${runs}\\par}\n`;
  }
  const fonttbl = fonts.map((f, i) => `{\\f${i} ${f};}`).join('');
  const colortbl = ';' + colors.map((h) => `\\red${parseInt(h.slice(0, 2), 16)}\\green${parseInt(h.slice(2, 4), 16)}\\blue${parseInt(h.slice(4), 16)};`).join('');
  return `{\\rtf1\\ansi\\deff0{\\fonttbl${fonttbl}}{\\colortbl${colortbl}}\\fs23\n${body}}`;
}

// ---------------------------------------------------------------- Word
async function toDocx(title, doc) {
  const heading = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3, 4: HeadingLevel.HEADING_4, 5: HeadingLevel.HEADING_5, 6: HeadingLevel.HEADING_6 };
  const align = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
  const paragraphs = [];
  let olInstance = 0, prevOrdered = false;

  for (const l of toLines(doc)) {
    const a = l.attrs;
    const children = [];
    if (a.list === 'checked' || a.list === 'unchecked') children.push(new TextRun(a.list === 'checked' ? '☑  ' : '☐  '));
    for (const r of l.runs) {
      if (r.embed) {
        const img = r.embed.image && dataImage(r.embed.image);
        if (img && img.type !== 'webp') {
          const { w, h } = imageSize(img.buf);
          const scale = Math.min(1, 600 / w);
          children.push(new ImageRun({ type: img.type, data: img.buf, transformation: { width: Math.round(w * scale), height: Math.round(h * scale) } }));
        }
        continue;
      }
      const at = r.attrs;
      const opts = {
        bold: at.bold || undefined,
        italics: at.italic || undefined,
        underline: at.underline || at.link ? {} : undefined,
        strike: at.strike || undefined,
        color: hex(at.color) || (at.link ? '5B47D6' : undefined),
        shading: hex(at.background) ? { type: ShadingType.CLEAR, color: 'auto', fill: hex(at.background) } : undefined,
        font: at.code || a['code-block'] ? 'Consolas' : at.font && FONTS[at.font] ? FONTS[at.font].word : undefined,
        size: px(at.size) ? Math.round(px(at.size) * 1.5) : undefined, // half-points
        superScript: at.script === 'super' || undefined,
        subScript: at.script === 'sub' || undefined,
      };
      const parts = r.text.split('\t');
      const runs = parts.flatMap((p, i) => (i ? [new TextRun({ ...opts, children: [new Tab()] }), new TextRun({ ...opts, text: p })] : [new TextRun({ ...opts, text: p })]));
      if (at.link) children.push(new ExternalHyperlink({ link: at.link, children: runs.map((x) => x) }));
      else children.push(...runs);
    }

    const p = { children };
    if (a.header && heading[a.header]) p.heading = heading[a.header];
    if (a.align && align[a.align]) p.alignment = align[a.align];
    const lh = parseFloat(a.lineheight);
    if (lh) p.spacing = { line: Math.round(240 * lh) };
    const lvl = Math.min(a.indent || 0, 8);
    if (a.list === 'bullet') p.bullet = { level: lvl };
    else if (a.list === 'ordered') {
      if (!prevOrdered) olInstance++;
      p.numbering = { reference: 'num', level: lvl, instance: olInstance };
    } else if (lvl) p.indent = { left: 720 * lvl };
    prevOrdered = a.list === 'ordered';
    if (a.blockquote) {
      p.indent = { left: 360 + 720 * lvl };
      p.border = { left: { style: BorderStyle.SINGLE, size: 18, color: 'B8A4FF', space: 10 } };
    }
    if (a['code-block']) p.shading = { type: ShadingType.CLEAR, color: 'auto', fill: 'F3F0FB' };
    paragraphs.push(new Paragraph(p));
  }

  const document = new Document({
    creator: 'SyncPad',
    title,
    styles: { default: { document: { run: { font: 'Calibri', size: 23 } } } },
    numbering: {
      config: [{
        reference: 'num',
        levels: Array.from({ length: 9 }, (_, level) => ({
          level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ children: paragraphs }],
  });
  return Packer.toBuffer(document);
}

// ---------------------------------------------------------------- PDF
function toPdf(title, doc) {
  return new Promise((resolve, reject) => {
    const M = 64;
    const pdf = new PDFDocument({ size: 'A4', margins: { top: M, bottom: M, left: M, right: M }, bufferPages: true, info: { Title: title, Creator: 'SyncPad' } });
    const chunks = [];
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    // DejaVu covers Latin, Greek, Cyrillic, symbols and accents
    const fam = { sans: 'DejaVuSans', serif: 'DejaVuSerif', mono: 'DejaVuSansMono' };
    const styles = { sans: ['', '-Bold', '-Oblique', '-BoldOblique'], serif: ['', '-Bold', '-Italic', '-BoldItalic'], mono: ['', '-Bold', '-Oblique', '-BoldOblique'] };
    for (const [k, file] of Object.entries(fam)) {
      styles[k].forEach((suf, i) => pdf.registerFont(`${k}${i}`, `${FONT_DIR}${file}${suf}.ttf`));
    }
    const fontFor = (at, line) => {
      const kind = at.code || line['code-block'] ? 'mono' : FONTS[at.font || DEFAULT_FONT]?.pdf || 'sans';
      return `${kind}${(at.bold || line.header ? 1 : 0) + (at.italic ? 2 : 0)}`;
    };
    const W = pdf.page.width - 2 * M;
    const number = makeCounter();
    const ink = '#1d1830';

    for (const l of toLines(doc)) {
      const a = l.attrs;
      const n = number(a);
      const lvl = a.indent || 0;
      const baseSize = a.header ? HEADER_PT[a.header] : BODY_PT;
      const lineGap = baseSize * ((parseFloat(a.lineheight) || 1.25) - 1.05);
      let x = M + lvl * 22 + (a.blockquote ? 16 : 0);
      if (a.header) pdf.moveDown(0.35);

      // images get their own block
      for (const r of l.runs) {
        const img = r.embed?.image && dataImage(r.embed.image);
        if (img && (img.type === 'png' || img.type === 'jpg')) {
          const { w, h } = imageSize(img.buf);
          const scale = Math.min(1, W / w, 420 / h);
          if (pdf.y + h * scale > pdf.page.height - M) pdf.addPage();
          const ix = a.align === 'center' ? M + (W - w * scale) / 2 : a.align === 'right' ? M + W - w * scale : x;
          pdf.image(img.buf, ix, pdf.y, { width: w * scale });
          pdf.y += h * scale + 6;
        }
      }
      const runs = l.runs.filter((r) => r.text);
      if (!runs.length) {
        if (!l.runs.some((r) => r.embed)) pdf.font('sans0').fontSize(baseSize).text(' ', M, pdf.y, { lineGap });
        continue;
      }

      const y0 = pdf.y;
      // list marker
      if (a.list) {
        const mark = a.list === 'bullet' ? '•' : a.list === 'ordered' ? `${n}.` : a.list === 'checked' ? '☑' : '☐';
        pdf.font('sans0').fontSize(baseSize).fillColor('#6d5bd0').text(mark, x, y0, { width: 20, lineBreak: false });
        pdf.y = y0;
        x += 20;
      }
      const width = M + W - x;

      if (a['code-block']) {
        const t = runs.map((r) => r.text).join('');
        pdf.font('mono0').fontSize(10);
        const h = pdf.heightOfString(t, { width: width - 16 });
        pdf.rect(x, y0 - 2, width, h + 8).fill('#f3f0fb');
        pdf.fillColor(ink).text(t, x + 8, y0 + 2, { width: width - 16 });
        pdf.y += 6;
        pdf.x = M;
        continue;
      }

      const segs = runs.map((r) => {
        const at = r.attrs;
        const size = (a.header ? baseSize : px(at.size) ? px(at.size) * 0.75 : BODY_PT) * (at.script ? 0.7 : 1);
        const color = at.color && hex(at.color) ? '#' + hex(at.color) : at.link ? '#5b47d6' : ink;
        pdf.font(fontFor(at, a)).fontSize(size);
        return { r, at, size, color, font: fontFor(at, a), w: pdf.widthOfString(r.text) };
      });
      const total = segs.reduce((t, sg) => t + sg.w, 0);
      const maxSize = Math.max(...segs.map((sg) => sg.size));

      if ((a.align === 'center' || a.align === 'right') && total <= width) {
        // short centred/right line: place each run ourselves (pdfkit can't mix styles here)
        let cx = a.align === 'center' ? x + (width - total) / 2 : x + width - total;
        for (const sg of segs) {
          const dy = (maxSize - sg.size) * 0.8 + (sg.at.script === 'sub' ? sg.size * 0.35 : sg.at.script === 'super' ? -sg.size * 0.15 : 0);
          if (sg.at.background && hex(sg.at.background)) pdf.rect(cx, y0 + dy, sg.w, sg.size * 1.2).fill('#' + hex(sg.at.background));
          pdf.font(sg.font).fontSize(sg.size).fillColor(sg.color)
            .text(sg.r.text, cx, y0 + dy, { lineBreak: false, underline: !!(sg.at.underline || sg.at.link), strike: !!sg.at.strike, link: sg.at.link || null });
          cx += sg.w;
        }
        pdf.y = y0 + maxSize * 1.2 + lineGap;
      } else {
        segs.forEach((sg, i) => {
          pdf.font(sg.font).fontSize(sg.size).fillColor(sg.color);
          const opts = {
            width, align: a.align === 'justify' ? 'justify' : 'left', lineGap,
            continued: i < segs.length - 1,
            underline: !!(sg.at.underline || sg.at.link), strike: !!sg.at.strike, link: sg.at.link || null,
          };
          if (i === 0) pdf.text(sg.r.text, x, y0, opts);
          else pdf.text(sg.r.text, opts);
        });
      }
      if (a.blockquote) {
        pdf.save().moveTo(x - 12, y0).lineTo(x - 12, pdf.y - lineGap).lineWidth(3).strokeColor('#b8a4ff').stroke().restore();
      }
      pdf.x = M;
      if (a.header) pdf.moveDown(0.2);
    }

    const range = pdf.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      pdf.switchToPage(i);
      pdf.font('sans0').fontSize(9).fillColor('#8a84a8')
        .text(`${title} · ${i + 1} / ${range.count}`, M, pdf.page.height - 44, { width: W, align: 'center', lineBreak: false });
    }
    pdf.end();
  });
}

// ---------------------------------------------------------------- entry
export const EXPORT_FORMATS = {
  pdf: { ext: 'pdf', mime: 'application/pdf' },
  docx: { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  md: { ext: 'md', mime: 'text/markdown; charset=utf-8' },
  txt: { ext: 'txt', mime: 'text/plain; charset=utf-8' },
  html: { ext: 'html', mime: 'text/html; charset=utf-8' },
  rtf: { ext: 'rtf', mime: 'application/rtf' },
};

export async function exportDoc(title, doc, format) {
  const f = EXPORT_FORMATS[format];
  if (!f) throw new UserError('Unknown format');
  let body;
  if (format === 'txt') body = Buffer.from(deltaToText(doc), 'utf8');
  else if (format === 'md') body = Buffer.from(toMarkdown(doc), 'utf8');
  else if (format === 'html') body = Buffer.from(toHtml(title, doc), 'utf8');
  else if (format === 'rtf') body = Buffer.from(toRtf(doc), 'latin1');
  else if (format === 'docx') body = await toDocx(title, doc);
  else body = await toPdf(title, doc);
  return { body, mime: f.mime, ext: f.ext };
}
