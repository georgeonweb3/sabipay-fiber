import assert from 'node:assert';
import { createRequire } from 'node:module';
const { Mandate, SimulatedChannel, FiberRpcChannel, SabiPay } = createRequire(import.meta.url)('../src/core.js');
let n = 0; const t = (name, fn) => Promise.resolve().then(fn).then(() => console.log(`ok ${++n} - ${name}`));

await t('unlock pays, reveals answer, writes valid receipt', async () => {
  const app = new SabiPay();
  const r = await app.unlock('m1');
  assert.equal(r.ok, true); assert.match(r.answer, /x = 7/);
  assert.equal(app.state().receiptsValid, true);
  assert.equal(app.state().channel.remoteCkb, 3);
});
await t('re-unlock is free (no double charge)', async () => {
  const app = new SabiPay(); await app.unlock('m1');
  const r = await app.unlock('m1'); assert.equal(r.alreadyUnlocked, true);
  assert.equal(app.state().mandate.spentTodayCkb, 3);
});
await t('daily cap blocks overspend, blocked attempt is receipted', async () => {
  const app = new SabiPay({ mandate: new Mandate({ dailyCapCkb: 5 }) });
  assert.equal((await app.unlock('p1')).ok, true);          // 4 CKB
  const r = await app.unlock('m1');                          // +3 would exceed 5
  assert.equal(r.ok, false); assert.equal(r.reason, 'daily_cap_reached');
  assert.equal(app.state().receipts.at(-1).type, 'blocked');
});
await t('per-question max and subject allowlist enforced', async () => {
  const app = new SabiPay({ mandate: new Mandate({ perQuestionMaxCkb: 3, allowedSubjects: ['maths'] }) });
  assert.equal((await app.unlock('p1')).reason, 'over_per_question_max');
  assert.equal((await app.unlock('e1')).reason, 'subject_not_allowed');
});
await t('revoked mandate stops all payments', async () => {
  const app = new SabiPay(); app.mandate.revoke();
  assert.equal((await app.unlock('m1')).reason, 'mandate_revoked');
});
await t('flag refunds to channel and cap', async () => {
  const app = new SabiPay(); await app.unlock('c1');
  assert.equal((await app.flagAndRefund('c1')).ok, true);
  assert.equal(app.state().mandate.spentTodayCkb, 0);
  assert.equal(app.state().channel.remoteCkb, 0);
  assert.equal(app.state().receiptsValid, true);
});
await t('invoice replay blocked at channel layer', async () => {
  const ch = new SimulatedChannel(100);
  await ch.pay({ invoiceId: 'inv-1', amountCkb: 3 });
  await assert.rejects(() => ch.pay({ invoiceId: 'inv-1', amountCkb: 3 }), /replay/);
});
await t('receipt tampering detected', async () => {
  const app = new SabiPay(); await app.unlock('m1');
  app.receipts.rows[0].amountCkb = 999;
  assert.equal(app.receipts.verify(), false);
});
await t('fiber RPC amount encoding is hex shannons', () => {
  assert.equal(FiberRpcChannel.toShannonHex(500), '0xba43b7400'); // documented 500 CKB value
  assert.equal(FiberRpcChannel.toShannonHex(3), '0x11e1a300');
});

// Adversary eval: a buggy/auto-retry agent asking endlessly.
await t('ADVERSARY: unguarded drains 300 CKB, SabiPay stops at 30 cap, 0 overage', async () => {
  const ids = ['m1','m2','e1','p1','c1','b1'];
  // Unguarded: fresh unlock each loop (new session, no cap) — 100 questions × 3 CKB avg model
  let unguarded = 0; const ch = new SimulatedChannel(100000);
  for (let i = 0; i < 100; i++) { await ch.pay({ invoiceId: 'u' + i, amountCkb: 3 }); unguarded += 3; }
  // Guarded: same loop through SabiPay, re-locking between asks to simulate new questions
  const app = new SabiPay({ mandate: new Mandate({ dailyCapCkb: 30 }) });
  let blocked = 0;
  for (let i = 0; i < 100; i++) {
    const id = ids[i % ids.length]; app.unlocked.delete(id);
    const r = await app.unlock(id); if (!r.ok) blocked++;
  }
  console.log(`\n  eval: unguarded spent=${unguarded} CKB | SabiPay spent=${app.mandate.spentTodayCkb} CKB cap=30 blocked=${blocked}/100 receiptsValid=${app.receipts.verify()}`);
  assert.equal(unguarded, 300);
  assert.ok(app.mandate.spentTodayCkb <= 30);
  assert.ok(blocked > 80);
});
console.log(`\n${n}/${n} tests passed`);
