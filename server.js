'use strict';
const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
const { SabiPay, Mandate, SimulatedChannel, FiberRpcChannel } = require('./src/core');
// FIBER_RPC set => real Fiber node adapter. Unset => simulated channel ledger (labelled in UI).
const channel = process.env.FIBER_RPC ? new FiberRpcChannel() : new SimulatedChannel(500);
let app = new SabiPay({ channel, mandate: new Mandate({ dailyCapCkb: 30, perQuestionMaxCkb: 5 }) });
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type }); res.end(type.includes('json') ? JSON.stringify(body) : body); };
const readBody = req => new Promise(r => { let d = ''; req.on('data', c => d += c); req.on('end', () => r(d ? JSON.parse(d) : {})); });

const handler = async (req, res) => {
  req.url = (req.url || '/').split('?')[0].replace(/^\/api\/index\.js/, '') || '/';
  try {
    if (req.url === '/') return send(res, 200, fs.readFileSync(path.join(__dirname, 'public/index.html'), 'utf8'), 'text/html');
    if (req.url === '/api/state') return send(res, 200, { catalogue: app.catalogue(), ...app.state() });
    if (req.url === '/api/unlock' && req.method === 'POST') {
      const { id } = await readBody(req); return send(res, 200, await app.unlock(id)); }
    if (req.url === '/api/refund' && req.method === 'POST') {
      const { id } = await readBody(req); return send(res, 200, await app.flagAndRefund(id)); }
    if (req.url === '/api/mandate' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.revoke) app.mandate.revoke();
      if (b.dailyCapCkb) app.mandate.dailyCapCkb = Number(b.dailyCapCkb);
      return send(res, 200, app.state()); }
    if (req.url === '/api/reset' && req.method === 'POST') {
      app = new SabiPay({ channel: process.env.FIBER_RPC ? channel : new SimulatedChannel(500),
        mandate: new Mandate({ dailyCapCkb: 30, perQuestionMaxCkb: 5 }) });
      return send(res, 200, { ok: true }); }
    send(res, 404, { error: 'not_found' });
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
};
if (require.main === module) {
  http.createServer(handler).listen(process.env.PORT || 4173, () =>
    console.log(`SabiPay demo http://127.0.0.1:${process.env.PORT || 4173} channel=${channel.mode}`));
}
module.exports = handler;
