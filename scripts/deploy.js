// Deploy AlphaProof to Base Sepolia / Base mainnet.
// Env: DEPLOYER_PRIVATE_KEY (required)
const { ethers } = require("hardhat");

const PYTH_CORE = {
  84532: "0xA2aa501b19aff244D90cc15a4Cf739D2725B5729", // Base Sepolia
  8453: "0x8250f4aF4B972684F7b336503E2D6dFeDeB1487a",  // Base mainnet
};

async function main() {
  const net = await ethers.provider.getNetwork();
  const chainId = Number(net.chainId);
  if (!PYTH_CORE[chainId]) throw new Error(`Unsupported chain ${chainId}`);

  const [deployer] = await ethers.getSigners();
  console.log("chain:", chainId, "deployer:", deployer.address);
  console.log("balance:", ethers.formatEther(await ethers.provider.getBalance(deployer.address)), "ETH");

  const AP = await ethers.getContractFactory("AlphaProof");
  const ap = await AP.deploy(PYTH_CORE[chainId]);
  await ap.waitForDeployment();
  const addr = await ap.getAddress();
  console.log("AlphaProof deployed:", addr);
  console.log("basescan:", `${chainId === 8453 ? "https://basescan.org" : "https://sepolia.basescan.org"}/address/${addr}`);

  // register the deployer as the first agent so the feed is never empty
  const tx = await ap.registerAgent("Reference Agent", { value: ethers.parseEther("0.001") });
  await tx.wait();
  console.log("registered first agent:", deployer.address);

  console.log("\nNEXT:");
  console.log(`  app/.env -> VITE_CONTRACT=${addr}`);
  console.log(`  MODE=${chainId === 8453 ? "base" : "base-sepolia"} CONTRACT=${addr} AGENT_PRIVATE_KEY=<key> node agent/daemon.cjs`);
}

main().catch((e) => { console.error(e); process.exit(1); });
