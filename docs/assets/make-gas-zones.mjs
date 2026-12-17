// Builds docs/assets/gas-zones.svg from the repo's own data: every number is read from the size report and the packs,
// and the script stops if they disagree.
//   node docs/assets/make-gas-zones.mjs docs/assets/gas-zones.svg
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, not .pathname: on Windows the pathname is "/D:/...", which is not a path there.
const repo = fileURLToPath(new URL('../../', import.meta.url));
const size = JSON.parse(
  readFileSync(join(repo, 'evidence', 'challenge', 'size-before-08.json'), 'utf8'),
).report;
const plan = (pack) =>
  JSON.parse(readFileSync(join(repo, 'evidence', 'challenge', pack, 'plan.json'), 'utf8'));
const gasOf = (pack, i) => Number(plan(pack).steps[i].gas);
const intrinsic = Number(size.boundary.intrinsic);
const approved = Number(size.boundary.lowestApproved);
const success = Number(size.boundary.lowestSuccess);
const advice = Number(size.advice.gasLimit);
const kit = Number(size.reference.gasLimit);
const low = gasOf('05-gas', 0); // 30,000
const refusedBelow = gasOf('08d-sizing-refused', 0); // 33,956
const outOfGas = gasOf('08c-sizing-out-of-gas', 0); // 34,265
const adviceStep = gasOf('08a-sizing-advice', 0);
const boundaryStep = gasOf('08b-sizing-boundary', 0);
const kitStep = gasOf('05-gas', 1);
if (adviceStep !== advice || boundaryStep !== success || kitStep !== kit)
  throw new Error('the packs and the size report disagree');
if (refusedBelow !== approved - 1 || outOfGas !== success - 1)
  throw new Error('the boundary rows are not one gas below the boundaries');
const f = (n) => n.toLocaleString('en-US');
const [x0, w, g0, g1] = [80, 1120, 20000, 56000];
const x = (g) => +(x0 + ((g - g0) / (g1 - g0)) * w).toFixed(1);
const [barY, barH] = [262, 60];
const ticks = [25000, 30000, 35000, 40000, 45000, 50000, 55000]
  .map(
    (g) =>
      `<line x1="${x(g)}" y1="${barY + barH}" x2="${x(g)}" y2="${barY + barH + 8}" stroke="#4a5a70" stroke-width="2"/>${g === 35000 ? '' : `<text x="${x(g)}" y="${barY + barH + 28}" text-anchor="middle" fill="#6f7f94">${f(g)}</text>`}`,
  )
  .join('\n    ');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 624" width="1280" height="624" role="img" aria-labelledby="t d">
  <title id="t">What a gas limit does to run(1) on ChallengeSponsor</title>
  <desc id="d">A bar for gas limits from ${f(g0)} to ${f(g1)}. Below ${f(intrinsic)} the transaction is not valid. From ${f(intrinsic)} to ${f(approved - 1)} the sponsor's willPay runs out of gas, the request is refused and the sender pays. From ${f(approved)} to ${f(success - 1)} willPay approves and the call runs out of gas, so the sponsor pays and the whole reservation is used. From ${f(success)} up the call succeeds and the sponsor pays. Marked: ${f(low)} refused, ${f(refusedBelow)} refused, ${f(outOfGas)} out of gas, ${f(success)} success, ${f(advice)} the advice of wontpay size, ${f(kit)} the starter kit's size.</desc>
  <style>
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace; font-size: 15px; }
    .sans { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  </style>
  <defs>
    <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#161e2a"/><line x1="0" y1="0" x2="0" y2="8" stroke="#5b6b80" stroke-width="3"/></pattern>
  </defs>
  <rect x="6" y="6" width="1268" height="612" rx="20" fill="#0b0f14" stroke="#273244" stroke-width="2"/>
  <text x="80" y="62" class="sans" font-size="30" font-weight="800" fill="#eef2f7">What a gas limit does to <tspan fill="#ffc531">run(1)</tspan></text>
  <text x="80" y="92" class="mono" fill="#9aa8ba">ChallengeSponsor, one call, block ${f(Number(size.block.number))}. Figures from size-before-08.json and packs 05 and 08a to 08d.</text>
  <g class="mono" fill="#c9d3e0">
    <rect x="${x(g0)}" y="${barY}" width="${x(intrinsic) - x(g0)}" height="${barH}" fill="url(#hatch)"/>
    <rect x="${x(intrinsic)}" y="${barY}" width="${x(approved) - x(intrinsic)}" height="${barH}" fill="#ff7a70"/>
    <rect x="${x(approved)}" y="${barY}" width="${x(success) - x(approved)}" height="${barH}" fill="#ffc531"/>
    <rect x="${x(success)}" y="${barY}" width="${x(g1) - x(success)}" height="${barH}" fill="#3ddc97"/>
    <text x="${(x(intrinsic) + x(approved)) / 2}" y="${barY + 26}" text-anchor="middle" fill="#0b0f14" font-weight="700">willPay runs out of gas</text>
    <text x="${(x(intrinsic) + x(approved)) / 2}" y="${barY + 46}" text-anchor="middle" fill="#0b0f14">refused, the sender pays</text>
    <text x="${(x(success) + x(g1)) / 2}" y="${barY + 26}" text-anchor="middle" fill="#0b0f14" font-weight="700">the call succeeds</text>
    <text x="${(x(success) + x(g1)) / 2}" y="${barY + 46}" text-anchor="middle" fill="#0b0f14">the sponsor pays</text>
  </g>
  <g class="mono" fill="#6f7f94">
    ${ticks}
  </g>
  <g class="mono" fill="#eef2f7">
    <line x1="${x(low)}" y1="${barY}" x2="${x(low)}" y2="${barY - 18}" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(low) + 8}" y="${barY - 24}" text-anchor="end">05.1   ${f(low)}: refused, sender paid</text>
    <line x1="${x(refusedBelow)}" y1="${barY}" x2="${x(refusedBelow)}" y2="182" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(refusedBelow) - 8}" y="190" text-anchor="end">08d.1   ${f(refusedBelow)}: refused, sender paid</text>
    <line x1="${x(outOfGas)}" y1="${barY}" x2="${x(outOfGas)}" y2="182" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(outOfGas) + 8}" y="190">08c.1   ${f(outOfGas)}: call out of gas, sponsor paid</text>
    <line x1="${x(success)}" y1="${barY}" x2="${x(success)}" y2="132" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(success) + 8}" y="140">08b.1   ${f(success)}: success, sponsor paid</text>
    <line x1="${x(advice)}" y1="${barY + barH}" x2="${x(advice)}" y2="${barY + barH + 96}" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(advice) + 8}" y="${barY + barH + 104}">08a.1   ${f(advice)}: what wontpay size advises (2 gwei)</text>
    <line x1="${x(kit)}" y1="${barY + barH}" x2="${x(kit)}" y2="${barY + barH + 136}" stroke="#eef2f7" stroke-width="2"/>
    <text x="${x(kit) - 8}" y="${barY + barH + 144}" text-anchor="end">05.2   ${f(kit)}: the starter kit's size (10 gwei), success</text>
    <line x1="${(x(approved) + x(success)) / 2}" y1="${barY + barH}" x2="${(x(approved) + x(success)) / 2}" y2="${barY + barH + 176}" stroke="#ffc531" stroke-width="2"/>
    <text x="${(x(approved) + x(success)) / 2 + 8}" y="${barY + barH + 184}" fill="#ffc531">${f(approved)} to ${f(success - 1)}: willPay approves, the call runs out of gas.</text>
    <text x="${(x(approved) + x(success)) / 2 + 8}" y="${barY + barH + 206}" fill="#ffc531">The sponsor pays and the whole reservation is used.</text>
    <line x1="${x(g0) + 8}" y1="${barY + barH}" x2="${x(g0) + 8}" y2="${barY + barH + 56}" stroke="#6f7f94" stroke-width="2"/>
    <text x="${x(g0)}" y="${barY + barH + 74}" fill="#9aa8ba">below ${f(intrinsic)}: not valid, cannot be included</text>
  </g>
  <text x="80" y="578" class="mono" fill="#6f7f94" font-size="13">Axis starts at ${f(g0)} gas. Each marked row is a transaction in the packs, and verify re-checks it.</text>
  <text x="80" y="600" class="mono" fill="#6f7f94" font-size="13">Not shown: above 300,000 gas this sponsor refuses (pack 04). The 35,000 tick has no label, to keep the callout clear.</text>
</svg>
`;
writeFileSync(process.argv[2], svg);
console.log('written', svg.length, 'bytes');
