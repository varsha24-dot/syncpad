// Fuzz test: several clients make random rich-text edits (typing, deleting,
// bold/colour/heading changes) with random network delays. Every copy must
// end up identical to the server's.
import Delta from 'quill-delta';
import { SyncClient } from '../src/sync.js';

const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const FORMATS = [{ bold: true }, { italic: true }, { color: '#e11d48' }, { bold: null }, { font: 'serif' }, { size: '24px' }];
const LINE = [{ header: 1 }, { align: 'center' }, { list: 'bullet' }, { header: null }];

function randomChange(doc) {
  const len = doc.length(); // includes trailing \n which must stay
  const at = rnd(len);
  const r = Math.random();
  if (r < 0.45) return new Delta().retain(at).insert(pick(['a', 'hey ', '\n', 'xyz', '!']), Math.random() < 0.3 ? pick(FORMATS.filter((f) => !Object.values(f).includes(null))) : undefined);
  if (r < 0.7) { const n = Math.min(1 + rnd(4), len - 1 - at); return n > 0 ? new Delta().retain(at).delete(n) : new Delta(); }
  if (r < 0.9) { const n = Math.min(1 + rnd(6), len - at); return new Delta().retain(at).retain(n, pick(FORMATS)); }
  // line format: apply to a newline character
  const text = doc.ops.map((o) => (typeof o.insert === 'string' ? o.insert : ' ')).join('');
  const nl = text.indexOf('\n', at);
  return new Delta().retain(nl).retain(1, pick(LINE));
}

function serverApply(server, m) {
  let op = new Delta(m.op.ops);
  for (const h of server.hist.slice(m.rev)) op = new Delta(h.ops).transform(op, true);
  server.doc = server.doc.compose(op);
  server.hist.push(op);
  return op;
}

// Same content + formatting, ignoring how the ops happen to be split up
function canonical(doc) {
  const out = [];
  for (const o of doc.ops) {
    const a = Object.entries(o.attributes || {}).filter(([, v]) => v != null).sort();
    const key = JSON.stringify(a);
    const text = typeof o.insert === 'string' ? o.insert : JSON.stringify(o.insert);
    if (out.length && out[out.length - 1][1] === key && typeof o.insert === 'string') out[out.length - 1][0] += text;
    else out.push([text, key]);
  }
  return JSON.stringify(out);
}

let runs = 0;
for (let run = 0; run < 400; run++) {
  const start = new Delta().insert('Hello world\nSecond line\n');
  const server = { doc: start, hist: [] };
  const q = [];
  const clients = [0, 1, 2].map((i) => {
    const c = { doc: start, inbox: [] };
    c.sync = new SyncClient(0, {
      send: (rev, op, id) => q.push({ from: i, rev, op: { ops: op.ops }, id }),
      applyRemote: (op) => { c.doc = c.doc.compose(op); },
    });
    return c;
  });
  const deliverServer = () => {
    const m = q.shift();
    const op = serverApply(server, m);
    clients.forEach((c, i) => c.inbox.push(i === m.from ? { ack: 1 } : { op: { ops: op.ops } }));
  };
  const deliverClient = (c) => {
    const m = c.inbox.shift();
    if (m.ack) c.sync.serverAck(); else c.sync.serverOp(new Delta(m.op.ops));
  };
  for (let k = 0; k < 250; k++) {
    const r = Math.random();
    if (r < 0.4) {
      const c = pick(clients);
      const ch = randomChange(c.doc);
      if (ch.ops.length) { c.doc = c.doc.compose(ch); c.sync.applyLocal(ch); }
    } else if (r < 0.7 && q.length) deliverServer();
    else { const c = pick(clients); if (c.inbox.length) deliverClient(c); }
  }
  while (q.length || clients.some((c) => c.inbox.length)) {
    if (q.length) deliverServer();
    for (const c of clients) while (c.inbox.length) deliverClient(c);
  }
  for (const c of clients) {
    if (canonical(c.doc) !== canonical(server.doc)) {
      console.error('DIVERGED', JSON.stringify(c.doc), JSON.stringify(server.doc));
      process.exit(1);
    }
  }
  runs++;
}
console.log(`all converged (${runs} runs × 3 clients, rich-text edits with random delays)`);
