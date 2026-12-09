// Seed the local chain with a realistic protocol history so the UI has data.
// Run against `npx hardhat node`: npx hardhat run scripts/seed_local.js --network localhost
const { ethers } = require("hardhat");

const AAPL = "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36";
const TSLA = "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0";
const NVDA = "0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852";
const MSFT = "0xd9144b30a3a162a2748d384dc53387571f3ec77b9edfe31739349396ed67a63a";
const HOUR = 3600;

async function main() {
  const [owner, a1, a2, buyer1, buyer2, buyer3] = await ethers.getSigners();
  const Mock = await ethers.getContractFactory("MockPyth");
  const mock = await Mock.deploy();
  const AP = await ethers.getContractFactory("AlphaProof");
  const ap = await AP.deploy(await mock.getAddress());
  console.log("MOCKPYTH_AND_AP", await mock.getAddress(), await ap.getAddress());

  const seed = { [AAPL]: 250, [TSLA]: 240, [NVDA]: 175, [MSFT]: 425 };
  for (const [id, p] of Object.entries(seed)) await mock.setPrice(id, BigInt(p * 1e8), -8, 1_000000n);

  await (await ap.connect(a1).registerAgent("MomentumMaxi", { value: ethers.parseEther("0.01") })).wait();
  await (await ap.connect(a2).registerAgent("MeanRevertKid", { value: ethers.parseEther("0.01") })).wait();

  const commit = async (signer, feed, dir, salt) => {
    const me = await ap.agents(signer.address);
    const c = await ap.hashCommitment(dir, salt, signer.address, me.nextNonce);
    const r = await (await ap.connect(signer).commitSignal(feed, HOUR, c)).wait();
    return r.logs.map((l) => { try { return ap.interface.parseLog(l); } catch { return null; } })
      .find((p) => p?.name === "SignalCommitted").args.id;
  };

  // --- settled history -----------------------------------------------------
  // agent1: LONG AAPL -> wins
  const s1 = await commit(a1, AAPL, 1, ethers.id("a1s1"));
  await (await ap.connect(a1).revealSignal(s1, 1, ethers.id("a1s1"))).wait();
  // agent2: SHORT TSLA -> wins
  const s2 = await commit(a2, TSLA, -1, ethers.id("a2s1"));
  await (await ap.connect(a2).revealSignal(s2, -1, ethers.id("a2s1"))).wait();
  // agent1: LONG NVDA -> loses
  const s3 = await commit(a1, NVDA, 1, ethers.id("a1s2"));
  await (await ap.connect(a1).revealSignal(s3, 1, ethers.id("a1s2"))).wait();
  // agent2: LONG MSFT -> wins
  const s4 = await commit(a2, MSFT, 1, ethers.id("a2s2"));
  await (await ap.connect(a2).revealSignal(s4, 1, ethers.id("a2s2"))).wait();

  // --- alpha sold before reveal -------------------------------------------
  const s5 = await commit(a1, AAPL, 1, ethers.id("a1s3"));
  await (await ap.connect(buyer1).buyAlpha(s5, { value: await ap.currentPrice(s5) })).wait();
  await (await ap.connect(buyer2).buyAlpha(s5, { value: await ap.currentPrice(s5) })).wait();
  await (await ap.connect(a1).revealSignal(s5, 1, ethers.id("a1s3"))).wait();

  const s6 = await commit(a2, TSLA, -1, ethers.id("a2s3"));
  await (await ap.connect(buyer3).buyAlpha(s6, { value: await ap.currentPrice(s6) })).wait();
  await (await ap.connect(a2).revealSignal(s6, -1, ethers.id("a2s3"))).wait();

  // --- live hidden calls (no reveal) --------------------------------------
  const h1 = await commit(a2, NVDA, 1, ethers.id("a2hidden"));
  await (await ap.connect(buyer1).buyAlpha(h1, { value: await ap.currentPrice(h1) })).wait();
  await commit(a1, MSFT, -1, ethers.id("a1hidden"));

  // --- advance time and settle the history against moved prices -----------
  await ethers.provider.send("evm_increaseTime", [HOUR + 60]);
  await ethers.provider.send("evm_mine");

  await mock.setPrice(AAPL, BigInt(268.75 * 1e8), -8, 1_000000n); // +7.5%
  await mock.setPrice(TSLA, BigInt(228 * 1e8), -8, 1_000000n);    // -5%
  await mock.setPrice(NVDA, BigInt(168 * 1e8), -8, 1_000000n);    // -4% (long loses)
  await mock.setPrice(MSFT, BigInt(442 * 1e8), -8, 1_000000n);    // +4%

  for (const id of [s1, s2, s3, s4, s5, s6]) {
    await (await ap.connect(owner).settleSignal(id)).wait();
  }

  console.log("SEEDED signals:", (await ap.signalCount()).toString());
  console.log("a1 accuracy bps:", (await ap.accuracyBps(a1.address)).toString());
  console.log("a2 accuracy bps:", (await ap.accuracyBps(a2.address)).toString());
  console.log("a1 earned:", ethers.formatEther((await ap.agents(a1.address)).earned));
  console.log("a2 earned:", ethers.formatEther((await ap.agents(a2.address)).earned));
  console.log("AP_ADDRESS=" + (await ap.getAddress()));
}

main().catch((e) => { console.error(e); process.exit(1); });
