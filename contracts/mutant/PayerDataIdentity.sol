// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

// DO NOT DEPLOY. DELIBERATELY FLAWED, an example for docs/IDENTITY.md. This is QuotaSponsor.sol
// with one thing changed: the account whose quota is spent is read from payerData, which the sender
// of a request writes as they like. The caller check is still there, and a request without
// payerData behaves exactly as with the reference policy.

struct Call {
    address to;
    uint256 value;
    bytes data;
}

struct PaymentContext {
    uint256 chainId;
    address sender;
    uint64 nonce;
    uint64 gasLimit;
    uint256 maxFeePerGas;
    uint256 maxPriorityFeePerGas;
    Call[] calls;
    bytes payerData;
}

interface ISponsorRegistry {
    function lock() external payable;
    function setMaxGasPrice(uint256 maxGasPrice) external;
    function withdraw(uint256 amount) external;
    function claim() external;
}

/// Sponsors one call at a time, to an allowed target and function, from a sender with a quota that
/// renews every period. The quota is reserved at gas limit x maxFeePerGas and never refunded.
contract PayerDataIdentity {
    enum Reason {
        OK,
        WRONG_CHAIN,
        CALL_COUNT,
        NO_QUOTA,
        TARGET,
        SELECTOR,
        VALUE,
        GAS_CAP,
        QUOTA_EXCEEDED
    }

    struct Account {
        uint128 limit;
        uint128 used;
        uint64 period;
    }

    struct Rule {
        address target;
        bytes4 selector;
    }

    /// The registry on Atlantic. The specification does not fix its address.
    ISponsorRegistry public constant REGISTRY = ISponsorRegistry(0x6971878D08a820dCd2ac83a879752788aDE4F6C5);

    address public immutable owner;
    uint64 public immutable periodSeconds;

    uint64 public gasCap;
    mapping(address => Account) public accounts;
    mapping(address => mapping(bytes4 => bool)) public allowed;
    /// How many functions of a target are allowed, so that removing one keeps the others.
    mapping(address => uint256) public allowedCount;

    event Sponsored(address indexed sender, uint64 indexed period, uint256 reserved, uint256 remaining);
    event GasCapSet(uint64 gasCap);
    event LimitSet(address indexed account, uint128 limit);
    event AllowedSet(address indexed target, bytes4 indexed selector, bool allowed);

    error NotOwner();
    error ZeroPeriod();
    error PayoutFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(uint64 periodSeconds_, uint64 gasCap_) {
        if (periodSeconds_ == 0) revert ZeroPeriod();
        owner = msg.sender;
        periodSeconds = periodSeconds_;
        gasCap = gasCap_;
        emit GasCapSet(gasCap_);
    }

    // ---------- authorization ----------

    /// THE FLAW: whoever sends the request chooses whose quota pays for it.
    function identity(PaymentContext calldata ctx) internal pure returns (address) {
        return ctx.payerData.length == 32 ? abi.decode(ctx.payerData, (address)) : ctx.sender;
    }

    function willPay(PaymentContext calldata ctx) external returns (bool) {
        // The node calls this with the sender as caller. Nobody else may spend a sender's quota.
        if (msg.sender != ctx.sender) return false;
        (Reason reason, uint256 left) = preview(ctx);
        if (reason != Reason.OK) return false;

        uint256 cost = uint256(ctx.gasLimit) * ctx.maxFeePerGas;
        Account storage account = accounts[identity(ctx)];
        uint64 period = currentPeriod();
        uint256 used = account.period == period ? account.used : 0;
        // cost <= left <= limit, so the sum fits.
        account.used = uint128(used + cost);
        account.period = period;
        emit Sponsored(identity(ctx), period, cost, left - cost);
        return true;
    }

    /// Why a request would be refused, and the sender's remaining quota. It does not look at who is
    /// asking; `willPay` also requires the caller to be the sender.
    function preview(PaymentContext calldata ctx) public view returns (Reason reason, uint256 left) {
        left = remaining(identity(ctx));
        if (ctx.chainId != block.chainid) return (Reason.WRONG_CHAIN, left);
        if (ctx.calls.length != 1) return (Reason.CALL_COUNT, left);
        if (accounts[identity(ctx)].limit == 0) return (Reason.NO_QUOTA, left);
        Call calldata call_ = ctx.calls[0];
        if (allowedCount[call_.to] == 0) return (Reason.TARGET, left);
        if (call_.data.length < 4 || !allowed[call_.to][bytes4(call_.data[:4])]) return (Reason.SELECTOR, left);
        if (call_.value != 0) return (Reason.VALUE, left);
        if (ctx.gasLimit > gasCap) return (Reason.GAS_CAP, left);
        if (uint256(ctx.gasLimit) * ctx.maxFeePerGas > left) return (Reason.QUOTA_EXCEEDED, left);
        return (Reason.OK, left);
    }

    function currentPeriod() public view returns (uint64) {
        return uint64(block.timestamp / periodSeconds);
    }

    function remaining(address who) public view returns (uint256) {
        Account storage account = accounts[who];
        uint256 used = account.period == currentPeriod() ? account.used : 0;
        return account.limit > used ? account.limit - used : 0;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == this.willPay.selector;
    }

    // ---------- configuration ----------

    function setGasCap(uint64 cap) external onlyOwner {
        gasCap = cap;
        emit GasCapSet(cap);
    }

    function setLimit(address[] calldata who, uint128 limit) external onlyOwner {
        for (uint256 i; i < who.length; ++i) {
            accounts[who[i]].limit = limit;
            emit LimitSet(who[i], limit);
        }
    }

    function setAllowed(Rule[] calldata rules, bool on) external onlyOwner {
        for (uint256 i; i < rules.length; ++i) {
            Rule calldata rule = rules[i];
            if (allowed[rule.target][rule.selector] == on) continue;
            allowed[rule.target][rule.selector] = on;
            if (on) ++allowedCount[rule.target];
            else --allowedCount[rule.target];
            emit AllowedSet(rule.target, rule.selector, on);
        }
    }

    // ---------- funds, held by the registry ----------

    function lock() external payable onlyOwner {
        REGISTRY.lock{value: msg.value}();
    }

    function setMaxGasPrice(uint256 maxGasPrice) external onlyOwner {
        REGISTRY.setMaxGasPrice(maxGasPrice);
    }

    /// Starts a withdrawal. While one is pending the vault sponsors nothing. The registry on
    /// Atlantic accepts only the full locked balance and reverts on a partial amount.
    function requestWithdraw(uint256 amount) external onlyOwner {
        REGISTRY.withdraw(amount);
    }

    /// Takes a matured withdrawal from the registry and passes it to the owner.
    function claim() external onlyOwner {
        REGISTRY.claim();
        (bool paid,) = owner.call{value: address(this).balance}("");
        if (!paid) revert PayoutFailed();
    }

    /// The registry pays a claim to this contract.
    receive() external payable {}
}
