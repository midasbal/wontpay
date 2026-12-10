/** One screen: the boundary as the node answers it, the advice, what being wrong costs, and what was not covered. */
import { formatAmount, type SizingReport } from '../core/index.ts';
import { bold, count, gwei } from './format.ts';

export interface Current {
  /** The step's own gas and fee, when the request came from a scenario file. */
  gas: bigint;
  maxFeePerGas: bigint | 'base' | 'gasPrice';
  label: string;
}

const kind = (r: SizingReport) =>
  r.boundary.callKind === 'success'
    ? 'the call succeeds and the sponsor pays'
    : "the call reverts in the app (the app's own error) and the sponsor pays";

function boundary(r: SizingReport): string[] {
  const { intrinsic, lowestApproved, lowestSuccess } = r.boundary;
  if (lowestSuccess === null) return [];
  const lines: string[] = [];
  const width = Math.max(
    count(lowestSuccess).length + 8,
    lowestApproved === null ? 0 : `${count(lowestApproved)} to ${count(lowestSuccess - 1n)}`.length,
  );
  const row = (range: string, text: string) => `  ${range.padEnd(width)}  ${text}`;
  if (lowestApproved === null) {
    lines.push(
      row(
        `below ${count(lowestSuccess)}`,
        `the node answers with a revert and no reason: refused, or cannot run. The sender pays gas x price (below ${count(intrinsic)} it cannot be sent at all).`,
      ),
    );
  } else {
    lines.push(
      row(
        `below ${count(lowestApproved)}`,
        `refused: willPay runs out of gas. The sender pays gas x price.`,
      ),
      row(
        `${count(lowestApproved)} to ${count(lowestSuccess - 1n)}`,
        `willPay approves, the call runs out of gas. Included and failed; the sponsor pays and the quota is reserved (the node's reading; seen on chain once, on the ChallengeSponsor, in evidence pack 08c).`,
      ),
    );
  }
  lines.push(row(`${count(lowestSuccess)} and up`, kind(r)));
  return lines;
}

export function renderSize(
  r: SizingReport,
  color: boolean,
  current: Current | null = null,
): string {
  const out: string[] = [];
  const b = (text: string) => bold(text, color);
  out.push(
    `${b('Sizing')}, simulation only, nothing was sent. Block ${count(r.block.number)}, base fee ${gwei(r.block.baseFee)}.`,
    `Sponsor ${r.sponsor}, sender ${r.sender}${current === null ? '' : `, ${current.label}`}.`,
    '',
  );

  if (r.boundary.lowestSuccess !== null) {
    out.push(b('Boundary, as the node answers at this block'), ...boundary(r), '');
  }

  if (r.advice !== null) {
    const a = r.advice;
    out.push(
      b('Advice'),
      `  gas limit       ${count(a.gasLimit)}   boundary ${count(r.boundary.lowestSuccess as bigint)} + margin ${count(a.gasLimit - (r.boundary.lowestSuccess as bigint))}${a.gasLimit - (r.boundary.lowestSuccess as bigint) === (r.margin?.applied ?? 0n) ? '' : ' (clamped)'}`,
      `  maxFeePerGas    ${gwei(a.maxFeePerGas)}   ${
        r.fee.rule === 'twice-base-fee'
          ? `twice the base fee (rounded up to a whole gwei)`
          : r.fee.rule === 'vault-cap'
            ? `the vault's maximum gas price`
            : 'as given'
      }${r.fee.vaultCap === null ? '' : `; the vault's maximum is ${gwei(r.fee.vaultCap)}`}`,
      `  reserves        ${formatAmount(a.reservation)} of the sender's quota, not returned${r.gain.kind === 'yes' && r.gain.basis === 'max-fee' ? '' : ' (see the notes below)'}`,
    );
    if (r.reference !== null) {
      const k = r.reference;
      out.push(
        `  the kit's size  ${count(k.gasLimit)} gas at ${gwei(k.maxFeePerGas)} would reserve ${formatAmount(k.reservation)}: ${k.ratio} times more (${k.limitFactor} times from the limit, ${k.feeFactor} times from the fee)`,
      );
    }
    out.push(
      `  gas used        about ${count(r.boundary.lowestSuccess as bigint)}; at ${gwei(a.priceCharged)} the sponsor pays about ${formatAmount(r.costOfError.tooHigh?.sponsorPays ?? 0n)}`,
    );
    if (current !== null) {
      out.push(
        `  your file now   ${count(current.gas)} gas at ${typeof current.maxFeePerGas === 'bigint' ? gwei(current.maxFeePerGas) : current.maxFeePerGas}`,
      );
    }
    out.push('');
  } else if (r.withheld !== null) {
    out.push(b('No advice'), `  ${r.withheld}`, '');
  }

  if (r.advice !== null || r.costOfError.tooLow !== null) {
    const c = r.costOfError;
    out.push(b('If the limit is wrong'));
    if (c.tooLow !== null && r.boundary.lowestSuccess !== null) {
      out.push(
        `  too low   up to ${count(c.tooLow.upTo)} gas: refused. The sender pays up to ${count(c.tooLow.upTo)} gas x ${gwei(c.tooLow.priceCharged)} = ${formatAmount(c.tooLow.senderPays)} of its own balance, the call does not run, the quota is unchanged.`,
      );
    }
    if (c.inWindow !== null) {
      out.push(
        `  just low  ${count(c.inWindow.from)} to ${count(c.inWindow.to)} gas: the sponsor may reserve up to ${formatAmount(c.inWindow.reservedUpTo)} of quota and pay up to ${formatAmount(c.inWindow.sponsorPaysUpTo)} for a call that fails (the node's reading).`,
      );
    }
    if (c.tooHigh !== null) {
      out.push(
        `  too high  nothing fails; every 1,000 gas above the need reserves ${formatAmount(c.tooHigh.perThousandGas)} more quota at ${gwei(r.advice?.maxFeePerGas ?? r.fee.maxFeePerGas)}, and it is not returned.`,
      );
    }
    out.push('');
  }

  out.push(
    b('Does the quota follow the limit?'),
    `  ${r.gain.kind === 'yes' ? 'yes' : r.gain.kind === 'no' ? 'no' : 'not shown'}: ${r.gain.why}.`,
    '',
  );

  if (r.spot.length > 0) {
    out.push(
      `${b('Spot checks above the boundary')} (a sample, not a proof that every higher limit works)`,
      `  ${r.spot.map((s) => `${count(s.gas)}: ${s.answer}`).join('; ')}`,
      '',
    );
  }

  out.push(b('What this did not cover'));
  for (const note of r.notes) out.push(`  - ${note}`);
  out.push('', `${count(BigInt(r.requests))} requests.`);

  if (r.advice !== null) {
    const a = r.advice;
    out.push(
      '',
      b('To paste into the step'),
      `    gas: ${a.gasLimit}`,
      `    maxFeePerGas: "${gwei(a.maxFeePerGas)}"`,
    );
  }
  return `${out.join('\n')}\n`;
}
