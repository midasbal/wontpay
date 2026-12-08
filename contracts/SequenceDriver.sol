// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.39;

/// Never deployed. For one read-only `eth_call` this code is laid over each sender's address, so
/// that `willPay` sees the real sender as `msg.sender` and what one step writes is there for the
/// next. It is not the node's own authorization path, so wontpay trusts its answers only for steps
/// where it agrees with the node.
contract SequenceDriver {
    struct Step {
        address sender;
        address sponsor;
        bytes willPay;
        address to;
        uint256 value;
        bytes data;
        uint256 gas;
        address quotaTarget;
        bytes quotaCall;
    }

    struct Result {
        bool approved;
        bool bodyOk;
        bytes quotaBefore;
        bytes quotaAfter;
    }

    /// `carry` keeps each step's writes for the later ones. Otherwise every step starts from the
    /// same state, which is what shows whether the driver agrees with the node.
    function run(Step[] calldata steps, bool carry) external returns (Result[] memory results) {
        results = new Result[](steps.length);
        for (uint256 i; i < steps.length; ++i) {
            try SequenceDriver(payable(steps[i].sender)).step(steps[i], carry) returns (Result memory r) {
                results[i] = r;
            } catch (bytes memory isolated) {
                results[i] = abi.decode(isolated, (Result));
            }
        }
    }

    function step(Step calldata s, bool carry) external returns (Result memory r) {
        r.quotaBefore = _quota(s);
        uint256 start = gasleft();
        // A refusal reverts the inner frame, so a refused request leaves no writes behind.
        try this.authorize{gas: s.gas}(s.sponsor, s.willPay) {
            r.approved = true;
        } catch {}
        if (r.approved) {
            uint256 used = start - gasleft() + 21000;
            // A reverting body keeps the sponsor's writes, as on chain.
            (r.bodyOk,) = s.to.call{value: s.value, gas: s.gas > used ? s.gas - used : 0}(s.data);
        }
        r.quotaAfter = _quota(s);
        if (!carry) {
            bytes memory out = abi.encode(r);
            assembly {
                revert(add(out, 32), mload(out))
            }
        }
    }

    function authorize(address sponsor, bytes calldata willPay) external {
        (bool ok, bytes memory answer) = sponsor.call(willPay);
        require(ok && answer.length == 32 && abi.decode(answer, (uint256)) == 1);
    }

    function _quota(Step calldata s) private view returns (bytes memory) {
        if (s.quotaCall.length == 0) return "";
        (bool ok, bytes memory answer) = s.quotaTarget.staticcall(s.quotaCall);
        return ok ? answer : bytes("");
    }

    // The address stands in for an account without code: a call to it must succeed.
    fallback() external payable {}

    receive() external payable {}
}
