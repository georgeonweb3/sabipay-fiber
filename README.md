# SabiPay — pay per explanation, not per month

Nigerian WAEC/JAMB students mostly cannot pay monthly card subscriptions, and parents will not
hand a child an open wallet. SabiPay sells worked exam explanations **per question** over a
Fiber payment channel on CKB: the parent/student sets a hard daily cap (the mandate), each
unlock is one off-chain micropayment, spending stops dead at the cap, and every payment,
block and refund lands in a hash-chained receipt log a parent can audit.

## Run it (no dependencies, Node 18+)
```bash
node server.js          # http://127.0.0.1:4173
node test/run.mjs       # 10 tests incl. adversary eval
```

## How it uses Fiber
One channel, many payments: funds lock on-chain at channel open, each question is an off-chain
balance update (invoice → pay → unlock), net settlement happens at close. That is exactly the
metered / AI-service payment pattern Fiber is built for, at amounts (2–4 CKB) where on-chain
fees or card rails make no sense.

Two channel modes, same product code (`src/core.js`):
- **Simulated (default, labelled in the UI):** `SimulatedChannel` models channel balance
  updates, replay protection and close-settlement locally. It is not a live channel.
- **Live:** set `FIBER_RPC=http://127.0.0.1:8227` (and `FIBER_RPC_PEER` for the payer node) and
  `FiberRpcChannel` talks JSON-RPC 2.0 to a running Fiber node (`fnn`): `new_invoice`
  (currency `Fibt`, hex-shannon amounts), `send_payment`, `list_channels`, `node_info`.
  Fund nodes from the Nervos Pudge testnet faucet; public relays auto-accept channels ≥500 CKB.

## Safety model
Mandate checks run **before** any payment: daily cap, per-question max, subject allowlist,
revocation. Blocked attempts are receipted too. Flagging a bad answer refunds the channel and
restores cap headroom. Receipts are sha256 hash-chained; editing one breaks verification
(test 8). Adversary eval (test 10): an unguarded auto-retry loop spends 300 CKB over 100
questions; SabiPay stops at the 30 CKB cap, 90/100 blocked, 0 overage.

## Honest limitations
Demo content bank (6 worked questions) instead of a live tutor/AI provider — the unlock flow,
pricing and refund path are real, the catalogue is sample data. Simulated channel by default
until a funded testnet `fnn` node is attached. No accounts/auth yet; mandate is per-session.

## Roadmap
Live testnet channel + hosted LSP for phone wallets → tutor marketplace (creators set per-question
price, instant Fiber payout, revenue share) → WhatsApp study-group distribution → stablecoin
(UDT) pricing so parents see naira-equivalent caps.
