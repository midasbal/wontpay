// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

import {QuotaSponsor, PaymentContext, Call} from "./QuotaSponsorStarterOrder.sol";

/// The unit test the mutant's author would write: it deploys the policy, configures it, and calls
/// willPay with the same struct the policy declares. It passes, because both sides are wrong in the
/// same way.
contract UnitCheck {
    address private constant APP = 0x3333333333333333333333333333333333333333;

    function run() external returns (bool ordinaryRequestApproved, bool overTheCapRefused) {
        QuotaSponsor policy = new QuotaSponsor(86400, 200_000);
        address[] memory who = new address[](1);
        who[0] = address(this);
        policy.setLimit(who, 0.003 ether);
        QuotaSponsor.Rule[] memory rules = new QuotaSponsor.Rule[](1);
        rules[0] = QuotaSponsor.Rule(APP, 0xaabbccdd);
        policy.setAllowed(rules, true);

        ordinaryRequestApproved = policy.willPay(_context(120_000));
        overTheCapRefused = !policy.willPay(_context(250_000));
    }

    function _context(uint256 gasLimit) private view returns (PaymentContext memory) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(APP, 0, hex"aabbccdd");
        return PaymentContext({
            chainId: block.chainid,
            sender: address(this),
            nonce: 0,
            contextFlags: 0,
            gasLimit: gasLimit,
            maxFeePerGas: 1 gwei,
            calls: calls,
            payerData: ""
        });
    }
}
