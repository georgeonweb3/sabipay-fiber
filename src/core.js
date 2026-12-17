'use strict';
const crypto = require('node:crypto');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// ---- Mandate: the hard cap a parent/student sets before any payment can move ----
class Mandate {
  constructor({ dailyCapCkb = 30, perQuestionMaxCkb = 5, allowedSubjects = null } = {}) {
    this.dailyCapCkb = dailyCapCkb; this.perQuestionMaxCkb = perQuestionMaxCkb;
    this.allowedSubjects = allowedSubjects; this.spentTodayCkb = 0; this.revoked = false;
  }
  check({ amountCkb, subject }) {
    if (this.revoked) return { ok: false, reason: 'mandate_revoked' };
    if (!(amountCkb > 0)) return { ok: false, reason: 'bad_amount' };
    if (amountCkb > this.perQuestionMaxCkb) return { ok: false, reason: 'over_per_question_max' };
    if (this.allowedSubjects && !this.allowedSubjects.includes(subject))
      return { ok: false, reason: 'subject_not_allowed' };
    if (this.spentTodayCkb + amountCkb > this.dailyCapCkb)
      return { ok: false, reason: 'daily_cap_reached', spentTodayCkb: this.spentTodayCkb, dailyCapCkb: this.dailyCapCkb };
    return { ok: true };
  }
  record(amountCkb) { this.spentTodayCkb += amountCkb; }
  refund(amountCkb) { this.spentTodayCkb = Math.max(0, this.spentTodayCkb - amountCkb); }
  revoke() { this.revoked = true; }
}

// ---- Hash-chained receipts: a parent can verify no payment was edited after the fact ----
class ReceiptChain {
  constructor() { this.rows = []; this.head = 'GENESIS'; }
  add(entry) {
    const row = { seq: this.rows.length + 1, prev: this.head, ...entry };
    row.hash = sha(JSON.stringify({ ...row, hash: undefined }));
    this.head = row.hash; this.rows.push(row); return row;
  }
  verify() {
    let prev = 'GENESIS';
    for (const r of this.rows) {
      if (r.prev !== prev) return false;
      if (r.hash !== sha(JSON.stringify({ ...r, hash: undefined }))) return false;
      prev = r.hash;
    }
    return prev === this.head;
  }
}

// ---- Fiber channel: simulated ledger (labelled) + real fnn JSON-RPC adapter ----
// Simulated mode models exactly what a Fiber channel does off-chain: funds locked at open,
// balance updates per payment, net settlement at close. It is NOT a live channel.
class SimulatedChannel {
  constructor(capacityCkb = 500) {
    this.mode = 'simulated'; this.capacityCkb = capacityCkb;
    this.localCkb = capacityCkb; this.remoteCkb = 0; this.open = true;
    this.channelId = 'sim-' + sha(String(Date.now())).slice(0, 16);
    this.seenInvoices = new Set();
  }
  async pay({ invoiceId, amountCkb }) {
    if (!this.open) throw new Error('channel_closed');
    if (this.seenInvoices.has(invoiceId)) throw new Error('invoice_replay_blocked');
    if (amountCkb > this.localCkb) throw new Error('insufficient_channel_balance');
    this.seenInvoices.add(invoiceId);
    this.localCkb -= amountCkb; this.remoteCkb += amountCkb;
    return { paymentHash: sha(invoiceId + amountCkb), status: 'succeeded', mode: this.mode };
  }
  async refund({ amountCkb }) { this.localCkb += amountCkb; this.remoteCkb -= amountCkb; }
  close() { this.open = false; return { settleLocalCkb: this.localCkb, settleRemoteCkb: this.remoteCkb }; }
  state() { return { mode: this.mode, channelId: this.channelId, capacityCkb: this.capacityCkb,
    localCkb: this.localCkb, remoteCkb: this.remoteCkb, open: this.open }; }
}

// Real adapter: talks JSON-RPC 2.0 to a running Fiber node (fnn), default 127.0.0.1:8227.
// Amounts on the wire are hex shannons (1 CKB = 100_000_000 shannons), per Fiber docs.
class FiberRpcChannel {
  constructor(endpoint = process.env.FIBER_RPC || 'http://127.0.0.1:8227') {
    this.mode = 'fiber-rpc'; this.endpoint = endpoint;
  }
  async rpc(method, params) {
    const res = await fetch(this.endpoint, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const body = await res.json();
    if (body.error) throw new Error('fiber_rpc: ' + JSON.stringify(body.error));
    return body.result;
  }
  static toShannonHex(ckb) { return '0x' + BigInt(Math.round(ckb * 1e8)).toString(16); }
  async nodeInfo() { return this.rpc('node_info', []); }
  async listChannels() { return this.rpc('list_channels', [{}]); }
  async newInvoice({ amountCkb, description }) {
    return this.rpc('new_invoice', [{ amount: FiberRpcChannel.toShannonHex(amountCkb),
      currency: 'Fibt', description, expiry: '0xe10' }]);
  }
  async payInvoice(invoiceAddress) { return this.rpc('send_payment', [{ invoice: invoiceAddress }]); }
  async pay({ invoiceId, amountCkb, description }) {
    // Two-party flow in production: tutor node creates invoice, student node pays it.
    // Single-node demo creates then pays via a second node endpoint if FIBER_RPC_PEER is set.
    const inv = await this.newInvoice({ amountCkb, description: description || invoiceId });
    const payer = process.env.FIBER_RPC_PEER ? new FiberRpcChannel(process.env.FIBER_RPC_PEER) : this;
    const result = await payer.payInvoice(inv.invoice_address);
    return { paymentHash: result.payment_hash, status: result.status, mode: this.mode };
  }
  state() { return { mode: this.mode, endpoint: this.endpoint }; }
}

// ---- Demo content bank: worked explanations. Labelled demo content, pluggable provider. ----
const BANK = [
  { id: 'm1', subject: 'maths', priceCkb: 3, q: 'Solve 2x + 6 = 20',
    a: 'Subtract 6 both sides: 2x = 14. Divide by 2: x = 7. Check: 2(7)+6 = 20 ✓' },
  { id: 'm2', subject: 'maths', priceCkb: 3, q: 'A trader buys at ₦4,000 and sells at ₦5,000. % profit?',
    a: 'Profit = ₦1,000. % profit = 1000/4000 × 100 = 25%.' },
  { id: 'e1', subject: 'english', priceCkb: 2, q: 'Choose: "Neither of the boys ___ present." (was/were)',
    a: '"Neither" is singular, so: was. Neither of the boys was present.' },
  { id: 'p1', subject: 'physics', priceCkb: 4, q: 'A car travels 120 km in 2 h. Average speed in m/s?',
    a: '60 km/h. Convert: 60 × 1000 / 3600 = 16.7 m/s.' },
  { id: 'c1', subject: 'chemistry', priceCkb: 4, q: 'Balance: H2 + O2 → H2O',
    a: '2H2 + O2 → 2H2O. Atoms: H 4=4, O 2=2 ✓' },
  { id: 'b1', subject: 'biology', priceCkb: 2, q: 'What organelle produces most ATP?',
    a: 'The mitochondrion — site of aerobic respiration.' },
];

// ---- Product flow: mandate check → channel pay → unlock → receipt. Refund on flag. ----
class SabiPay {
  constructor({ channel = new SimulatedChannel(), mandate = new Mandate() } = {}) {
    this.channel = channel; this.mandate = mandate; this.receipts = new ReceiptChain();
    this.unlocked = new Map(); this.invoiceSeq = 0;
  }
  catalogue() { return BANK.map(({ id, subject, priceCkb, q }) => ({ id, subject, priceCkb, q,
    unlocked: this.unlocked.has(id) })); }
  async unlock(questionId) {
    const item = BANK.find(b => b.id === questionId);
    if (!item) return { ok: false, reason: 'unknown_question' };
    if (this.unlocked.has(questionId)) return { ok: true, alreadyUnlocked: true, answer: item.a };
    const gate = this.mandate.check({ amountCkb: item.priceCkb, subject: item.subject });
    if (!gate.ok) { this.receipts.add({ type: 'blocked', questionId, amountCkb: item.priceCkb, reason: gate.reason });
      return { ok: false, ...gate }; }
    const invoiceId = `inv-${++this.invoiceSeq}-${questionId}`;
    const payment = await this.channel.pay({ invoiceId, amountCkb: item.priceCkb,
      description: `SabiPay ${item.subject} ${questionId}` });
    this.mandate.record(item.priceCkb);
    const receipt = this.receipts.add({ type: 'payment', questionId, subject: item.subject,
      amountCkb: item.priceCkb, invoiceId, paymentHash: payment.paymentHash, mode: payment.mode });
    this.unlocked.set(questionId, receipt);
    return { ok: true, answer: item.a, receipt, channel: this.channel.state() };
  }
  async flagAndRefund(questionId) {
    const receipt = this.unlocked.get(questionId);
    if (!receipt) return { ok: false, reason: 'not_unlocked' };
    if (this.channel.refund) await this.channel.refund({ amountCkb: receipt.amountCkb });
    this.mandate.refund(receipt.amountCkb); this.unlocked.delete(questionId);
    const row = this.receipts.add({ type: 'refund', questionId, amountCkb: receipt.amountCkb });
    return { ok: true, receipt: row };
  }
  state() { return { channel: this.channel.state(),
    mandate: { dailyCapCkb: this.mandate.dailyCapCkb, spentTodayCkb: this.mandate.spentTodayCkb,
      perQuestionMaxCkb: this.mandate.perQuestionMaxCkb, revoked: this.mandate.revoked },
    receipts: this.receipts.rows, receiptsValid: this.receipts.verify() }; }
}

module.exports = { Mandate, ReceiptChain, SimulatedChannel, FiberRpcChannel, SabiPay, BANK, sha };
