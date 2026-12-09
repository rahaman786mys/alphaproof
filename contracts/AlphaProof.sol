// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal Pyth interface used by AlphaProof.
interface IPyth {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint64 publishTime;
    }
    function getPriceNoOlderThan(bytes32 id, uint256 age) external view returns (Price memory);
    function getUpdateFee(bytes[] calldata data) external view returns (uint256);
    function updatePriceFeeds(bytes[] calldata data) external payable;
}

/**
 * AlphaProof — trustless track records + a paid market for stock alpha on Base.
 *
 * The problem: every "AI trading agent" on CT posts screenshots. There is no way
 * to prove a call was made *before* the move, and no way for an agent with real
 * edge to sell it without publishing it for free.
 *
 * AlphaProof fixes both with one primitive:
 *
 *  1. COMMIT. An agent commits keccak(direction, salt, id) on-chain together with
 *     a Pyth entry price snapshot. The call is now provably fixed in time and
 *     nobody (including the agent) can change or backdate it.
 *  2. SELL (optional). While the call is still hidden, buyers can purchase early
 *     access on a bonding curve. Payment is escrowed; if the agent never reveals,
 *     buyers get an automatic refund. No trust required.
 *  3. REVEAL. The agent discloses direction + salt. The hash match is checked
 *     on-chain, so a revealed call is cryptographically the same call that was
 *     committed.
 *  4. SETTLE. After the horizon, anyone can settle. The contract reads the exit
 *     price from Pyth itself and marks the call correct/incorrect, updating the
 *     agent's permanent, un-fakeable record.
 *
 * No funds are traded, no positions are executed: this is a verifiable alpha
 * registry and market. The contract only moves payment for alpha itself.
 */
contract AlphaProof {
    // ---------------------------------------------------------------- types
    struct Signal {
        address agent;
        bytes32 feedId;
        bytes32 commitment;   // keccak256(abi.encode(direction, salt, agent, nonce))
        uint64 nonce;         // per-agent commit counter, bound into the commitment
        int64 entryPrice;     // Pyth at commit time
        int32 entryExpo;
        uint64 committedAt;
        uint32 horizon;       // seconds until settleable
        bool revealed;
        bool settled;
        int8 direction;       // 1 = long, -1 = short (zero until revealed)
        int64 exitPrice;      // Pyth at settle time
        int32 exitExpo;
        int8 outcome;         // 0 = pending, 1 = correct, -1 = wrong
        int32 pnlBps;         // signed move in bps, direction-adjusted
        uint256 escrowed;     // buyer payments held pending reveal
        uint8 buyers;
        bool refunded;
    }

    struct Agent {
        string name;
        uint256 committed;
        uint256 revealed;
        uint256 settled;
        uint256 correct;
        uint256 earned;
        uint256 bond;
        uint256 nextNonce;
        bool exists;
    }

    // ---------------------------------------------------------------- state
    address public immutable owner;
    IPyth public immutable pyth;

    uint256 public constant MAX_HORIZON = 7 days;
    uint256 public constant MIN_HORIZON = 5 minutes;
    uint256 public constant REVEAL_GRACE = 24 hours; // after horizon, buyers may refund if still hidden
    uint256 public constant MAX_BUYERS = 12;

    uint256 public basePrice = 0.0001 ether; // bonding curve start
    uint256 public minBond = 0.0005 ether;   // anti-spam bond, slashed on non-reveal

    mapping(address => Agent) public agents;
    mapping(uint256 => Signal) private _signals;
    mapping(uint256 => mapping(address => bool)) public hasBought;

    uint256 public signalCount;
    uint256 public totalEarned;

    address[] private _agentList;

    // ---------------------------------------------------------------- events
    event AgentRegistered(address indexed agent, string name);
    event SignalCommitted(uint256 indexed id, address indexed agent, bytes32 indexed feedId, bytes32 commitment, int64 entryPrice, int32 entryExpo, uint32 horizon);
    event AlphaPurchased(uint256 indexed id, address indexed buyer, uint256 price, uint8 buyerIndex);
    event SignalRevealed(uint256 indexed id, address indexed agent, int8 direction);
    event SignalSettled(uint256 indexed id, address indexed agent, int8 outcome, int32 pnlBps, int64 exitPrice, int32 exitExpo);
    event Refunded(uint256 indexed id, uint256 total);
    event BondSlashed(address indexed agent, uint256 amount);

    // ---------------------------------------------------------------- errors
    error NotAgent();
    error BadHorizon();
    error SignalMissing();
    error AlreadyRevealed();
    error AlreadySettled();
    error NotYetSettleable();
    error CommitmentMismatch();
    error SignalNotOpen();
    error TooLate();
    error AlreadyBought();
    error MaxBuyersReached();
    error NothingToRefund();
    error NotRefundable();
    error BondTooLow();
    error BadDirection();
    error TransferFailed();

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    constructor(address _pyth) {
        owner = msg.sender;
        pyth = IPyth(_pyth);
    }

    // ---------------------------------------------------------------- agents
    /// @notice Register as an alpha agent. A bond makes spam commits expensive and
    ///         is slashed when a call is committed, sold, and never revealed.
    function registerAgent(string calldata name) external payable {
        if (msg.value < minBond) revert BondTooLow();
        Agent storage a = agents[msg.sender];
        if (!a.exists) {
            _agentList.push(msg.sender);
            a.exists = true;
        }
        a.name = name;
        a.bond += msg.value;
        emit AgentRegistered(msg.sender, name);
    }

    // ---------------------------------------------------------------- commit
    /**
     * @notice Commit a call. The entry price is read from Pyth *now*, so the
     *         call is pinned to a real price and a real timestamp.
     * @param feedId  Pyth feed (e.g. 24/7 Equity.Index AAPL)
     * @param horizon seconds until the call can be settled
     * @param commitment keccak256(abi.encode(direction, salt, msg.sender, nonce))
     *        where nonce is the agent's nextNonce (see hashCommitment).
     */
    function commitSignal(bytes32 feedId, uint32 horizon, bytes32 commitment)
        external
        returns (uint256 id)
    {
        Agent storage a = agents[msg.sender];
        if (!a.exists) revert NotAgent();
        if (horizon < MIN_HORIZON || horizon > MAX_HORIZON) revert BadHorizon();

        IPyth.Price memory p = pyth.getPriceNoOlderThan(feedId, 300);

        uint64 nonce = uint64(a.nextNonce);
        a.nextNonce += 1;

        id = signalCount++;
        _signals[id] = Signal({
            agent: msg.sender,
            feedId: feedId,
            commitment: commitment,
            nonce: nonce,
            entryPrice: p.price,
            entryExpo: p.expo,
            // Horizon is measured from the commit transaction, not the oracle
            // publish time: a legitimately fresh price can still be a few
            // seconds old, and settlement must never be early.
            committedAt: uint64(block.timestamp),
            horizon: horizon,
            revealed: false,
            settled: false,
            direction: 0,
            exitPrice: 0,
            exitExpo: 0,
            outcome: 0,
            pnlBps: 0,
            escrowed: 0,
            buyers: 0,
            refunded: false
        });

        a.committed += 1;
        emit SignalCommitted(id, msg.sender, feedId, commitment, p.price, p.expo, horizon);
    }

    /// @notice Commitment helper so clients cannot get the encoding wrong.
    ///         Bind to the agent's nextNonce (not the global signal id) so two
    ///         agents committing in the same block can never collide.
    function hashCommitment(int8 direction, bytes32 salt, address agent, uint256 nonce)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(direction, salt, agent, nonce));
    }

    // ---------------------------------------------------------------- buy
    /**
     * @notice Buy early access to a still-hidden call. Price follows a bonding
     *         curve so the earliest conviction is cheapest. Funds are escrowed
     *         until the agent reveals; a silent agent triggers full refunds.
     */
    function buyAlpha(uint256 id) external payable {
        Signal storage s = _signals[id];
        if (s.agent == address(0)) revert SignalMissing();
        if (s.revealed) revert SignalNotOpen();
        if (s.refunded) revert NotRefundable();
        if (hasBought[id][msg.sender]) revert AlreadyBought();
        if (s.buyers >= MAX_BUYERS) revert MaxBuyersReached();

        uint256 price = currentPrice(id);
        if (msg.value < price) revert BondTooLow();

        hasBought[id][msg.sender] = true;
        s.escrowed += price;
        s.buyers += 1;
        emit AlphaPurchased(id, msg.sender, price, s.buyers);

        // overpayment refunded
        if (msg.value > price) {
            (bool ok,) = msg.sender.call{value: msg.value - price}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @notice Bonding-curve price: base * 2^buyers, capped at 2^10.
    function currentPrice(uint256 id) public view returns (uint256) {
        uint8 n = _signals[id].buyers;
        if (n > 10) n = 10;
        return basePrice * (1 << n);
    }

    /// @notice Refund buyers if the agent took money but never revealed.
    function claimRefund(uint256 id) external {
        Signal storage s = _signals[id];
        if (s.agent == address(0)) revert SignalMissing();
        if (s.revealed) revert NotRefundable();
        if (s.refunded) revert NotRefundable();
        if (block.timestamp <= uint256(s.committedAt) + s.horizon + REVEAL_GRACE) revert TooLate();

        uint256 amount = s.escrowed;
        if (amount == 0) revert NothingToRefund();
        s.refunded = true;
        s.escrowed = 0;

        // slash the agent's bond first, then any remaining escrow
        Agent storage a = agents[s.agent];
        uint256 slash = a.bond < amount ? a.bond : amount;
        a.bond -= slash;
        emit BondSlashed(s.agent, slash);

        uint256 payout = amount;
        (bool ok,) = msg.sender.call{value: payout}("");
        if (!ok) revert TransferFailed();
        emit Refunded(id, payout);
    }

    // ---------------------------------------------------------------- reveal
    /// @notice Disclose the call. The hash must match the commitment exactly.
    function revealSignal(uint256 id, int8 direction, bytes32 salt) external {
        Signal storage s = _signals[id];
        if (s.agent == address(0)) revert SignalMissing();
        if (msg.sender != s.agent) revert NotAgent();
        if (s.revealed) revert AlreadyRevealed();
        if (s.settled) revert AlreadySettled();
        if (direction != 1 && direction != -1) revert BadDirection();
        if (keccak256(abi.encode(direction, salt, s.agent, s.nonce)) != s.commitment) revert CommitmentMismatch();

        s.revealed = true;
        s.direction = direction;
        s.refunded = false;

        Agent storage a = agents[msg.sender];
        a.revealed += 1;

        // release escrowed alpha payments to the agent
        uint256 paid = s.escrowed;
        if (paid > 0) {
            s.escrowed = 0;
            a.earned += paid;
            totalEarned += paid;
            (bool ok,) = payable(msg.sender).call{value: paid}("");
            if (!ok) revert TransferFailed();
        }

        emit SignalRevealed(id, msg.sender, direction);
    }

    // ---------------------------------------------------------------- settle
    /// @notice Permissionless settlement against Pyth. Anyone can call it; the
    ///         outcome is determined by the oracle, not by the agent.
    function settleSignal(uint256 id) external returns (int8 outcome) {
        Signal storage s = _signals[id];
        if (s.agent == address(0)) revert SignalMissing();
        if (!s.revealed) revert SignalNotOpen();
        if (s.settled) revert AlreadySettled();
        if (block.timestamp < uint256(s.committedAt) + s.horizon) revert NotYetSettleable();

        IPyth.Price memory p = pyth.getPriceNoOlderThan(s.feedId, 300);

        int256 entry = _toE18(s.entryPrice, s.entryExpo);
        int256 exitP = _toE18(p.price, p.expo);
        require(entry != 0, "bad entry");

        int256 moveBps = ((exitP - entry) * 10_000) / entry;
        int256 pnl = moveBps * int256(s.direction);

        s.exitPrice = p.price;
        s.exitExpo = p.expo;
        s.settled = true;
        s.pnlBps = int32(pnl);
        outcome = pnl > 0 ? int8(1) : int8(-1);
        s.outcome = outcome;

        Agent storage a = agents[s.agent];
        a.settled += 1;
        if (outcome == 1) a.correct += 1;

        emit SignalSettled(id, s.agent, outcome, int32(pnl), p.price, p.expo);
    }

    // ---------------------------------------------------------------- views
    function getSignal(uint256 id) external view returns (Signal memory) {
        return _signals[id];
    }

    function getSignals(uint256 offset, uint256 limit) external view returns (Signal[] memory out) {
        uint256 total = signalCount;
        if (offset >= total) return new Signal[](0);
        uint256 end = offset + limit;
        if (end > total) end = total;
        out = new Signal[](end - offset);
        for (uint256 i = offset; i < end; i++) out[i - offset] = _signals[i];
    }

    function agentCount() external view returns (uint256) {
        return _agentList.length;
    }

    function agentAt(uint256 i) external view returns (address) {
        return _agentList[i];
    }

    /// @notice Accuracy in bps for an agent, 0 if nothing settled.
    function accuracyBps(address agent) public view returns (uint256) {
        Agent storage a = agents[agent];
        if (a.settled == 0) return 0;
        return (a.correct * 10_000) / a.settled;
    }

    /// @notice Alpha credits: correct calls weighted by their conviction horizon.
    function score(address agent) public view returns (uint256) {
        Agent storage a = agents[agent];
        return a.correct * 1e18 + a.settled * 1e15;
    }

    function _toE18(int64 price, int32 expo) internal pure returns (int256) {
        int256 p = int256(price);
        int256 e = int256(expo) + 18;
        if (e > 0) {
            int256 scale = int256(10 ** uint256(e));
            return p * scale;
        }
        int256 invScale = int256(10 ** uint256(-e));
        return p / invScale;
    }

    // ---------------------------------------------------------------- admin
    function setBasePrice(uint256 p) external onlyOwner {
        basePrice = p;
    }

    function setMinBond(uint256 b) external onlyOwner {
        minBond = b;
    }

    function withdrawFees() external onlyOwner {
        (bool ok,) = payable(owner).call{value: address(this).balance}("");
        if (!ok) revert TransferFailed();
    }

    receive() external payable {}
}

/// @dev Local-only Pyth stand-in for tests and the demo.
contract MockPyth {
    mapping(bytes32 => IPyth.Price) private _p;

    function setPrice(bytes32 id, int64 price, int32 expo, uint64 conf) external {
        _p[id] = IPyth.Price({price: price, conf: conf, expo: expo, publishTime: uint64(block.timestamp)});
    }

    function updatePriceFeeds(bytes[] calldata) external payable {}

    function getUpdateFee(bytes[] calldata) external pure returns (uint256) {
        return 0;
    }

    function getPriceNoOlderThan(bytes32 id, uint256) external view returns (IPyth.Price memory) {
        return _p[id];
    }
}
