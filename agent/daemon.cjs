// AlphaProof autonomous agent daemon.
//
// A real agent loop, end to end:
//   1. WATCH   — poll Pyth prices (Hermes) for a basket of tokenized stocks
//   2. COMMIT  — when the strategy sees edge, commit a HIDDEN call on-chain
//                (keccak(direction, salt, agent, nonce) + Pyth entry price)
//   3. SELL    — the call sits purchasable on the contract's bonding curve
//   4. REVEAL  — after a short blind window, disclose direction + salt on-chain
//   5. SETTLE  — after the horizon, settle against Pyth (anyone can, the agent does)
//
// The salt and direction live only in this process's local state until reveal.
// Nothing is recorded on-chain that isn't first cryptographically committed.
//
// Env:
//   MODE            local | base-sepolia | base   (default local)
//   CONTRACT        deployed AlphaProof address (required on-chain)
//   AGENT_PRIVATE_KEY  funded key (required on-chain)
//   RPC_URL         override RPC
//   STATE_FILE      pending-commit state (default ./agent-state.json)
//   POLL_MS         price poll interval (default 15000)
//   BLIND_MS        how long a call stays hidden before reveal (default 90000)
//   HORIZON_S       settlement horizon attached to each call (default 600)
//   PYTH_API_KEY    optional Pyth Hermes key

const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");

const MODE = process.env.MODE || "local";
const POLL_MS = parseInt(process.env.POLL_MS || "15000", 10);
const BLIND_MS = parseInt(process.env.BLIND_MS || "90000", 10);
const HORIZON_S = parseInt(process.env.HORIZON_S || "600", 10);
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, "agent-state.json");

const FEEDS = [
  { symbol: "AAPL", id: "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36" },
  { symbol: "TSLA", id: "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0" },
  { symbol: "NVDA", id: "0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852" },
  { symbol: "MSFT", id: "0xd9144b30a3a162a2748d384dc53387571f3ec77b9edfe31739349396ed67a63a" },
  { symbol: "AMZN", id: "0x329635cf9e705e01ed2d842fafbb6c426d7e5630e75847740d89957222fd68b8" },
  { symbol: "COIN", id: "0x49387483ff50427bf0ff5928082b0cf16331421067c59f4c582a07aa117db1ac" },
  { symbol: "META", id: "0x2cc0c022f7f37920485a5947f3cea8633783b6cb7fff6d94ee52f48687b7783d" },
  { symbol: "GOOGL", id: "0xad519718d387de4f0d7d29ea16a3730ce42e49c59fef6fba6fc9bac477645f6f" },
];

const PYTH_CORE = {
  "base-sepolia": "0xA2aa501b19aff244D90cc15a4Cf739D2725B5729",
  base: "0x8250f4aF4B972684F7b336503E2D6dFeDeB1487a",
};
const RPCS = {
  "base-sepolia": process.env.RPC_URL || "https://sepolia.base.org",
  base: process.env.RPC_URL || "https://mainnet.base.org",
};

const AP_ABI = [
  "function registerAgent(string name) payable",
  "function agents(address) view returns (string name,uint256 committed,uint256 revealed,uint256 settled,uint256 correct,uint256 earned,uint256 bond,uint256 nextNonce,bool exists)",
  "function signalCount() view returns (uint256)",
  "function commitSignal(bytes32 feedId,uint32 horizon,bytes32 commitment) returns (uint256)",
  "function revealSignal(uint256 id,int8 direction,bytes32 salt)",
  "function settleSignal(uint256 id) returns (int8)",
  "function getSignal(uint256 id) view returns (tuple(address agent,bytes32 feedId,bytes32 commitment,uint64 nonce,int64 entryPrice,int32 entryExpo,uint64 committedAt,uint32 horizon,bool revealed,bool settled,int8 direction,int64 exitPrice,int32 exitExpo,int8 outcome,int32 pnlBps,uint256 escrowed,uint8 buyers,bool refunded))",
  "function hashCommitment(int8 direction,bytes32 salt,address agent,uint256 nonce) pure returns (bytes32)",
  "function currentPrice(uint256 id) view returns (uint256)",
  "function accuracyBps(address agent) view returns (uint256)",
  "event SignalCommitted(uint256 indexed id,address indexed agent,bytes32 indexed feedId,bytes32 commitment,int64 entryPrice,int32 entryExpo,uint32 horizon)",
  "event SignalRevealed(uint256 indexed id,address indexed agent,int8 direction)",
  "event SignalSettled(uint256 indexed id,address indexed agent,int8 outcome,int32 pnlBps,int64 exitPrice,int32 exitExpo)",
];
const PYTH_ABI = [
  "function updatePriceFeeds(bytes[] calldata data) payable",
  "function getUpdateFee(bytes[] calldata data) view returns (uint256)",
];

const state = new Map();   // symbol -> { price, history[] }
const pending = loadState(); // id -> { symbol, feedId, direction, salt, commitTs, revealed, settled, blindUntil }
const LOG = path.join(__dirname, "agent-log.jsonl");

function log(ev, extra = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ev, ...extra });
  console.log(line);
  try { fs.appendFileSync(LOG, line + "\n"); } catch (_) {}
}

function loadState() {
  try { return new Map(Object.entries(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")))); }
  catch { return new Map(); }
}
function saveState() {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(Object.fromEntries(pending), null, 2)); } catch (_) {}
}

async function fetchPrices() {
  const qs = FEEDS.map((f) => `ids[]=${f.id}`).join("&");
  const headers = {};
  if (process.env.PYTH_API_KEY) headers["x-api-key"] = process.env.PYTH_API_KEY;
  const res = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?${qs}&parsed=true`, { headers });
  if (!res.ok) throw new Error(`Hermes ${res.status}`);
  const json = await res.json();
  return { parsed: json.parsed || [], binary: json.binary?.data || [], live: true };
}

// Labeled simulation when Hermes is unreachable. In this mode the daemon never
// writes to chain — a simulated price must never become an on-chain claim.
const SIM_SEED = { AAPL: 250, TSLA: 240, NVDA: 175, MSFT: 425, AMZN: 210, COIN: 320, META: 590, GOOGL: 175 };
const sim = new Map();
function simPrices() {
  const parsed = FEEDS.map((f) => {
    let s = sim.get(f.symbol);
    if (!s) { s = { price: SIM_SEED[f.symbol], drift: (Math.random() - 0.5) * 0.0015 }; sim.set(f.symbol, s); }
    s.price *= 1 + s.drift + (Math.random() - 0.5) * 0.0007;
    return { id: f.id.slice(2), price: { price: Math.round(s.price * 1e8), expo: -8, conf: 1e6 } };
  });
  return { parsed, binary: [], live: false };
}

// ---- strategy: commit only when there is a defensible edge -----------------
function decide(symbol) {
  const st = state.get(symbol);
  if (!st || st.history.length < 4) return null;
  const h = st.history;
  const n = h.length;
  const last = h[n - 1];
  const prev = h[n - 2];
  const ref = h[Math.max(0, n - 6)];

  const trendPct = ref > 0 ? ((last - ref) / ref) * 100 : 0;

  // Momentum: three consecutive closes in the same direction with real pace.
  if (last > prev && prev > h[n - 3] && trendPct > 0.25) {
    return { direction: 1, reason: `momentum +${trendPct.toFixed(2)}% over ${n - Math.max(0, n - 6)} ticks` };
  }
  if (last < prev && prev < h[n - 3] && trendPct < -0.25) {
    return { direction: -1, reason: `momentum ${trendPct.toFixed(2)}% over ${n - Math.max(0, n - 6)} ticks` };
  }

  // Shock reversion: a sharp single-tick dislocation tends to mean-revert.
  const tickPct = prev > 0 ? ((last - prev) / prev) * 100 : 0;
  if (tickPct < -0.8) return { direction: 1, reason: `shock reversion: ${tickPct.toFixed(2)}% single tick` };
  if (tickPct > 0.8) return { direction: -1, reason: `shock reversion: ${tickPct.toFixed(2)}% single tick` };

  return null;
}

// ---- chain -----------------------------------------------------------------
async function setup() {
  if (MODE === "local") return null;
  const pk = process.env.AGENT_PRIVATE_KEY;
  const addr = process.env.CONTRACT;
  if (!pk || !addr) throw new Error("CONTRACT and AGENT_PRIVATE_KEY required for on-chain modes");

  const provider = new ethers.JsonRpcProvider(RPCS[MODE]);
  const wallet = new ethers.Wallet(pk, provider);
  const ap = new ethers.Contract(addr, AP_ABI, wallet);
  const pyth = new ethers.Contract(PYTH_CORE[MODE], PYTH_ABI, wallet);

  const me = await ap.agents(wallet.address);
  if (!me.exists) {
    const tx = await ap.registerAgent(process.env.AGENT_NAME || "AlphaProof Agent", { value: ethers.parseEther("0.001") });
    await tx.wait();
    log("agent_registered", { address: wallet.address });
  }
  log("chain_ready", { mode: MODE, agent: wallet.address, contract: addr, accuracyBps: String(await ap.accuracyBps(wallet.address)) });
  return { provider, wallet, ap, pyth };
}

async function pushPyth(chain, binary) {
  if (!chain || !binary.length) return;
  try {
    const fee = await chain.pyth.getUpdateFee(binary);
    const tx = await chain.pyth.updatePriceFeeds(binary, { value: fee });
    await tx.wait();
  } catch (e) {
    log("pyth_push_failed", { err: String(e.message || e).slice(0, 160) });
  }
}

async function doCommit(chain, feed, direction, reason) {
  // The salt never leaves this process before reveal.
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const me = await chain.ap.agents(chain.wallet.address);
  const commitment = await chain.ap.hashCommitment(direction, salt, chain.wallet.address, me.nextNonce);
  const tx = await chain.ap.commitSignal(feed.id, HORIZON_S, commitment);
  const receipt = await tx.wait();

  // read the id out of the event
  let id = null;
  for (const lg of receipt.logs) {
    try {
      const parsed = chain.ap.interface.parseLog(lg);
      if (parsed?.name === "SignalCommitted") id = parsed.args.id;
    } catch (_) {}
  }
  if (id === null) throw new Error("commit event not found");

  pending.set(String(id), {
    symbol: feed.symbol, feedId: feed.id,
    direction, salt, commitTs: Date.now(),
    blindUntil: Date.now() + BLIND_MS, revealed: false, settled: false,
  });
  saveState();
  log("committed", { id: String(id), symbol: feed.symbol, direction, blindMs: BLIND_MS, horizon: HORIZON_S, reason, tx: receipt.hash });
  return id;
}

async function doReveal(chain, id, rec) {
  const tx = await chain.ap.revealSignal(id, rec.direction, rec.salt);
  const r = await tx.wait();
  rec.revealed = true;
  rec.revealTs = Date.now();
  saveState();
  log("revealed", { id: String(id), symbol: rec.symbol, direction: rec.direction, tx: r.hash });
}

async function doSettle(chain, id, rec) {
  const tx = await chain.ap.settleSignal(id);
  const r = await tx.wait();
  let outcome = null, pnlBps = null;
  for (const lg of r.logs) {
    try {
      const parsed = chain.ap.interface.parseLog(lg);
      if (parsed?.name === "SignalSettled") { outcome = parsed.args.outcome; pnlBps = parsed.args.pnlBps; }
    } catch (_) {}
  }
  rec.settled = true;
  saveState();
  log("settled", { id: String(id), symbol: rec.symbol, outcome: String(outcome), pnlBps: String(pnlBps), tx: r.hash, accuracyBps: String(await chain.ap.accuracyBps(chain.wallet.address)) });
}

// ---- main loop -------------------------------------------------------------
async function tick(chain) {
  let feeds;
  try {
    feeds = await fetchPrices();
  } catch (e) {
    feeds = simPrices();
    if (!tick._warned) { log("hermes_unavailable_sim_mode", { err: String(e.message || e) }); tick._warned = true; }
  }

  for (const p of feeds.parsed) {
    const f = FEEDS.find((x) => x.id.slice(2) === p.id || x.id === p.id);
    if (!f) continue;
    const float = Number(p.price.price) * Math.pow(10, Number(p.price.expo));
    let st = state.get(f.symbol);
    if (!st) { st = { price: 0, history: [] }; state.set(f.symbol, st); }
    st.price = float;
    st.history.push(float);
    if (st.history.length > 24) st.history.shift();
  }

  await pushPyth(chain, feeds.binary);

  if (!chain) {
    // local mode: exercise the full state machine in memory and log it
    for (const f of FEEDS) {
      const d = decide(f.symbol);
      if (d) log("would_commit", { symbol: f.symbol, direction: d.direction, reason: d.reason, live: feeds.live });
    }
    return;
  }

  // advance in-flight calls
  for (const [id, rec] of pending) {
    try {
      if (!rec.revealed && Date.now() >= rec.blindUntil) {
        await doReveal(chain, id, rec);
      } else if (rec.revealed && !rec.settled) {
        const s = await chain.ap.getSignal(id);
        const settleAt = Number(s.committedAt) + Number(s.horizon);
        if (Math.floor(Date.now() / 1000) >= settleAt) await doSettle(chain, id, rec);
      }
    } catch (e) {
      log("advance_failed", { id: String(id), err: String(e.message || e).slice(0, 200) });
    }
  }

  // only commit on live oracle data — never turn a simulation into a claim
  if (!feeds.live) {
    log("sim_mode_no_commits", { note: "Hermes unreachable; refusing to commit simulated prices on-chain" });
    return;
  }

  const open = (await chain.ap.agents(chain.wallet.address)).nextNonce;
  if (pending.size >= 3) return; // keep the book small and legible

  for (const f of FEEDS) {
    const d = decide(f.symbol);
    if (!d) continue;
    const already = [...pending.values()].some((r) => r.symbol === f.symbol && !r.settled);
    if (already) continue;
    await doCommit(chain, f, d.direction, d.reason);
    if (pending.size >= 3) break;
  }
  void open;
}

async function main() {
  const chain = await setup();
  log("daemon_start", { mode: MODE, feeds: FEEDS.map((f) => f.symbol), pollMs: POLL_MS, blindMs: BLIND_MS, horizon: HORIZON_S });
  for (;;) {
    try { await tick(chain); } catch (e) { log("tick_failed", { err: String(e.message || e).slice(0, 200) }); }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { FEEDS, decide, loadState };
