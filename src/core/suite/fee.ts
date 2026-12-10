import { CannotJudgeError } from '../errors.ts';
import type { Fee } from './types.ts';

/**
 * A fee written in a scenario, in wei. `base` is the base fee of the block judged; `gasPrice` is the
 * node's own `eth_gasPrice`, which is what the organizers' starter kit signs as `maxFeePerGas`.
 */
export function resolveFee(fee: Fee, block: { baseFee: bigint; gasPrice?: bigint | null }): bigint {
  if (fee === 'base') return block.baseFee;
  if (fee === 'gasPrice') {
    if (block.gasPrice === undefined || block.gasPrice === null) {
      throw new CannotJudgeError(
        'The node gave no eth_gasPrice, so "gasPrice" cannot be resolved.',
      );
    }
    return block.gasPrice;
  }
  return fee;
}
