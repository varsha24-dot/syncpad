// Client side of the SyncPad protocol (shared with tests).
//
// At most one change is "in flight" to the server; anything typed meanwhile
// is buffered and composed. When the server sends someone else's change we
// transform it against our unacknowledged work, so every copy converges.
// Changes are Quill Deltas, so formatting (bold, colours, fonts, alignment…)
// is synchronised exactly like text.
import Delta from 'quill-delta';

export class SyncClient {
  constructor(revision, { send, applyRemote }) {
    this.revision = revision;
    this.outstanding = null; // { op: Delta, id } sent, waiting for ack
    this.buffer = null;      // Delta typed while waiting
    this.send = send;
    this.applyRemote = applyRemote;
    this.seq = 0;
    this.clientId = Math.random().toString(36).slice(2, 10);
  }

  get pending() { return !!(this.outstanding || this.buffer); }

  nextId() { return `${this.clientId}:${++this.seq}`; }

  applyLocal(change) {
    if (!change.ops.length) return;
    if (!this.outstanding) {
      this.outstanding = { op: change, id: this.nextId() };
      this.send(this.revision, this.outstanding.op, this.outstanding.id);
    } else if (!this.buffer) this.buffer = change;
    else this.buffer = this.buffer.compose(change);
  }

  serverAck() {
    this.revision++;
    if (this.buffer) {
      this.outstanding = { op: this.buffer, id: this.nextId() };
      this.buffer = null;
      this.send(this.revision, this.outstanding.op, this.outstanding.id);
    } else this.outstanding = null;
  }

  // The server's change happened first, so it wins ties.
  serverOp(change) {
    if (this.outstanding) {
      const o = this.outstanding.op;
      this.outstanding.op = change.transform(o, true);
      change = o.transform(change, false);
    }
    if (this.buffer) {
      const b = this.buffer;
      this.buffer = change.transform(b, true);
      change = b.transform(change, false);
    }
    this.revision++;
    this.applyRemote(change);
    return change;
  }

  // Shift a position in the server's latest text past our unsent changes.
  toLocal(index) {
    if (this.outstanding) index = this.outstanding.op.transformPosition(index, true);
    if (this.buffer) index = this.buffer.transformPosition(index, true);
    return index;
  }

  // After a reconnect the server replays what we missed. If one of those is
  // our own in-flight change, the server already has it: treat it as an ack.
  catchUp(entries) {
    for (const { op, opId } of entries) {
      if (this.outstanding && opId === this.outstanding.id) this.serverAck();
      else this.serverOp(new Delta(op.ops));
    }
  }

  resend() {
    if (this.outstanding) this.send(this.revision, this.outstanding.op, this.outstanding.id);
  }
}
