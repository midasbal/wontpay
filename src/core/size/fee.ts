/**
 * The max fee sizing advises: twice the base fee at the pinned block, rounded up to a whole gwei,
 * and never above the vault's cap. A max fee below the base fee at inclusion cannot be included
 * then; by the usual rule it waits, and while it waits it holds the sender's nonce. How this node
 * treats such a transaction is not verified, and the node's `eth_call` does not warn (a max fee of
 * 0.5 gwei and of 1 wei both simulated as success), so the rule compares with the base fee itself.
 */
import { formatUnits } from 'viem';

export const GWEI = 1_000_000_000n;
/** The advised max fee is this many times the base fee, before rounding and the vault's cap. */
export const FEE_HEADROOM = 2n;

export type FeeRule = 'twice-base-fee' | 'vault-cap' | 'given';

export interface FeeAdvice {
  maxFeePerGas: bigint;
  rule: FeeRule;
  baseFee: bigint;
  /** The vault's maximum gas price, when it could be read. */
  vaultCap: bigint | null;
  /** maxFeePerGas over the base fee; null when the base fee is 0. */
  headroom: number | null;
  warnings: string[];
  /** Why no advice is given (the base fee is above the vault's cap), else null. */
  withheld: string | null;
}

export const gwei = (wei: bigint): string => `${formatUnits(wei, 9)} gwei`;

const ceilGwei = (wei: bigint): bigint => ((wei + GWEI - 1n) / GWEI) * GWEI;

const ratio = (top: bigint, bottom: bigint): number | null =>
  bottom === 0n ? null : Number((top * 100n) / bottom) / 100;

export function feeRule(input: {
  baseFee: bigint;
  vaultCap: bigint | null;
  given?: bigint;
}): FeeAdvice {
  const { baseFee, vaultCap, given } = input;
  const warnings: string[] = [];
  const advice = (maxFeePerGas: bigint, rule: FeeRule, withheld: string | null): FeeAdvice => ({
    maxFeePerGas,
    rule,
    baseFee,
    vaultCap,
    headroom: ratio(maxFeePerGas, baseFee),
    warnings,
    withheld,
  });

  if (given !== undefined) {
    if (given < baseFee) {
      warnings.push(
        `The max fee ${gwei(given)} is below the base fee ${gwei(baseFee)}. Such a transaction cannot be included until the base fee falls to it; while it waits it holds the sender's nonce. How this node treats it is not verified, and its simulation does not warn.`,
      );
    } else if (given * 4n < baseFee * 5n) {
      const room = ratio(given, baseFee);
      const rise = baseFee > 0n ? ((given - baseFee) * 100n) / baseFee : 0n;
      warnings.push(
        `The max fee ${gwei(given)} is ${room} times the base fee ${gwei(baseFee)}, below 1.25 times (${gwei((baseFee * 5n + 3n) / 4n)}): a rise of ${rise} percent in the base fee before inclusion puts the transaction below it, and it waits.`,
      );
    }
    if (vaultCap !== null && given > vaultCap) {
      warnings.push(
        `The max fee ${gwei(given)} is above the vault's maximum gas price ${gwei(vaultCap)}: the node turns such a request away (errcode 165).`,
      );
    }
    return advice(given, 'given', null);
  }

  if (vaultCap !== null && baseFee > vaultCap) {
    return advice(
      vaultCap,
      'vault-cap',
      `The base fee ${gwei(baseFee)} is above the vault's maximum gas price ${gwei(vaultCap)}: the node turns the request away whatever the gas limit is, so there is nothing to size.`,
    );
  }
  const wanted = ceilGwei(FEE_HEADROOM * baseFee);
  if (vaultCap !== null && wanted > vaultCap) {
    const room = ratio(vaultCap, baseFee);
    warnings.push(
      `Twice the base fee (${gwei(wanted)}) is above the vault's maximum gas price, so the max fee is that maximum, ${gwei(vaultCap)}: ${room} times the base fee, less headroom than the usual two.`,
    );
    return advice(vaultCap, 'vault-cap', null);
  }
  return advice(wanted, 'twice-base-fee', null);
}
