// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

import {PaymentContext} from "../../contracts/QuotaSponsor.sol";

/// Storage of the kinds a copy has to cope with. Used only to read its layout.
contract Shapes {
    struct Pair {
        uint128 low;
        uint128 high;
    }

    Pair internal pair;
    uint32[3] internal packed;
    address[] internal list;
    string internal label;
    mapping(address => mapping(bytes4 => bool)) internal nested;
    mapping(string => uint256) internal byName;

    function willPay(PaymentContext calldata) external view returns (bool) {
        return pair.low > 0 && list.length > 0 && bytes(label).length > 0;
    }
}
