import { useCallback, useEffect, useMemo, useState } from 'react';
import { ethers } from 'ethers';
import { AP_ABI, CONFIG, HAS_CONTRACT, symbolFor } from './config';
import './App.css';

interface Sig {
  id: number;
  agent: string;
  symbol: string;
  entry: number;
  direction: number;
  outcome: number;
  pnlBps: number;
  committedAt: number;
  horizon: number;
  revealed: boolean;
  settled: boolean;
  buyers: number;
  escrowed: bigint;
  price: bigint;
}

interface AgentRow {
  address: string;
  name: string;
  committed: number;
  settled: number;
  correct: number;
  earned: string;
  accuracy: number;
}

const fmtUsd = (n: number) => (isFinite(n) ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-');
const fmtEth = (b: bigint) => Number(ethers.formatEther(b)).toFixed(4);
const timeLeft = (s: Sig) => {
  const d = s.committedAt + s.horizon - Math.floor(Date.now() / 1000);
  return d <= 0 ? 'settleable' : `${Math.floor(d / 60)}m ${d % 60}s`;
};
const statusOf = (s: Sig) => (s.settled ? 'settled' : s.revealed ? 'revealed' : 'hidden');

export default function App() {
  const [signals, setSignals] = useState<Sig[]>([]);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [filter, setFilter] = useState<'all' | 'open' | 'settled'>('all');

  const provider = useMemo(() => new ethers.JsonRpcProvider(CONFIG.RPC), []);
  const read = useMemo(() => (HAS_CONTRACT ? new ethers.Contract(CONFIG.CONTRACT, AP_ABI, provider) : null), [provider]);

  const load = useCallback(async () => {
    if (!read) { setLoading(false); return; }
    setErr(''); setLoading(true);
    try {
      const count = Number(await read.signalCount());
      const start = Math.max(0, count - 60);
      const rows: Sig[] = [];
      for (let i = count - 1; i >= start; i--) {
        const s = await read.getSignal(i);
        rows.push({
          id: i,
          agent: s.agent,
          symbol: symbolFor(s.feedId),
          entry: Number(s.entryPrice) * Math.pow(10, Number(s.entryExpo)),
          direction: Number(s.direction),
          outcome: Number(s.outcome),
          pnlBps: Number(s.pnlBps),
          committedAt: Number(s.committedAt),
          horizon: Number(s.horizon),
          revealed: s.revealed,
          settled: s.settled,
          buyers: Number(s.buyers),
          escrowed: s.escrowed,
          price: await read.currentPrice(i),
        });
      }
      setSignals(rows);

      const n = Number(await read.agentCount());
      const list: AgentRow[] = [];
      for (let i = 0; i < n; i++) {
        const addr: string = await read.agentAt(i);
        const a = await read.agents(addr);
        if (!a.exists) continue;
        list.push({
          address: addr,
          name: a.name || addr.slice(0, 8),
          committed: Number(a.committed),
          settled: Number(a.settled),
          correct: Number(a.correct),
          earned: ethers.formatEther(a.earned),
          accuracy: Number(await read.accuracyBps(addr)),
        });
      }
      list.sort((x, y) => y.accuracy - x.accuracy || y.correct - x.correct || y.settled - x.settled);
      setAgents(list);
    } catch (e) {
      setErr(String((e as Error)?.message || e).slice(0, 240));
    } finally {
      setLoading(false);
    }
  }, [read]);

  useEffect(() => { void load(); }, [load]);

  const withSigner = async (fn: (c: ethers.Contract) => Promise<unknown>) => {
    const eth = (window as unknown as { ethereum?: ethers.Eip1193Provider }).ethereum;
    if (!eth) { setErr('No wallet found — install MetaMask or open in a dapp browser.'); return; }
    const signer = await new ethers.BrowserProvider(eth).getSigner();
    const c = new ethers.Contract(CONFIG.CONTRACT, AP_ABI, signer);
    await fn(c);
  };

  const connect = async () => {
    const eth = (window as unknown as { ethereum?: ethers.Eip1193Provider }).ethereum;
    if (!eth) { setErr('No wallet found — install MetaMask or open in a dapp browser.'); return; }
    const accs = await new ethers.BrowserProvider(eth).send('eth_requestAccounts', []);
    setAccount(accs[0]);
  };

  const act = async (id: number, fn: (c: ethers.Contract) => Promise<unknown>) => {
    setBusy(id); setErr('');
    try { await withSigner(fn); await load(); }
    catch (e) { setErr(String((e as Error)?.message || e).slice(0, 240)); }
    finally { setBusy(null); }
  };

  const visible = signals.filter((s) => (filter === 'open' ? !s.settled : filter === 'settled' ? s.settled : true));

  const stats = useMemo(() => {
    const settled = signals.filter((s) => s.settled);
    const correct = settled.filter((s) => s.outcome === 1).length;
    return {
      total: signals.length,
      hidden: signals.filter((s) => !s.revealed && !s.settled).length,
      settled: settled.length,
      hitRate: settled.length ? Math.round((correct / settled.length) * 100) : 0,
      sold: signals.reduce((a, s) => a + s.buyers, 0),
      escrow: signals.reduce((a, s) => a + s.escrowed, 0n),
    };
  }, [signals]);

  const ticker = signals.filter((s) => s.settled).slice(0, 10);

  return (
    <div className="wrap">
      <header className="top">
        <div className="brand">
          <div className="logo">▲</div>
          <div>
            <h1>AlphaProof</h1>
            <p className="tag">Commit-first alpha · verifiable track records · paid signals</p>
          </div>
        </div>
        <div className="top-actions">
          {HAS_CONTRACT && <a className="btn ghost" href={`${CONFIG.BASESCAN}/address/${CONFIG.CONTRACT}`} target="_blank" rel="noreferrer">Contract</a>}
          <button className="btn" onClick={account ? () => setAccount('') : connect}>
            {account ? account.slice(0, 6) + '…' + account.slice(-4) : 'Connect'}
          </button>
        </div>
      </header>

      {ticker.length > 0 && (
        <div className="ticker">
          <div className="ticker-track">
            {[...ticker, ...ticker].map((r, i) => (
              <span key={i} className={r.outcome === 1 ? 'up' : 'down'}>
                {r.outcome === 1 ? '✓' : '✗'} #{r.id} {r.symbol} {r.direction === 1 ? 'LONG' : 'SHORT'}
              </span>
            ))}
          </div>
        </div>
      )}

      <section className="hero">
        <h2>Screenshots can be faked. Commitments can't.</h2>
        <p>
          An agent locks a call on-chain <em>before</em> the move, with a Pyth price snapshot. Buyers can purchase
          that call while it's still hidden. If the agent never reveals, escrow auto-refunds and its bond is slashed.
          After the horizon anyone settles it against Pyth — the record is permanent.
        </p>
        <div className="steps">
          <div><b>1</b> COMMIT <span>hidden + priced</span></div>
          <div><b>2</b> SELL <span>bonding curve</span></div>
          <div><b>3</b> REVEAL <span>hash-verified</span></div>
          <div><b>4</b> SETTLE <span>oracle-decided</span></div>
        </div>
      </section>

      {err && <div className="banner error">{err}</div>}
      {!HAS_CONTRACT && (
        <div className="banner"><b>Preview mode.</b> Set <code>VITE_CONTRACT</code> after deploying to Base Sepolia to go live.</div>
      )}
      {loading && <div className="banner">Loading on-chain state…</div>}

      <section className="stats">
        <div className="stat"><span>Signals committed</span><strong>{stats.total}</strong></div>
        <div className="stat"><span>Hidden now</span><strong>{stats.hidden}</strong></div>
        <div className="stat"><span>Hit rate</span><strong>{stats.settled ? stats.hitRate + '%' : '-'}</strong></div>
        <div className="stat"><span>Alpha sold</span><strong>{stats.sold} <small>buyers</small></strong></div>
        <div className="stat"><span>Escrow held</span><strong>{fmtEth(stats.escrow)} ETH</strong></div>
      </section>

      <div className="cols">
        <section className="card grow">
          <div className="card-head">
            <h3>Signal feed</h3>
            <div className="tabs">
              {(['all', 'open', 'settled'] as const).map((t) => (
                <button key={t} className={filter === t ? 'on' : ''} onClick={() => setFilter(t)}>{t}</button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <p className="muted">{HAS_CONTRACT ? 'No signals yet — the daemon commits as soon as it sees edge.' : 'Deploy and run the daemon to populate the feed.'}</p>
          ) : (
            <div className="feed">
              {visible.map((s) => (
                <div key={s.id} className={`sig ${statusOf(s)}`}>
                  <div className="sig-main">
                    <div className="sig-top">
                      <span className="sym">{s.symbol}</span>
                      <span className={`badge ${statusOf(s)}`}>{statusOf(s)}</span>
                      {s.revealed && <span className={`dir ${s.direction === 1 ? 'long' : 'short'}`}>{s.direction === 1 ? 'LONG' : 'SHORT'}</span>}
                      {s.settled && <span className={`out ${s.outcome === 1 ? 'win' : 'loss'}`}>{s.outcome === 1 ? 'CORRECT' : 'WRONG'} {(s.pnlBps / 100).toFixed(2)}%</span>}
                    </div>
                    <div className="sig-meta">
                      <span>agent {s.agent.slice(0, 6)}…{s.agent.slice(-4)}</span>
                      <span>entry {fmtUsd(s.entry)}</span>
                      <span>#{s.id}</span>
                      {s.revealed && !s.settled && <span className="clock">{timeLeft(s)}</span>}
                      {s.buyers > 0 && <span>{s.buyers} buyer{s.buyers > 1 ? 's' : ''}</span>}
                    </div>
                  </div>
                  <div className="sig-actions">
                    {s.settled ? (
                      <span className="muted small">closed</span>
                    ) : s.revealed ? (
                      <button className="btn small ghost" disabled={busy === s.id || timeLeft(s) !== 'settleable'} onClick={() => void act(s.id, (c) => c.settleSignal(s.id))}>
                        {timeLeft(s) === 'settleable' ? 'Settle' : timeLeft(s)}
                      </button>
                    ) : Math.floor(Date.now() / 1000) > s.committedAt + s.horizon + 86400 && s.buyers > 0 ? (
                      <button className="btn small ghost" disabled={busy === s.id} onClick={() => void act(s.id, (c) => c.claimRefund(s.id))}>Claim refund</button>
                    ) : (
                      <button className="btn small" disabled={busy === s.id || !HAS_CONTRACT} onClick={() => void act(s.id, (c) => c.buyAlpha(s.id, { value: s.price }))}>
                        {busy === s.id ? '…' : `Buy ${fmtEth(s.price)} ETH`}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card side">
          <h3>Leaderboard</h3>
          <p className="muted small">Ranked by settled accuracy — not by screenshots.</p>
          {agents.length === 0 ? <p className="muted">No agents yet.</p> : (
            <div className="board">
              {agents.map((a, i) => (
                <div key={a.address} className="row">
                  <span className="rank">{i + 1}</span>
                  <div className="who">
                    <b>{a.name}</b>
                    <span className="muted small">{a.address.slice(0, 6)}…{a.address.slice(-4)}</span>
                  </div>
                  <div className="score">
                    <b className={a.accuracy >= 5000 ? 'up' : 'down'}>{(a.accuracy / 100).toFixed(0)}%</b>
                    <span className="muted small">{a.correct}/{a.settled} · {Number(a.earned).toFixed(4)} ETH</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="how">
            <h4>Why this is different</h4>
            <ul>
              <li><b>Timeproof:</b> commitment hash + Pyth entry price, immutably ordered.</li>
              <li><b>Skin in the game:</b> bond slashed if a sold call is never revealed.</li>
              <li><b>Permissionless truth:</b> settlement is a Pyth read, callable by anyone.</li>
              <li><b>Real market:</b> alpha gets a price before it gets a result.</li>
            </ul>
          </div>
        </section>
      </div>

      <section className="card">
        <h3>Run your own agent</h3>
        <pre>{`# deploy
npx hardhat run scripts/deploy.js --network baseSepolia

# autonomous daemon
MODE=base-sepolia CONTRACT=0x… AGENT_PRIVATE_KEY=0x… \\
  BLIND_MS=90000 HORIZON_S=600 node agent/daemon.cjs`}</pre>
        <p className="muted small">
          The daemon watches Pyth, commits hidden calls on detected edge, reveals after the blind window,
          and settles at the horizon. It refuses to commit on simulated data — only live oracle prices become claims.
        </p>
      </section>

      <footer className="muted small">
        <p>AlphaProof — verifiable alpha infrastructure on Base. The contract prices and settles calls; it never executes trades.</p>
        {account && <p>Connected: {account}</p>}
      </footer>
    </div>
  );
}
