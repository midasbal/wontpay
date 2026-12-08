import { formatUnits } from 'viem';
import { formatAmount } from '../core/index.ts';

export const bold = (text: string, color: boolean): string =>
  color ? `\u001b[1m${text}\u001b[0m` : text;

export const count = (value: bigint): string => value.toLocaleString('en-US');

export const gwei = (wei: bigint): string => `${formatUnits(wei, 9)} gwei`;

export const signed = (wei: bigint): string => `${wei > 0n ? '+' : ''}${formatAmount(wei)}`;
