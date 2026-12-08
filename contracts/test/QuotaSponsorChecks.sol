// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

import {QuotaSponsor, PaymentContext, Call} from "../QuotaSponsor.sol";

/// Another account, for what only the owner or the sender may do.
contract Outsider {
    function tryCall(address target, bytes calldata data) external returns (bool ok, bytes memory out) {
        return target.call(data);
    }
}

/// Checks of QuotaSponsor that a scenario file cannot express, run in one read-only call. This
/// contract is the policy's owner and also the sender. `run` returns what failed.
contract QuotaSponsorChecks {
    address private constant TARGET = 0x3333333333333333333333333333333333333333;
    bytes4 private constant FIRST = 0xaabbccdd;
    bytes4 private constant SECOND = 0x11223344;

    string[] private failures;

    function run() external returns (uint256 checks, string[] memory failed) {
        QuotaSponsor policy = new QuotaSponsor(86400, 200_000);
        address[] memory who = new address[](1);
        who[0] = address(this);
        policy.setLimit(who, 0.003 ether);
        policy.setAllowed(_rules(FIRST, SECOND), true);
        Outsider outsider = new Outsider();

        checks += _spoofing(policy, outsider);
        checks += _ownerOnly(policy, outsider);
        checks += _rulesAndShape(policy);
        checks += _interfaces(policy);
        failed = failures;
    }

    function _spoofing(QuotaSponsor policy, Outsider outsider) private returns (uint256) {
        PaymentContext memory ctx = _context(FIRST, 120_000);
        (bool ok, bytes memory out) = outsider.tryCall(address(policy), abi.encodeCall(policy.willPay, (ctx)));
        _expect(ok && !abi.decode(out, (bool)), "another caller is refused");
        _expect(policy.remaining(address(this)) == 0.003 ether, "and spends none of the quota");
        _expect(policy.willPay(ctx), "the sender is approved");
        _expect(policy.remaining(address(this)) == 0.003 ether - 120_000 gwei, "and reserves gas limit x max fee");
        return 4;
    }

    function _ownerOnly(QuotaSponsor policy, Outsider outsider) private returns (uint256) {
        bytes[] memory calls = new bytes[](7);
        calls[0] = abi.encodeCall(policy.setGasCap, (1));
        calls[1] = abi.encodeCall(policy.setLimit, (new address[](1), 1));
        calls[2] = abi.encodeCall(policy.setAllowed, (_rules(FIRST, SECOND), false));
        calls[3] = abi.encodeCall(policy.lock, ());
        calls[4] = abi.encodeCall(policy.setMaxGasPrice, (1));
        calls[5] = abi.encodeCall(policy.requestWithdraw, (1));
        calls[6] = abi.encodeCall(policy.claim, ());
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory out) = outsider.tryCall(address(policy), calls[i]);
            _expect(!ok && bytes4(out) == QuotaSponsor.NotOwner.selector, "only the owner configures and moves funds");
        }
        return calls.length;
    }

    function _rulesAndShape(QuotaSponsor policy) private returns (uint256) {
        QuotaSponsor.Rule[] memory one = new QuotaSponsor.Rule[](1);
        one[0] = QuotaSponsor.Rule(TARGET, FIRST);
        policy.setAllowed(one, false);
        policy.setAllowed(one, false);
        _expect(_reason(policy, _context(FIRST, 120_000)) == QuotaSponsor.Reason.SELECTOR, "a removed function is refused");
        _expect(_reason(policy, _context(SECOND, 120_000)) == QuotaSponsor.Reason.OK, "the target's other function stays");
        one[0] = QuotaSponsor.Rule(TARGET, SECOND);
        policy.setAllowed(one, false);
        _expect(_reason(policy, _context(SECOND, 120_000)) == QuotaSponsor.Reason.TARGET, "then the target is gone");

        PaymentContext memory ctx = _context(FIRST, 120_000);
        ctx.calls = new Call[](2);
        _expect(_reason(policy, ctx) == QuotaSponsor.Reason.CALL_COUNT, "two calls are refused");
        ctx = _context(FIRST, 120_000);
        ctx.chainId = block.chainid + 1;
        _expect(_reason(policy, ctx) == QuotaSponsor.Reason.WRONG_CHAIN, "another chain is refused");
        return 5;
    }

    function _interfaces(QuotaSponsor policy) private returns (uint256) {
        _expect(policy.supportsInterface(0x01ffc9a7), "ERC-165");
        _expect(policy.supportsInterface(0x1e0cf379), "ISponsor");
        _expect(!policy.supportsInterface(0xffffffff), "not the invalid id");
        return 3;
    }

    function _reason(QuotaSponsor policy, PaymentContext memory ctx) private view returns (QuotaSponsor.Reason reason) {
        (reason,) = policy.preview(ctx);
    }

    function _rules(bytes4 a, bytes4 b) private pure returns (QuotaSponsor.Rule[] memory rules) {
        rules = new QuotaSponsor.Rule[](2);
        rules[0] = QuotaSponsor.Rule(TARGET, a);
        rules[1] = QuotaSponsor.Rule(TARGET, b);
    }

    function _context(bytes4 selector, uint64 gasLimit) private view returns (PaymentContext memory) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(TARGET, 0, abi.encodePacked(selector));
        return PaymentContext(block.chainid, address(this), 0, gasLimit, 1 gwei, 0, calls, "");
    }

    function _expect(bool condition, string memory what) private {
        if (!condition) failures.push(what);
    }
}
