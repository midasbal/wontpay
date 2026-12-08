import { parseUnits } from 'viem';

/** wei, "<n> gwei" or "<n> PHRS", in wei; null when the text is none of these. */
export function parseAmount(text: string): bigint | null {
  const match = /^(\d[\d_]*)(\.\d+)?\s*(wei|gwei|PHRS)?$/.exec(text);
  const unit = match?.[3] ?? 'wei';
  if (!match || (unit === 'wei' && match[2])) return null;
  const number = `${match[1]?.replaceAll('_', '')}${match[2] ?? ''}`;
  return parseUnits(number, unit === 'wei' ? 0 : unit === 'gwei' ? 9 : 18);
}
