// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

/// Never deployed. For one read-only `eth_call` this code is laid, with empty storage, over the
/// address a policy will borrow, and over each sender's address. It runs the policy's real
/// constructor and setup calls there, reads back the slots asked for, and asks `willPay` for each
/// request while the complete storage is still in place.
contract SetupDriver {
    /// A raw storage write that replaces only the bits in `mask`.
    struct Write {
        bytes32 slot;
        bytes32 value;
        bytes32 mask;
    }

    struct Ask {
        address sender;
        bytes data;
        uint256 gas;
    }

    struct Output {
        /// 0 all ran, 1 constructor, 2 runtime code could not be deployed, 3 + i setup call i.
        uint256 failedAt;
        bytes reason;
        bytes runtime;
        bytes32[] values;
        bool[] approved;
        /// For 0x01ffc9a7, 0xffffffff, 0x1e0cf379: 0 no answer, 1 false, 2 true.
        uint8[3] interfaces;
    }

    bytes32 private constant IMPLEMENTATION = keccak256("wontpay.setup.implementation");

    function wontpaySetup(
        address creation,
        bytes[] calldata calls,
        Write[] calldata writes,
        Ask[] calldata asks,
        bytes32[] calldata slots
    ) external returns (Output memory out) {
        // The constructor runs here, so it writes into this address's storage.
        (bool ok, bytes memory code) = creation.delegatecall("");
        if (!ok || code.length == 0) {
            out.failedAt = 1;
            out.reason = code;
            return out;
        }
        out.runtime = code;
        bytes memory init = abi.encodePacked(hex"600b380380600b5f395ff3", code);
        address implementation;
        assembly {
            implementation := create(0, add(init, 32), mload(init))
        }
        if (implementation == address(0)) {
            out.failedAt = 2;
            return out;
        }
        _setImplementation(implementation);

        for (uint256 i; i < calls.length; ++i) {
            (bool done, bytes memory reason) = implementation.delegatecall(calls[i]);
            if (!done) {
                out.failedAt = 3 + i;
                out.reason = reason;
                return out;
            }
        }
        for (uint256 i; i < writes.length; ++i) {
            (bytes32 slot, bytes32 value, bytes32 mask) = (writes[i].slot, writes[i].value, writes[i].mask);
            assembly {
                sstore(slot, or(and(sload(slot), not(mask)), value))
            }
        }

        out.values = new bytes32[](slots.length);
        for (uint256 i; i < slots.length; ++i) {
            bytes32 slot = slots[i];
            bytes32 value;
            assembly {
                value := sload(slot)
            }
            out.values[i] = value;
        }

        out.approved = new bool[](asks.length);
        for (uint256 i; i < asks.length; ++i) {
            (, bytes memory answer) =
                asks[i].sender.call(abi.encodeCall(this.wontpayAsk, (asks[i].data, asks[i].gas)));
            out.approved[i] = answer.length == 32 && abi.decode(answer, (bool));
        }

        bytes4[3] memory ids = [bytes4(0x01ffc9a7), bytes4(0xffffffff), bytes4(0x1e0cf379)];
        for (uint256 i; i < 3; ++i) {
            // The registry allows 30,000; the rest covers the extra hop through this driver.
            (bool answered, bytes memory answer) =
                address(this).staticcall{gas: 35_000}(abi.encodeWithSelector(0x01ffc9a7, ids[i]));
            if (answered && answer.length == 32) {
                uint256 word = abi.decode(answer, (uint256));
                if (word < 2) out.interfaces[i] = uint8(word + 1);
            }
        }
    }

    /// Runs at a sender's address: asks the sponsor as that sender, then reverts, carrying the
    /// answer, so that nothing the request wrote remains.
    function wontpayAsk(bytes calldata data, uint256 gas_) external {
        (bool ok, bytes memory answer) = msg.sender.call{gas: gas_}(data);
        bool approved = ok && answer.length == 32 && abi.decode(answer, (uint256)) == 1;
        assembly {
            mstore(0, approved)
            revert(0, 32)
        }
    }

    function _setImplementation(address implementation) private {
        bytes32 slot = IMPLEMENTATION;
        assembly {
            tstore(slot, implementation)
        }
    }

    // Calls the policy makes to itself, and the questions above, reach the policy's code here.
    // Where no policy was deployed (a sender's address) a call simply succeeds.
    fallback() external payable {
        bytes32 slot = IMPLEMENTATION;
        assembly {
            let implementation := tload(slot)
            if iszero(implementation) { return(0, 0) }
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), implementation, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }

    receive() external payable {}
}
