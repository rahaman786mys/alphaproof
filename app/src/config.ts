// AlphaProof dashboard config.
// Env (Vite): VITE_CONTRACT, VITE_RPC_URL, VITE_BASESCAN
//
// Default points at the live seeded Base Sepolia demo contract so the hosted
// build works out of the box. Override via env for your own deployment.
const DEFAULT_CONTRACT = '0x893499bb207abBc034C147141031059999101f0b';

const CONTRACT = (import.meta.env.VITE_CONTRACT || DEFAULT_CONTRACT).trim();
const RPC = (import.meta.env.VITE_RPC_URL || 'https://sepolia.base.org').trim();
const BASESCAN = (import.meta.env.VITE_BASESCAN || 'https://sepolia.basescan.org').replace(/\/$/, '');

export const CONFIG = { CONTRACT, RPC, BASESCAN };
export const HAS_CONTRACT = CONTRACT.length === 42;

export const FEEDS = [
  { symbol: 'AAPL', name: 'Apple', id: '0xaaba35e6f33fb973bb2201d48a79ae24795affa6ba8bd50a93dcaf7da0030f36' },
  { symbol: 'TSLA', name: 'Tesla', id: '0xe6da44bff5b8b06897a3739dd331b440d6662595bb862e37046892c568ae3fc0' },
  { symbol: 'NVDA', name: 'Nvidia', id: '0xa470c4ac46f44b547b2cba52338f311fb642b79375ce5f0cfd5cb5b99227b852' },
  { symbol: 'MSFT', name: 'Microsoft', id: '0xd9144b30a3a162a2748d384dc53387571f3ec77b9edfe31739349396ed67a63a' },
  { symbol: 'AMZN', name: 'Amazon', id: '0x329635cf9e705e01ed2d842fafbb6c426d7e5630e75847740d89957222fd68b8' },
  { symbol: 'COIN', name: 'Coinbase', id: '0x49387483ff50427bf0ff5928082b0cf16331421067c59f4c582a07aa117db1ac' },
  { symbol: 'META', name: 'Meta', id: '0x2cc0c022f7f37920485a5947f3cea8633783b6cb7fff6d94ee52f48687b7783d' },
  { symbol: 'GOOGL', name: 'Alphabet', id: '0xad519718d387de4f0d7d29ea16a3730ce42e49c59fef6fba6fc9bac477645f6f' },
];

export function symbolFor(feedId: string): string {
  const f = FEEDS.find((x) => x.id.toLowerCase() === feedId.toLowerCase());
  return f ? f.symbol : feedId.slice(0, 10) + '...';
}

export const AP_ABI = [
  'function signalCount() view returns (uint256)',
  'function agents(address) view returns (string name,uint256 committed,uint256 revealed,uint256 settled,uint256 correct,uint256 earned,uint256 bond,uint256 nextNonce,bool exists)',
  'function accuracyBps(address) view returns (uint256)',
  'function currentPrice(uint256) view returns (uint256)',
  'function basePrice() view returns (uint256)',
  'function getSignal(uint256) view returns (tuple(address agent,bytes32 feedId,bytes32 commitment,uint64 nonce,int64 entryPrice,int32 entryExpo,uint64 committedAt,uint32 horizon,bool revealed,bool settled,int8 direction,int64 exitPrice,int32 exitExpo,int8 outcome,int32 pnlBps,uint256 escrowed,uint8 buyers,bool refunded))',
  'function agentCount() view returns (uint256)',
  'function agentAt(uint256) view returns (address)',
  'function buyAlpha(uint256 id) payable',
  'function claimRefund(uint256 id)',
  'function settleSignal(uint256 id) returns (int8)',
  'function hasBought(uint256,address) view returns (bool)',
];
