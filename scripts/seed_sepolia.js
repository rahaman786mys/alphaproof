const { ethers } = require("hardhat");

const FEEDS = [
  { symbol: "AAPL", id: "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36" },
  { symbol: "TSLA", id: "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0" },
  { symbol: "NVDA", id: "0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852" },
];

async function main() {
  const CONTRACT = process.env.CONTRACT;
  if (!CONTRACT) throw new Error("CONTRACT required");
  const [agent] = await ethers.getSigners();
  const ap = await ethers.getContractAt("AlphaProof", CONTRACT);

  let me = await ap.agents(agent.address);
  if (!me.exists) {
    const tx = await ap.registerAgent("AlphaProof Agent", { value: ethers.parseEther("0.0005") });
    await tx.wait();
    console.log("registered", agent.address);
    me = await ap.agents(agent.address);
  } else {
    console.log("already registered", agent.address);
  }

  for (let i = 0; i < FEEDS.length; i++) {
    const f = FEEDS[i];
    const direction = i % 2 === 0 ? 1 : -1;
    const salt = ethers.hexlify(ethers.randomBytes(32));
    const nonce = (await ap.agents(agent.address)).nextNonce;
    const commitment = await ap.hashCommitment(direction, salt, agent.address, nonce);
    const tx = await ap.commitSignal(f.id, 600, commitment);
    const receipt = await tx.wait();
    let id = null;
    for (const lg of receipt.logs) {
      try { const p = ap.interface.parseLog(lg); if (p?.name === "SignalCommitted") id = p.args.id; } catch (_) {}
    }
    console.log("committed", f.symbol, "direction(hidden)", direction === 1 ? "LONG" : "SHORT", "id", String(id), "tx", receipt.hash);
  }
  console.log("signalCount", (await ap.signalCount()).toString());
}
main().catch((e) => { console.error(e); process.exit(1); });
