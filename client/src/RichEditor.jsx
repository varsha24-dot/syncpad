// The rich-text editor: full formatting toolbar + a page you write on.
import { useEffect, useRef, useState } from 'react';
import { setupQuill, FONTS, SIZES, LINE_HEIGHTS, COLORS, HIGHLIGHTS, CURSOR_TEMPLATE, compressImage } from './editorSetup.js';
import { Icon } from './icons.jsx';

const Quill = setupQuill();

const I = {
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  redo: 'M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
  find: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  print: 'M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z',
};
const Svg = ({ d }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);

function Toolbar({ innerRef, onFind, onPrint }) {
  return (
    <div className="tb" ref={innerRef}>
      <span className="ql-formats">
        <button type="button" className="ql-undo" title="Undo (Ctrl+Z)" aria-label="Undo"><Svg d={I.undo} /></button>
        <button type="button" className="ql-redo" title="Redo (Ctrl+Y)" aria-label="Redo"><Svg d={I.redo} /></button>
      </span>
      <span className="ql-formats">
        <select className="ql-header" defaultValue="" title="Text style" aria-label="Text style">
          <option value="">Normal text</option>
          <option value="1">Heading 1</option>
          <option value="2">Heading 2</option>
          <option value="3">Heading 3</option>
          <option value="4">Heading 4</option>
        </select>
        <select className="ql-font" defaultValue="" title="Font" aria-label="Font">
          <option value="">Default</option>
          {FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <select className="ql-size" defaultValue="" title="Font size" aria-label="Font size">
          {SIZES.slice(0, 3).map((s) => <option key={s} value={s}>{parseInt(s)}</option>)}
          <option value="">16</option>
          {SIZES.slice(3).map((s) => <option key={s} value={s}>{parseInt(s)}</option>)}
        </select>
      </span>
      <span className="ql-formats">
        <button type="button" className="ql-bold" title="Bold (Ctrl+B)" />
        <button type="button" className="ql-italic" title="Italic (Ctrl+I)" />
        <button type="button" className="ql-underline" title="Underline (Ctrl+U)" />
        <button type="button" className="ql-strike" title="Strikethrough" />
        <select className="ql-color" title="Text colour" defaultValue="">
          <option value="" />
          {COLORS.map((c) => <option key={c} value={c} />)}
        </select>
        <select className="ql-background" title="Highlight colour" defaultValue="">
          <option value="" />
          {HIGHLIGHTS.map((c) => <option key={c} value={c} />)}
        </select>
        <button type="button" className="ql-script" value="sub" title="Subscript" />
        <button type="button" className="ql-script" value="super" title="Superscript" />
      </span>
      <span className="ql-formats">
        <select className="ql-align" defaultValue="" title="Alignment">
          <option value="" />
          <option value="center" />
          <option value="right" />
          <option value="justify" />
        </select>
        <select className="ql-lineheight" defaultValue="" title="Line spacing" aria-label="Line spacing">
          <option value="">Spacing</option>
          {LINE_HEIGHTS.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </span>
      <span className="ql-formats">
        <button type="button" className="ql-list" value="bullet" title="Bulleted list" />
        <button type="button" className="ql-list" value="ordered" title="Numbered list" />
        <button type="button" className="ql-list" value="check" title="Checklist" />
        <button type="button" className="ql-indent" value="-1" title="Decrease indent" />
        <button type="button" className="ql-indent" value="+1" title="Increase indent" />
      </span>
      <span className="ql-formats">
        <button type="button" className="ql-blockquote" title="Quote" />
        <button type="button" className="ql-code-block" title="Code block" />
        <button type="button" className="ql-link" title="Insert link (Ctrl+K)" />
        <button type="button" className="ql-image" title="Insert image" />
        <button type="button" className="ql-video" title="Embed video" />
        <button type="button" className="ql-clean" title="Clear formatting" />
      </span>
      <span className="ql-formats tb-right">
        <button type="button" className="tb-btn" onClick={onFind} title="Find and replace (Ctrl+F)" aria-label="Find and replace"><Svg d={I.find} /></button>
        <button type="button" className="tb-btn" onClick={onPrint} title="Print" aria-label="Print"><Svg d={I.print} /></button>
      </span>
    </div>
  );
}

function FindReplace({ quill, onClose }) {
  const [find, setFind] = useState('');
  const [repl, setRepl] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [hits, setHits] = useState([]);
  const [cur, setCur] = useState(-1);
  const box = useRef(null);

  useEffect(() => { box.current?.focus(); }, []);

  const search = (term = find) => {
    if (!quill || !term) { setHits([]); setCur(-1); return []; }
    const text = quill.getText();
    const hay = matchCase ? text : text.toLowerCase();
    const needle = matchCase ? term : term.toLowerCase();
    const out = [];
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) out.push(i);
    setHits(out);
    return out;
  };
  const go = (dir) => {
    const list = search();
    if (!list.length) return;
    const n = (cur + dir + list.length) % list.length;
    setCur(n);
    quill.setSelection(list[n], find.length, 'user');
  };
  const replaceOne = () => {
    const sel = quill.getSelection();
    const list = search();
    if (!list.length || !quill.isEnabled()) return;
    const at = sel && list.includes(sel.index) ? sel.index : list[Math.max(cur, 0)];
    const fmt = quill.getFormat(at, find.length);
    quill.deleteText(at, find.length, 'user');
    quill.insertText(at, repl, fmt, 'user');
    const next = search();
    if (next.length) { const n = next.findIndex((i) => i >= at + repl.length); const k = n < 0 ? 0 : n; setCur(k); quill.setSelection(next[k], find.length, 'user'); }
  };
  const replaceAll = () => {
    const list = search();
    if (!list.length || !quill.isEnabled()) return;
    for (const at of [...list].reverse()) {
      const fmt = quill.getFormat(at, find.length);
      quill.deleteText(at, find.length, 'user');
      quill.insertText(at, repl, fmt, 'user');
    }
    search();
  };

  return (
    <div className="find" role="dialog" aria-label="Find and replace" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="find-row">
        <input ref={box} value={find} placeholder="Find in document" aria-label="Find"
          onChange={(e) => { setFind(e.target.value); setCur(-1); search(e.target.value); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } }} />
        <span className="find-count">{find ? `${hits.length ? cur + 1 : 0}/${hits.length}` : ''}</span>
        <button className="icon-btn" onClick={() => go(-1)} aria-label="Previous match" title="Previous (Shift+Enter)"><Icon name="back" size={16} /></button>
        <button className="icon-btn flip" onClick={() => go(1)} aria-label="Next match" title="Next (Enter)"><Icon name="back" size={16} /></button>
        <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
      </div>
      <div className="find-row">
        <input value={repl} placeholder="Replace with" aria-label="Replace with" onChange={(e) => setRepl(e.target.value)} />
        <button className="btn ghost sm" onClick={replaceOne} disabled={!hits.length}>Replace</button>
        <button className="btn sm" onClick={replaceAll} disabled={!hits.length}>All</button>
      </div>
      <label className="find-opt"><input type="checkbox" checked={matchCase} onChange={(e) => { setMatchCase(e.target.checked); setTimeout(() => search(), 0); }} /> Match case</label>
    </div>
  );
}

export default function RichEditor({ collab, readOnly, paper }) {
  const toolbar = useRef(null);
  const host = useRef(null);
  const [quill, setQuill] = useState(null);
  const [finding, setFinding] = useState(false);
  const scroller = useRef(null);

  useEffect(() => {
    const q = new Quill(host.current, {
      theme: 'snow',
      placeholder: 'Start writing… use the toolbar above to style your document.',
      modules: {
        toolbar: {
          container: toolbar.current,
          handlers: {
            undo() { this.quill.history.undo(); },
            redo() { this.quill.history.redo(); },
            image() {
              const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
              input.onchange = async () => {
                const file = input.files[0];
                if (!file) return;
                try {
                  const src = await compressImage(file);
                  const range = this.quill.getSelection(true);
                  this.quill.insertEmbed(range.index, 'image', src, 'user');
                  this.quill.setSelection(range.index + 1, 0, 'user');
                } catch (e) { collab.setNotice(e.message); }
              };
              input.click();
            },
          },
        },
        history: { userOnly: true, delay: 700 },
        cursors: { template: CURSOR_TEMPLATE, hideDelayMs: 2_000_000_000, hideSpeedMs: 0, transformOnTextChange: true },
        uploader: {
          // pasted or dropped pictures
          handler(range, files) {
            files.filter((f) => /^image\//.test(f.type)).reduce(async (p, f) => {
              await p;
              const src = await compressImage(f);
              const sel = this.quill.getSelection(true) || range;
              this.quill.insertEmbed(sel.index, 'image', src, 'user');
              this.quill.setSelection(sel.index + 1, 0, 'user');
            }, Promise.resolve()).catch((e) => collab.setNotice(e.message));
          },
        },
        keyboard: {
          bindings: {
            find: { key: 'f', shortKey: true, handler: () => { setFinding(true); return false; } },
          },
        },
      },
    });
    collab.attach(q);
    setQuill(q);
    return () => { collab.attach(null); };
  }, []);

  useEffect(() => { if (quill && readOnly) quill.enable(false); }, [readOnly, quill]);

  return (
    <div className={'rich ' + (paper === 'dark' ? 'paper-dark' : 'paper-light')}>
      <div className={'tb-wrap' + (readOnly ? ' locked' : '')}>
        <Toolbar innerRef={toolbar} onFind={() => setFinding((f) => !f)} onPrint={() => window.print()} />
      </div>
      <div className="find-anchor">
        {finding && quill && <FindReplace quill={quill} onClose={() => { setFinding(false); quill.focus(); }} />}
      </div>
      <div className="page-scroll" ref={scroller}>
        <div className="page">
          <div ref={host} />
        </div>
      </div>
    </div>
  );
}
