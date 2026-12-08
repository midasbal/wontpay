// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

import {PaymentContext} from "../../contracts/QuotaSponsor.sol";

/// Keys its list by a hash, which no tool can guess from the setup call's arguments.
contract HashedKey {
    mapping(bytes32 => bool) public members;

    function add(address who) external {
        members[keccak256(abi.encode("member", who))] = true;
    }

    function willPay(PaymentContext calldata ctx) external view returns (bool) {
        return members[keccak256(abi.encode("member", ctx.sender))];
    }
}
