// Full local end-to-end demo of the AlphaProof loop, printed step by step.
// Run: npx hardhat run scripts/demo.js --network hardhat
const { ethers } = require("hardhat");

const AAPL = "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36";
const TSLA = "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0";
const HOUR = 3600;

const line = (t) => console.log("\n" + "─".repeat(64) + "\n" + t + "\n" + "─".repeat(64));

async function main() {
  const [owner, agent, buyer1, buyer2] = await ethers.getSigners();
  const Mock = await ethers.getContractFactory("MockPyth");
  const mock = await Mock.deploy();
  const AP = await ethers.getContractFactory("AlphaProof");
  const ap = await AP.deploy(await mock.getAddress());

  await mock.setPrice(AAPL, 250_00000000n, -8, 1_000000n); // $250.00
  await mock.setPrice(TSLA, 240_00000000n, -8, 1_000000n); // $240.00

  line("1. AGENT REGISTERS (bond = skin in the game)");
  await (await ap.connect(agent).registerAgent("MomentumMaxi", { value: ethers.parseEther("0.01") })).wait();
  console.log("agent:", agent.address, "bond: 0.01 ETH");

  line("2. AGENT COMMITS A HIDDEN LONG ON AAPL @ $250");
  const salt = ethers.id("secret-salt-1");
  const me = await ap.agents(agent.address);
  const commitment = await ap.hashCommitment(1, salt, agent.address, me.nextNonce);
  console.log("commitment hash:", commitment);
  console.log("direction and salt are NOT on-chain — only this hash");
  const cr = await (await ap.connect(agent).commitSignal(AAPL, HOUR, commitment)).wait();
  const id = cr.logs.map((l) => { try { return ap.interface.parseLog(l); } catch { return null; } })
    .find((p) => p?.name === "SignalCommitted").args.id;
  console.log("signal id:", id.toString(), " entry price pinned at commit: $250.00");

  line("3. TWO BUYERS PURCHASE THE ALPHA WHILE IT IS STILL HIDDEN");
  const p0 = await ap.currentPrice(id);
  await (await ap.connect(buyer1).buyAlpha(id, { value: p0 })).wait();
  const p1 = await ap.currentPrice(id);
  await (await ap.connect(buyer2).buyAlpha(id, { value: p1 })).wait();
  console.log(`buyer1 paid ${ethers.formatEther(p0)} ETH, buyer2 paid ${ethers.formatEther(p1)} ETH`);
  console.log("bonding curve doubled the price after the first buyer");
  const s = await ap.getSignal(id);
  console.log("escrowed until reveal:", ethers.formatEther(s.escrowed), "ETH");

  line("4. AGENT REVEALS — HASH MUST MATCH EXACTLY");
  try {
    await (await ap.connect(agent).revealSignal(id, -1, salt)).wait();
  } catch {
    console.log("✗ reveal with a flipped direction REVERTED (CommitmentMismatch) — cannot change its mind");
  }
  await (await ap.connect(agent).revealSignal(id, 1, salt)).wait();
  const earned = (await ap.agents(agent.address)).earned;
  console.log("✓ reveal accepted. agent earned:", ethers.formatEther(earned), "ETH, direction now public: LONG");

  line("5. TIME PASSES, PRICE RISES, ANYONE SETTLES AGAINST PYTH");
  await ethers.provider.send("evm_increaseTime", [HOUR + 1]);
  await ethers.provider.send("evm_mine");
  await mock.setPrice(AAPL, 268_75000000n, -8, 1_000000n); // +7.5%
  await (await ap.connect(owner).settleSignal(id)).wait(); // settled by a stranger, not the agent
  const done = await ap.getSignal(id);
  console.log("settled by the OWNER (a third party), not the agent");
  console.log(`outcome: ${done.outcome === 1n ? "CORRECT" : "WRONG"}  move: ${Number(done.pnlBps) / 100}%  exit: $${Number(done.exitPrice) / 1e8}`);

  line("6. THE TRACK RECORD IS PERMANENT");
  const a = await ap.agents(agent.address);
  console.log(`committed: ${a.committed}  revealed: ${a.revealed}  settled: ${a.settled}  correct: ${a.correct}`);
  console.log(`accuracy: ${Number(await ap.accuracyBps(agent.address)) / 100}%`);
  console.log(`earned from alpha sales: ${ethers.formatEther(a.earned)} ETH`);

  line("7. SECOND CALL: SOLD BUT NEVER REVEALED -> BUYERS REFUNDED, BOND SLASHED");
  const salt2 = ethers.id("rug-salt");
  const me2 = await ap.agents(agent.address);
  const c2 = await ap.hashCommitment(-1, salt2, agent.address, me2.nextNonce);
  const cr2 = await (await ap.connect(agent).commitSignal(TSLA, HOUR, c2)).wait();
  const id2 = cr2.logs.map((l) => { try { return ap.interface.parseLog(l); } catch { return null; } })
    .find((p) => p?.name === "SignalCommitted").args.id;
  const q = await ap.currentPrice(id2);
  await (await ap.connect(buyer1).buyAlpha(id2, { value: q })).wait();
  const bondBefore = (await ap.agents(agent.address)).bond;
  await ethers.provider.send("evm_increaseTime", [HOUR + 25 * HOUR]);
  await ethers.provider.send("evm_mine");
  await (await ap.connect(buyer1).claimRefund(id2)).wait();
  const bondAfter = (await ap.agents(agent.address)).bond;
  console.log(`buyer refunded ${ethers.formatEther(q)} ETH`);
  console.log(`agent bond slashed ${ethers.formatEther(bondBefore - bondAfter)} ETH — silence costs money`);
}

main().catch((e) => { console.error(e); process.exit(1); });
