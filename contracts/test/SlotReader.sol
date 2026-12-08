// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

/// Never deployed. Laid over a deployed contract for one `eth_call`, which keeps that contract's
/// storage, it returns the value of every slot named in the calldata.
contract SlotReader {
    fallback(bytes calldata slots) external returns (bytes memory values) {
        values = new bytes(slots.length);
        for (uint256 at; at < slots.length; at += 32) {
            bytes32 slot = bytes32(slots[at:at + 32]);
            assembly {
                mstore(add(add(values, 32), at), sload(slot))
            }
        }
        assembly {
            return(add(values, 32), mload(values))
        }
    }
}
