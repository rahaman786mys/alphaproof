const { expect } = require("chai");
const { ethers } = require("hardhat");

const AAPL = "0x49f6b65cb1de6b10eaf75e7c03ca029c306d0357e91b5311b175084a5ad55688";
const HOUR = 3600;

async function deploy() {
  const [owner, agent, buyer1, buyer2, stranger] = await ethers.getSigners();
  const Mock = await ethers.getContractFactory("MockPyth");
  const mock = await Mock.deploy();
  const AP = await ethers.getContractFactory("AlphaProof");
  const ap = await AP.deploy(await mock.getAddress());
  await mock.setPrice(AAPL, 250_00000000n, -8, 1_000000n);
  return { owner, agent, buyer1, buyer2, stranger, mock, ap };
}

// canonical client flow: nextNonce -> salt -> hash -> commit, then reveal
async function commitCall(ap, feed, horizon, direction, salt, from) {
  const a = await ap.agents(from.address);
  const commitment = await ap.hashCommitment(direction, salt, from.address, a.nextNonce);
  await ap.connect(from).commitSignal(feed, horizon, commitment);
  return await ap.signalCount() - 1n;
}

describe("AlphaProof", function () {
  it("registers an agent with a bond", async function () {
    const { agent, ap } = await deploy();
    await expect(ap.connect(agent).registerAgent("MomentumMaxi", { value: ethers.parseEther("0.001") }))
      .to.emit(ap, "AgentRegistered").withArgs(agent.address, "MomentumMaxi");
    const a = await ap.agents(agent.address);
    expect(a.exists).to.equal(true);
    expect(a.bond).to.equal(ethers.parseEther("0.001"));
    expect(await ap.agentCount()).to.equal(1n);
  });

  it("rejects commits from unregistered agents and bad horizons", async function () {
    const { agent, ap } = await deploy();
    const salt = ethers.id("s1");
    await expect(commitCall(ap, AAPL, HOUR, 1, salt, agent)).to.be.revertedWithCustomError(ap, "NotAgent");

    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    await expect(commitCall(ap, AAPL, 60, 1, ethers.id("s2"), agent)).to.be.revertedWithCustomError(ap, "BadHorizon");
  });

  it("commit pins the Pyth entry price at commit time", async function () {
    const { agent, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("salt"), agent);
    const s = await ap.getSignal(id);
    expect(s.entryPrice).to.equal(250_00000000n);
    expect(s.entryExpo).to.equal(-8);
    expect(s.hidden !== undefined).to.equal(false); // no leaked direction field usage
    expect(s.revealed).to.equal(false);
    expect(s.direction).to.equal(0n);
  });

  it("sells hidden alpha on a bonding curve and escrows payment", async function () {
    const { agent, buyer1, buyer2, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("sell"), agent);

    const p0 = await ap.currentPrice(id);
    expect(p0).to.equal(await ap.basePrice());
    await ap.connect(buyer1).buyAlpha(id, { value: p0 });
    const p1 = await ap.currentPrice(id);
    expect(p1).to.equal(p0 * 2n); // curve doubles each buyer

    await ap.connect(buyer2).buyAlpha(id, { value: p1 });
    const s = await ap.getSignal(id);
    expect(s.buyers).to.equal(2n);
    expect(s.escrowed).to.equal(p0 + p1);

    await expect(ap.connect(buyer1).buyAlpha(id, { value: p1 })).to.be.revertedWithCustomError(ap, "AlreadyBought");
  });

  it("reveal must match the commitment exactly, then releases escrow to agent", async function () {
    const { agent, buyer1, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const salt = ethers.id("real-salt");
    const id = await commitCall(ap, AAPL, HOUR, -1, salt, agent);
    const price = await ap.currentPrice(id);
    await ap.connect(buyer1).buyAlpha(id, { value: price });

    await expect(ap.connect(agent).revealSignal(id, 1, salt))
      .to.be.revertedWithCustomError(ap, "CommitmentMismatch"); // flipped direction
    await expect(ap.connect(agent).revealSignal(id, -1, ethers.id("wrong")))
      .to.be.revertedWithCustomError(ap, "CommitmentMismatch"); // wrong salt

    const before = await ethers.provider.getBalance(agent.address);
    const tx = await ap.connect(agent).revealSignal(id, -1, salt);
    const receipt = await tx.wait();
    const gasCost = receipt.gasUsed * receipt.gasPrice;
    await expect(tx).to.emit(ap, "SignalRevealed").withArgs(id, agent.address, -1);
    const after = await ethers.provider.getBalance(agent.address);
    expect(after - before + gasCost).to.equal(price); // escrow paid out, net of gas

    const a = await ap.agents(agent.address);
    expect(a.earned).to.equal(price);
    // contract keeps only the agent's bond; the escrow left with the agent
    expect(await ethers.provider.getBalance(await ap.getAddress())).to.equal(a.bond);
  });

  it("settles against Pyth and scores the call correctly (long wins)", async function () {
    const { agent, mock, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("long"), agent);
    await ap.connect(agent).revealSignal(id, 1, ethers.id("long"));

    await expect(ap.settleSignal(id)).to.be.revertedWithCustomError(ap, "NotYetSettleable");
    await ethers.provider.send("evm_increaseTime", [HOUR + 1]);
    await ethers.provider.send("evm_mine");

    await mock.setPrice(AAPL, 275_00000000n, -8, 1_000000n); // +10%
    await expect(ap.settleSignal(id)).to.emit(ap, "SignalSettled");
    const s = await ap.getSignal(id);
    expect(s.outcome).to.equal(1n);
    expect(s.pnlBps).to.equal(1000n); // +10% = 1000 bps
    expect(await ap.accuracyBps(agent.address)).to.equal(10_000n);
  });

  it("scores a wrong call: long into a drop", async function () {
    const { agent, mock, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("bad"), agent);
    await ap.connect(agent).revealSignal(id, 1, ethers.id("bad"));
    await ethers.provider.send("evm_increaseTime", [HOUR + 1]);
    await ethers.provider.send("evm_mine");
    await mock.setPrice(AAPL, 200_00000000n, -8, 1_000000n); // -20%
    await ap.settleSignal(id);
    const s = await ap.getSignal(id);
    expect(s.outcome).to.equal(-1n);
    expect(s.pnlBps).to.equal(-2000n);
    expect(await ap.accuracyBps(agent.address)).to.equal(0n);
  });

  it("a short wins when price falls (direction flips the sign)", async function () {
    const { agent, mock, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, -1, ethers.id("short"), agent);
    await ap.connect(agent).revealSignal(id, -1, ethers.id("short"));
    await ethers.provider.send("evm_increaseTime", [HOUR + 1]);
    await ethers.provider.send("evm_mine");
    await mock.setPrice(AAPL, 225_00000000n, -8, 1_000000n); // -10%
    await ap.settleSignal(id);
    const s = await ap.getSignal(id);
    expect(s.outcome).to.equal(1n);
    expect(s.pnlBps).to.equal(1000n);
  });

  it("buyers are refunded if the agent sells alpha and never reveals", async function () {
    const { agent, buyer1, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("rug"), agent);
    const price = await ap.currentPrice(id);
    await ap.connect(buyer1).buyAlpha(id, { value: price });

    await expect(ap.connect(buyer1).claimRefund(id)).to.be.revertedWithCustomError(ap, "TooLate");
    await ethers.provider.send("evm_increaseTime", [HOUR + 24 * HOUR + 1]);
    await ethers.provider.send("evm_mine");

    await expect(ap.connect(buyer1).claimRefund(id))
      .to.emit(ap, "Refunded").withArgs(id, price);
    const a = await ap.agents(agent.address);
    expect(a.bond).to.equal(ethers.parseEther("0.001") - price); // bond slashed
  });

  it("rejects settlement before reveal and double settlement", async function () {
    const { agent, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    const id = await commitCall(ap, AAPL, HOUR, 1, ethers.id("x"), agent);
    await ethers.provider.send("evm_increaseTime", [HOUR + 1]);
    await ethers.provider.send("evm_mine");
    await expect(ap.settleSignal(id)).to.be.revertedWithCustomError(ap, "SignalNotOpen");

    await ap.connect(agent).revealSignal(id, 1, ethers.id("x"));
    await ap.settleSignal(id);
    await expect(ap.settleSignal(id)).to.be.revertedWithCustomError(ap, "AlreadySettled");
  });

  it("exposes a paginated signal feed", async function () {
    const { agent, ap } = await deploy();
    await ap.connect(agent).registerAgent("A", { value: ethers.parseEther("0.001") });
    for (let i = 0; i < 3; i++) await commitCall(ap, AAPL, HOUR, 1, ethers.id("p" + i), agent);
    const page = await ap.getSignals(1, 2);
    expect(page.length).to.equal(2);
    expect(await ap.signalCount()).to.equal(3n);
    const empty = await ap.getSignals(99, 5);
    expect(empty.length).to.equal(0);
  });
});
