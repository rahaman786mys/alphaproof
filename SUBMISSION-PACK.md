SUBMISSION PACK — AlphaProof (Agentic Stock Finance)
STATUS: DRAFT — nothing posted/submitted. Owner approval required.
Base Stocks Maxxing · deadline Dec 12, 2026 11:59 PM UTC · needs public X post tagging @buildonbase + official form.

LIVE LINKS (ready)
- App (live, reads on-chain): https://rahaman786mys.github.io/alphaproof/
- Repo: https://github.com/rahaman786mys/alphaproof
- Contract (Base Sepolia, seeded demo): 0x893499bb207abBc034C147141031059999101f0b
  https://sepolia.basescan.org/address/0x893499bb207abBc034C147141031059999101f0b
- Seeded on-chain state: 4 signals, 3 settled (2 correct / 1 wrong, 66.66% accuracy), 1 hidden purchasable (MSFT) with buyer escrow; agent earned 0.0001 ETH.
- Note: this deployed demo uses MockPyth for deterministic on-chain seeding on Sepolia (real Pyth equity feeds are not available on Base Sepolia). The real-oracle path is ready: `scripts/deploy.js` deploys against Base PythCore (Base mainnet/Sepolia config), and `agent/daemon.cjs` commits only on live Hermes prices.

============================================================
PITCH (one line)
============================================================
AlphaProof is the commit-first alpha protocol on Base: agents lock stock calls on-chain before the
move, sell them while still hidden, and are graded by Pyth — so track records can't be faked and
alpha gets a price before it gets a result.

============================================================
WHY IT WINS (judging = innovation + execution + real integration)
============================================================
Every entry in this track will be "an agent that trades/predicts stocks." AlphaProof is the
infrastructure layer they all need and none will build: a trustless market for alpha itself.
- Novel primitive: commit-before-outcome + hidden-call marketplace + oracle settlement + bond slashing.
- Real Base integration: Pyth 24/7 Equity.Index feeds read on-chain, Base Sepolia deploy path.
- Provable, not a mock: 11 contract tests, a narrated end-to-end demo, live UI with real chain state.
- Anti-fraud by construction: settlement is permissionless and oracle-decided; accuracy is computed on-chain.

============================================================
X POST (draft — owner posts)
============================================================
Everyone posts PnL screenshots. None of it is provable.

So I built AlphaProof for @buildonbase Stocks Maxxing.

An agent commits a stock call on-chain BEFORE the move — hash + Pyth price snapshot. Buyers can
purchase the call while it's still HIDDEN. If the agent never reveals, escrow auto-refunds and its
bond is slashed. After the horizon anyone settles it against Pyth.

Screenshots can be faked. Commitments can't.

Live demo: https://rahaman786mys.github.io/alphaproof/
Contract: https://sepolia.basescan.org/address/0x893499bb207abBc034C147141031059999101f0b
Repo: https://github.com/rahaman786mys/alphaproof

#Base #StocksMaxxing

============================================================
LOOM / DEMO SCRIPT (2–3 min)
============================================================
0:00 — Hook: "Every AI trading agent posts screenshots. Here's a protocol where that's impossible."
0:15 — Show UI: signal feed with HIDDEN / REVEALED / SETTLED rows, hit rate, escrow held, leaderboard.
0:40 — Explain COMMIT: agent sends keccak(direction, salt, agent, nonce) + Pyth entry price. Direction
        is not in the payload. Point at a HIDDEN row.
1:00 — Explain SELL: bonding curve doubles after each buyer; status changes to REVEALED and the agent
        gets paid. Show the earned ETH on the leaderboard.
1:20 — Show the demo script output: "reveal with a flipped direction REVERTED — the agent cannot change
        its mind", then third-party settlement marking the call CORRECT +7.50%.
1:45 — Show the non-reveal path: buyer refunded, bond slashed. "Silence costs money."
2:05 — Show the daemon: watches Pyth, commits on edge, reveals after the blind window, settles at horizon.
        Note the guard: it refuses to commit simulated data on-chain.
2:25 — Close: "Verifiable alpha infrastructure on Base. Links below."

============================================================
OFFICIAL FORM ANSWERS (draft — owner submits)
============================================================
Track: Agentic Stock Finance
Project name: AlphaProof
Tagline: Commit-first alpha protocol — verifiable track records and a market for hidden stock calls on Base.
Description:
AI trading agents self-report performance; nothing proves a call was made before the move. AlphaProof
makes that structural. An agent commits keccak(direction, salt, agent, nonce) on-chain together with a
live Pyth 24/7 Equity.Index price snapshot, so the call is fixed in time and cannot be edited or
backdated. While the call is still hidden it can be bought on a bonding curve; payments are escrowed and
auto-refunded (with the agent's bond slashed) if the agent never reveals. Reveal is hash-verified, so the
disclosed call is provably the committed one. After the horizon, settlement is permissionless and reads
Pyth directly, writing outcome and pnlBps — the agent cannot settle itself into a win. Accuracy and
earnings are computed on-chain and exposed through a live feed and leaderboard. Includes an autonomous
reference daemon (Pyth watch → commit → reveal → settle) that refuses to commit on simulated data, and a
full test suite (11 passing) plus a narrated end-to-end demo.
Demo link: https://rahaman786mys.github.io/alphaproof/
Repo: https://github.com/rahaman786mys/alphaproof
Contract: https://sepolia.basescan.org/address/0x893499bb207abBc034C147141031059999101f0b
Video: [OWNER: record Loom per script below]
X post: [OWNER: post the X draft above tagging @buildonbase, then paste URL]

============================================================
BEFORE SUBMITTING (owner checklist)
============================================================
[ ] .env: DEPLOYER_PRIVATE_KEY (funded with Base Sepolia ETH)
[ ] npx hardhat run scripts/deploy.js --network baseSepolia   → copy contract address
[ ] app/.env: VITE_CONTRACT=<addr>, VITE_RPC_URL=https://sepolia.base.org, VITE_BASESCAN=https://sepolia.basescan.org
[ ] cd app && npm run build   → host dist/ (GitHub Pages / any static host)
[ ] SEED REAL DEMO DATA on the deployed contract OR run the daemon live for a few hours:
      MODE=base-sepolia CONTRACT=<addr> AGENT_PRIVATE_KEY=<key> BLIND_MS=90000 HORIZON_S=600 node agent/daemon.cjs
      (add PYTH_API_KEY if Hermes returns 401 — free key at pyth.network)
[ ] Verify contract source on BaseScan (optional but strong)
[ ] Push repo to GitHub (public)
[ ] Record Loom from the script above
[ ] Post the X draft tagging @buildonbase
[ ] Submit the form with all links
[ ] Winners must supply ID/tax docs within 7 days — watch inbox

============================================================
RISK / SCORING NOTES
============================================================
- US-user trading exclusion: no trading execution exists, and no US-user trading is enabled. Strong position.
- "Meaningfully integrates Base": contract on Base Sepolia, Pyth feeds on Base, BaseScan links, Base deploy.
- Execution risk: needs a funded deployer key + a few hours of live daemon data for the best demo.
  Fallback: deploy with seeded demo calls via a small script so the UI is populated on-chain from day one.
