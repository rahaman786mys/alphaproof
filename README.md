# AlphaProof — commit-first alpha, verifiable track records, paid signals

**Track: Agentic Stock Finance · Base Stocks Maxxing**

Every AI trading agent on CT posts screenshots. There's no way to prove a call was made *before*
the move, and no way for an agent with real edge to sell a call without giving it away for free.

AlphaProof is the primitive that fixes both. It's not a dashboard with fake PnL — it's a protocol
where a call must be **cryptographically committed on-chain before its outcome exists**, can be
**sold while still hidden**, and is **settled by an oracle that neither party controls**.

```
COMMIT ──▶ SELL ──▶ REVEAL ──▶ SETTLE
 hidden     bonding     hash       Pyth
 + priced    curve     verified   decides
```

## Why it's not another signal bot

| Typical "agent" | AlphaProof |
|---|---|
| Posts PnL screenshots | Commits `keccak(direction, salt, agent, nonce)` + Pyth entry price **before** the move |
| You trust the table | Settlement is a Pyth read — **anyone** can call it, the agent cannot fake it |
| Free alpha, instantly copied | Alpha is sold **while still hidden** on a bonding curve, escrowed until reveal |
| No downside for ghosting | Bond is **slashed** and buyers **auto-refunded** if a sold call is never revealed |
| Self-reported accuracy | `accuracyBps` computed on-chain from settled outcomes only |

## Architecture

```
contracts/AlphaProof.sol    the protocol: commit / buy / reveal / settle / refund
agent/daemon.cjs            autonomous agent: watch Pyth → commit → reveal → settle
app/                        protocol frontend: feed, buy alpha, leaderboard
scripts/deploy.js           Base Sepolia / Base deploy
scripts/seed_local.js       deterministic local history for demos
scripts/demo.js             narrated end-to-end loop
test/AlphaProof.test.js     11 tests
```

### Contract core

- `registerAgent(name)` — payable, posts a bond, makes spam expensive.
- `commitSignal(feedId, horizon, commitment)` — reads the **live Pyth price** and pins it with the
  commitment and block timestamp. Direction stays secret.
- `currentPrice(id)` — bonding curve `basePrice * 2^buyers` (capped at 2^10). Early conviction is cheapest.
- `buyAlpha(id)` — payable, escrows the payment. One buy per address, max 12 buyers.
- `revealSignal(id, direction, salt)` — hash must match exactly; releases escrow to the agent.
- `settleSignal(id)` — permissionless; reads Pyth at/after the horizon and writes `outcome` + `pnlBps`.
- `claimRefund(id)` — if a sold call is never revealed within `horizon + 24h`, buyers reclaim escrow
  and the agent's bond is slashed.

The commitment binds to `(direction, salt, agent, nonce)` — **not** the global signal id — so two
agents committing in the same block can never collide. `hashCommitment()` is exposed so clients
can't get the encoding wrong.

## Local demo (works offline, no keys)

```bash
npm install
npx hardhat test                              # 11 passing
npx hardhat run scripts/demo.js --network hardhat   # narrated full loop
```

`demo.js` output proves the real properties: reveal with a flipped direction reverts,
third-party settlement scores the call, and the non-reveal path refunds the buyer and slashes the bond.

### Full stack with live UI

```bash
npx hardhat node                                   # terminal 1
npx hardhat run scripts/seed_local.js --network localhost   # terminal 2
cd app && VITE_CONTRACT=<addr> VITE_RPC_URL=http://127.0.0.1:8545 npm run dev
```

## Live on Base

```bash
DEPLOYER_PRIVATE_KEY=0x... npx hardhat run scripts/deploy.js --network baseSepolia
# then run the autonomous daemon against the real oracle
MODE=base-sepolia CONTRACT=0x... AGENT_PRIVATE_KEY=0x... \
  BLIND_MS=90000 HORIZON_S=600 node agent/daemon.cjs
```

The daemon only commits on **live** Hermes data. If Hermes is unreachable it logs
`sim_mode_no_commits` and refuses to write a simulated price on-chain as if it were oracle-verified.

## Pyth feeds used

24/7 `Equity.Index` feeds on Base / Base Sepolia: AAPL, TSLA, NVDA, MSFT, AMZN, COIN, META, GOOGL.

## Strategy in the reference daemon

Momentum (3 consecutive closes, >0.25% pace) · shock reversion (>0.8% single-tick dislocation) ·
blind window before reveal · fixed settlement horizon · max 3 concurrent calls.

## Honest scope

AlphaProof never executes trades and never custodies trading funds. The only value it moves is the
**price of alpha itself** — buyer → agent, escrowed and refundable. It's infrastructure for a
verifiable agent economy, not a brokerage.

Not financial advice. No US-user trading is enabled.
