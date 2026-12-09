const { ethers } = require("hardhat");

const FEEDS = {
  AAPL: "0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36",
  TSLA: "0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0",
  NVDA: "0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852",
  MSFT: "0xd9144b30a3a162a2748d384dc53387571f3ec77b9edfe31739349396ed67a63a",
};
const H5 = 5 * 60;
const H10 = 10 * 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [owner] = await ethers.getSigners();
  console.log("deployer:", owner.address);
  console.log("bal:", ethers.formatEther(await ethers.provider.getBalance(owner.address)));

  // second wallet = buyer (real separate participant)
  const buyer = ethers.Wallet.createRandom().connect(ethers.provider);
  const fundTx = await owner.sendTransaction({ to: buyer.address, value: ethers.parseEther("0.00025") });
  await fundTx.wait();
  console.log("buyer funded:", buyer.address);

  const Mock = await ethers.getContractFactory("MockPyth");
  const mock = await Mock.deploy();
  await mock.waitForDeployment();
  const AP = await ethers.getContractFactory("AlphaProof");
  const ap = await AP.deploy(await mock.getAddress());
  await ap.waitForDeployment();
  console.log("MOCK_PYTH=" + await mock.getAddress());
  console.log("ALPHAPROOF=" + await ap.getAddress());

  const setP = async (sym, p) => (await mock.setPrice(FEEDS[sym], BigInt(Math.round(p * 1e8)), -8, 1_000000n)).wait();
  await setP("AAPL", 250);
  await setP("TSLA", 240);
  await setP("NVDA", 175);
  await setP("MSFT", 425);

  await (await ap.registerAgent("MomentumMaxi", { value: ethers.parseEther("0.0005") })).wait();
  console.log("agent registered");

  const commit = async (sym, dir, salt, horizon) => {
    const me = await ap.agents(owner.address);
    const c = await ap.hashCommitment(dir, salt, owner.address, me.nextNonce);
    const r = await (await ap.commitSignal(FEEDS[sym], horizon, c)).wait();
    const id = r.logs.map((l)=>{try{return ap.interface.parseLog(l);}catch{return null;}}).find((p)=>p?.name==="SignalCommitted").args.id;
    console.log("committed", sym, "id", id.toString());
    return id;
  };

  // 3 short-horizon calls we can settle after waiting
  const s1 = await commit("AAPL", 1, ethers.id("demo-aapl-long"), H5);
  const s2 = await commit("TSLA", -1, ethers.id("demo-tsla-short"), H5);
  const s3 = await commit("NVDA", 1, ethers.id("demo-nvda-long"), H5);
  // 1 longer-horizon hidden call stays live/purchasable
  const s4 = await commit("MSFT", 1, ethers.id("demo-msft-hidden"), H10);

  // buyer purchases s1 and s4 while hidden (real market action)
  const apBuyer = ap.connect(buyer);
  await (await apBuyer.buyAlpha(s1, { value: await ap.currentPrice(s1) })).wait();
  console.log("buyer bought s1");
  await (await apBuyer.buyAlpha(s4, { value: await ap.currentPrice(s4) })).wait();
  console.log("buyer bought s4 (still hidden)");

  // reveal s1-s3 (s4 stays hidden = live market)
  await (await ap.revealSignal(s1, 1, ethers.id("demo-aapl-long"))).wait();
  await (await ap.revealSignal(s2, -1, ethers.id("demo-tsla-short"))).wait();
  await (await ap.revealSignal(s3, 1, ethers.id("demo-nvda-long"))).wait();
  console.log("revealed s1-s3; s4 remains hidden (purchasable)");

  // move prices
  await setP("AAPL", 268.75); // +7.5% long win
  await setP("TSLA", 228.00); // -5% short win
  await setP("NVDA", 168.00); // -4% long loss

  console.log("waiting 5m10s for horizon...");
  await sleep(5 * 60 * 1000 + 15 * 1000);

  for (const id of [s1, s2, s3]) {
    const r = await (await ap.settleSignal(id)).wait();
    console.log("settled", id.toString(), "tx", r.hash);
  }

  const a = await ap.agents(owner.address);
  console.log("DONE");
  console.log("ALPHAPROOF=" + await ap.getAddress());
  console.log("MOCK_PYTH=" + await mock.getAddress());
  console.log("accuracyBps=" + (await ap.accuracyBps(owner.address)).toString());
  console.log("earned=" + ethers.formatEther(a.earned));
  console.log("signalCount=" + (await ap.signalCount()).toString());
}
main().catch((e)=>{console.error(e); process.exit(1);});
