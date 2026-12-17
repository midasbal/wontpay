// The README states numbers: how many packs, how many reproduce items, what the race cost, the sizing
// factor, the gas-limit boundaries. This test computes each from the packs and the code, and fails if
// the README says anything else. It reads files only; nothing here asks the chain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { bundledPacks, reproduce } from '../../scripts/reproduce.ts';

const root = join(import.meta.dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const json = (path: string) => JSON.parse(read(path));
const readme = read('README.md');

/** 34872000000000 wei as "0.000034872": plain decimal, no trailing zeros. */
function pros(wei: bigint): string {
  const digits = wei.toString().padStart(19, '0');
  const whole = digits.slice(0, -18);
  const fraction = digits.slice(-18).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}
const grouped = (n: number | string) => Number(n).toLocaleString('en-US');
const mentions = (text: string) =>
  assert.ok(readme.includes(text), `the README does not say: ${text}`);

const packOf = (dir: string) => `evidence/${dir}`;
/** The packs of the repository, written with "/" on every system (bundledPacks joins with "/"; a path from join() would not). */
const packs = () => bundledPacks().map((path) => path.split(/[\\/]/).join('/'));
const step = (pack: string, n: number) => json(`${pack}/steps/0${n}.json`);
const planStep = (pack: string, n: number) => json(`${pack}/plan.json`).steps[n - 1];
const cost = (receipt: { gasUsed: string; effectiveGasPrice: string }) =>
  BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);

test('the pack count is the number of packs in evidence/', () => {
  const all = packs();
  const challenge = all.filter((p) => p.split('/').includes('challenge'));
  const rehearsal = all.filter((p) => p.split('/').includes('rehearsal'));
  assert.equal(all.length, challenge.length + rehearsal.length);
  assert.equal(all.length, 16);
  assert.equal(challenge.length, 10);
  assert.equal(rehearsal.length, 6);
  mentions('evidence%20packs%20verified-16');
  mentions('16 evidence packs, 10 from runs on the organizers');
  mentions('and 6 from runs on FaucetSponsor');
  mentions('the 16 packs');
});

test('the reproduce item counts are what the script says it will run', async () => {
  const count = async (argv: string[]) => {
    let out = '';
    const dir = mkdtempSync(join(tmpdir(), 'wontpay-readme-'));
    try {
      // An endpoint nothing listens on: the script says how many items it will run, then stops.
      await reproduce([...argv, '--rpc', 'http://127.0.0.1:9'], {
        out: (text) => {
          out += text;
        },
        env: {},
        sleep: async () => {},
        dir,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return Number(/^(\d+) items, read only/.exec(out)?.[1]);
  };
  const quick = await count(['--quick']);
  const full = await count([]);
  assert.equal(quick, 8);
  assert.equal(full, 43);
  mentions(`${quick} items, 402 requests in 193 s`);
  mentions(`${full} items, 1,834 requests in 1,223 s`);
  mentions(`reproduce-${full}%20of%20${full}%20pass`);
});

test('the race: blocks, hashes and costs are the packs', () => {
  const unguarded = packOf('rehearsal/faucet-race-unguarded');
  const guarded = packOf('rehearsal/faucet-race-guarded');
  for (const pack of [unguarded, guarded]) {
    assert.deepEqual(
      [planStep(pack, 1).gas, planStep(pack, 1).maxFeePerGas],
      ['6000000', '1000000000'],
    );
    mentions(json(`${pack}/commitment.json`).txHash);
    mentions(`block ${json(`${pack}/commitment.json`).blockNumber}`);
  }
  const commitment = cost(json(`${unguarded}/commitment.json`));
  assert.equal(pros(commitment), '0.00002228');
  assert.equal(pros(cost(json(`${guarded}/commitment.json`))), '0.00002228');

  const first = step(unguarded, 1);
  assert.equal(first.observed.outcome, 'success');
  assert.equal(first.observed.paidBy, 'sponsor');
  mentions(first.txHash);
  mentions(`block ${first.observed.receipt.blockNumber}`);
  const second = step(unguarded, 2);
  assert.equal(second.observed.outcome, 'refused');
  assert.equal(second.observed.paidBy, 'sender');
  mentions(second.txHash);
  mentions(`block ${second.observed.receipt.blockNumber}`);
  const refused = cost(second.observed.receipt);
  assert.equal(pros(refused), '0.000034872');
  mentions(`${pros(refused)} PROS`);
  mentions(`${pros(commitment + refused)} PROS`);
  assert.equal(pros(commitment + refused), '0.000057152');
  mentions(`${pros(commitment)} PROS (the plan's transaction only)`);
  // the receipt names the sponsor although the sender paid
  assert.equal(second.observed.receipt.payer, json(`${unguarded}/plan.json`).sponsor);

  const held = step(guarded, 1);
  assert.equal(held.observed.outcome, 'success');
  mentions(held.txHash);
  mentions(`block ${held.observed.receipt.blockNumber}`);
  assert.equal(
    existsSync(join(root, guarded, 'steps/02.json')),
    false,
    'a held step has no transaction',
  );

  const decisions: {
    block: string;
    action: string;
    cause: string | null;
    numbers: Record<string, string>;
  }[] = json(`${guarded}/guard.json`).decisions;
  const hold = decisions.find((d) => d.action === 'hold');
  assert.ok(hold);
  assert.equal(hold.cause, 'ledger');
  mentions(`block ${hold.block}`);
  assert.equal(pros(BigInt(hold.numbers.quota as string)), '0.01');
  assert.equal(pros(BigInt(hold.numbers.thisReservation as string)), '0.006');
  assert.equal(pros(BigInt(hold.numbers.available as string)), '0.004');
  assert.equal(pros(BigInt(hold.numbers.reservedInFlight as string)), '0.006');
  mentions('0.01 PROS');
  mentions('0.006 PROS');
  mentions('0.004 PROS');
});

test('sizing: the factor, the reservations and the gas-limit zones are the packs and the saved size report', () => {
  const size = json('evidence/challenge/size-before-08.json').report;
  const kit = planStep(packOf('challenge/05-gas'), 2);
  const advised = planStep(packOf('challenge/08a-sizing-advice'), 1);
  const kitReserve = BigInt(kit.gas) * BigInt(kit.maxFeePerGas);
  const advisedReserve = BigInt(advised.gas) * BigInt(advised.maxFeePerGas);
  assert.equal(((Number(kitReserve) / Number(advisedReserve)) * 100).toFixed(0), '725');
  assert.equal(size.reference.ratio, 7.25);
  assert.equal(String(size.advice.gasLimit), advised.gas);
  assert.equal(String(size.reference.gasLimit), kit.gas);
  mentions('7.25 times less quota');
  mentions('7.25');
  mentions(pros(kitReserve));
  mentions(pros(advisedReserve));
  mentions(`${grouped(advised.gas)} | 2 gwei`);
  mentions(`${grouped(kit.gas)} | 10 gwei`);

  const b = size.boundary;
  const zones = [b.intrinsic, b.lowestApproved, b.lowestSuccess];
  for (const n of zones) mentions(grouped(n));
  mentions(`${grouped(b.lowestApproved)} to ${grouped(Number(b.lowestSuccess) - 1)}`);
  mentions(`The ${Number(b.lowestSuccess) - Number(b.lowestApproved)} gas between them`);
  // one gas below each boundary is a transaction in a pack
  assert.equal(
    planStep(packOf('challenge/08c-sizing-out-of-gas'), 1).gas,
    String(Number(b.lowestSuccess) - 1),
  );
  assert.equal(
    planStep(packOf('challenge/08d-sizing-refused'), 1).gas,
    String(Number(b.lowestApproved) - 1),
  );
  assert.equal(planStep(packOf('challenge/08b-sizing-boundary'), 1).gas, String(b.lowestSuccess));
  const low = planStep(packOf('challenge/05-gas'), 1).gas;
  for (const gas of [
    low,
    planStep(packOf('challenge/08c-sizing-out-of-gas'), 1).gas,
    planStep(packOf('challenge/08d-sizing-refused'), 1).gas,
  ])
    mentions(grouped(gas));
  assert.ok(Number(low) > Number(b.intrinsic) && Number(low) < Number(b.lowestApproved));

  // the reservation is not returned: the vault paid 34,266 gwei, the quota fell by the whole reservation
  const control = step(packOf('challenge/02-control-b'), 1).observed;
  const paid = BigInt(control.vault.before) - BigInt(control.vault.after);
  const quotaFall = BigInt(control.quota.before) - BigInt(control.quota.after);
  assert.equal(pros(paid), '0.000034266');
  assert.equal(pros(quotaFall), '0.00053477');
  assert.equal((Number(quotaFall) / Number(paid)).toFixed(1), '15.6');
  mentions('15.6 times');

  // the generated chart is the one in docs/assets
  const dir = mkdtempSync(join(tmpdir(), 'wontpay-zones-'));
  try {
    const out = join(dir, 'gas-zones.svg');
    execFileSync(process.execPath, [join(root, 'docs/assets/make-gas-zones.mjs'), out], {
      cwd: root,
    });
    assert.equal(readFileSync(out, 'utf8'), read('docs/assets/gas-zones.svg'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the payer field: 14 sponsored-type receipts name the sponsor, 7 of them refused', () => {
  const dir = join(root, 'evidence/challenge');
  const steps = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) =>
      readdirSync(join(dir, e.name, 'steps')).map((f) =>
        json(`evidence/challenge/${e.name}/steps/${f}`),
      ),
    );
  const named = steps.filter((s) => s.observed.receipt?.payer);
  assert.equal(named.length, 14);
  assert.equal(named.filter((s) => s.observed.outcome === 'refused').length, 7);
  mentions('all 14 receipts of sponsored-type transactions');
  mentions('including the 7 refused steps');
  mentions('on all 14 sponsored-type receipts, including the 7 refused ones');
});

/** Every number in a pack, so that a figure in the README can be traced to one. */
function packNumbers() {
  const amounts = new Set<string>();
  const gases = new Set<string>();
  const addWei = (value: unknown) => {
    if (typeof value === 'string' && /^-?\d{9,}$/.test(value)) {
      const wei = BigInt(value);
      amounts.add(pros(wei < 0n ? -wei : wei));
    }
  };
  const addGas = (value: unknown) => {
    if (typeof value === 'string' && /^\d{4,}$/.test(value)) gases.add(grouped(value));
  };
  for (const pack of packs()) {
    const commitment = join(pack, 'commitment.json');
    let senderPaid = existsSync(join(root, commitment)) ? cost(json(commitment)) : 0n;
    if (senderPaid) addWei(String(senderPaid));
    const stepsDir = join(root, pack, 'steps');
    const plan = json(join(pack, 'plan.json'));
    for (const planned of plan.steps) {
      addGas(planned.gas);
      addWei(String(BigInt(planned.gas) * BigInt(planned.maxFeePerGas)));
    }
    if (!existsSync(stepsDir)) continue;
    for (const f of readdirSync(stepsDir)) {
      const { observed } = json(`${pack}/steps/${f}`);
      if (observed.receipt) {
        addGas(observed.receipt.gasUsed);
        addWei(String(cost(observed.receipt)));
        if (observed.paidBy === 'sender') senderPaid += cost(observed.receipt);
      }
      for (const key of ['senderBalance', 'vault', 'quota']) {
        const pair = observed[key];
        if (pair?.before && pair?.after) addWei(String(BigInt(pair.before) - BigInt(pair.after)));
      }
    }
    addWei(String(senderPaid)); // what the sender paid in the run, commitment included
  }
  const walk = (value: unknown) => {
    if (typeof value === 'string') addWei(value);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) walk(v);
  };
  walk(json('evidence/challenge/monitor-window.json'));
  walk(json('evidence/challenge/size-before-08.json').report);
  walk(json('evidence/rehearsal/faucet-race-guarded/guard.json'));
  const size = json('evidence/challenge/size-before-08.json').report;
  for (const value of [
    size.boundary.intrinsic,
    size.boundary.lowestApproved,
    size.boundary.lowestSuccess,
    size.boundary.estimate,
    size.advice.gasLimit,
    size.reference.gasLimit,
    size.sponsorGasCap,
  ])
    addGas(String(value));
  return { amounts, gases };
}

test('every amount in PROS and every gas figure in the README is a number from a pack or the saved size report', () => {
  const { amounts, gases } = packNumbers();
  // Said in the README about the commands, not read from a pack: a floor, the spend cap, a total once paid.
  const stated = new Set(['400', '0.001', '0.00024']);
  const prose = readme.replace(/^```[\s\S]*?^```/gm, '');
  const unknownAmounts = [...prose.matchAll(/(\d[\d.]*) PROS/g)]
    .map((m) => m[1] as string)
    .filter((a) => !amounts.has(a) && !stated.has(a));
  assert.deepEqual([...new Set(unknownAmounts)], []);
  const statedGas = new Set([
    '300,000',
    '300,001',
    '6,000,000',
    '100,000',
    '150,000',
    '49,020',
    '8,490',
    '21,510',
  ]);
  const unknownGas = [...prose.matchAll(/(\d{1,3}(?:,\d{3})+) gas/g)]
    .map((m) => m[1] as string)
    .filter((g) => !gases.has(g) && !statedGas.has(g));
  assert.deepEqual([...new Set(unknownGas)], []);
  // A ratio stated twice is stated the same.
  for (const [, n] of readme.matchAll(/([\d.]+) times less quota/g)) assert.equal(n, '7.25');
  for (const [, n] of readme.matchAll(/([\d.]+) times what the sponsor paid/g))
    assert.equal(n, '15.6');
});

test('every transaction hash in the README is a transaction in a pack', () => {
  const hashes = new Set<string>();
  for (const pack of packs()) {
    const commitment = join(pack, 'commitment.json');
    if (existsSync(join(root, commitment))) hashes.add(json(commitment).txHash);
    const steps = join(root, pack, 'steps');
    if (existsSync(steps))
      for (const f of readdirSync(steps)) hashes.add(json(`${pack}/steps/${f}`).txHash);
  }
  const found = readme.match(/0x[0-9a-f]{64}/g) ?? [];
  assert.ok(found.length > 20);
  const strangers = [...new Set(found)].filter((h) => !hashes.has(h));
  assert.deepEqual(strangers, []);
});

test('the license is Apache-2.0 in the file, in package.json, in the README and in the contracts', () => {
  const license = read('LICENSE');
  assert.match(license, /^\s+Apache License\n\s+Version 2\.0, January 2004\n/);
  assert.equal(license.split('\n').length - 1, 202, 'the standard text, unchanged');
  assert.equal(json('package.json').license, 'Apache-2.0');
  assert.equal(json('package-lock.json').packages[''].license, 'Apache-2.0');
  mentions('license-Apache--2.0');
  mentions('**License:** Apache-2.0');
  const contracts = readdirSync(join(root, 'contracts')).filter((f) => f.endsWith('.sol'));
  assert.ok(contracts.length > 0);
  for (const file of contracts) {
    assert.match(read(`contracts/${file}`), /^\/\/ SPDX-License-Identifier: Apache-2\.0$/m, file);
  }
});

test('the libraries and versions named in the README are the ones in package.json and the lockfile', () => {
  const pkg = json('package.json');
  const lock = json('package-lock.json');
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.equal(lock.packages[`node_modules/${name}`].version, version);
  }
  for (const name of ['viem', 'yaml', 'solc']) mentions(`${pkg.dependencies[name]}`);
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['solc', 'viem', 'yaml']);
  for (const name of ['typescript', '@biomejs/biome', '@types/node'])
    mentions(pkg.devDependencies[name]);
});

test('the README uses none of the words a plain description does not need', () => {
  const words =
    /seamless|robust|powerful|cutting-edge|revolutionary|leverage|unlock|empower|game-changer|blazing/i;
  assert.doesNotMatch(readme, words);
});

// ---- links -----------------------------------------------------------------------------------

/** The anchors GitHub gives a Markdown file: headings by its slug rule, and explicit ids. */
function anchors(path: string): Set<string> {
  const text = read(path).replace(/^```[\s\S]*?^```/gm, '');
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const [, title = ''] of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = title
      .replace(/<[^>]+>/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/ /g, '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n === 0 ? slug : `${slug}-${n}`);
  }
  for (const [, id = ''] of text.matchAll(/<a id="([^"]+)"><\/a>/g)) out.add(id);
  return out;
}

test('every relative link, image and anchor in the README resolves', () => {
  const body = readme.replace(/^```[\s\S]*?^```/gm, '');
  const targets = [
    ...[...body.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]),
    ...[...body.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]),
  ].filter((t): t is string => Boolean(t) && !/^(https?:|mailto:)/.test(t as string));
  assert.ok(targets.length > 60);
  const broken: string[] = [];
  for (const target of targets) {
    const [file = '', anchor] = target.split('#');
    const path = file === '' ? 'README.md' : file;
    const full = join(root, path);
    if (!existsSync(full)) {
      broken.push(`${target}: no such file`);
      continue;
    }
    if (anchor !== undefined && path.endsWith('.md') && !anchors(path).has(anchor)) {
      broken.push(`${target}: no such heading in ${path}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every image has alt text, and no image is large', () => {
  for (const [tag] of readme.matchAll(/<img\b[^>]*>/g)) {
    assert.match(tag as string, /alt="[^"]{40,}"/);
    const src = /src="([^"]+)"/.exec(tag as string)?.[1] as string;
    assert.ok(existsSync(join(root, src)), src);
  }
  for (const file of ['banner.svg', 'gas-zones.svg']) {
    assert.ok(readFileSync(join(root, 'docs/assets', file)).length < 50_000, file);
  }
  assert.ok(readFileSync(join(root, 'docs/assets/verify-guarded.svg')).length < 2_000_000);
  for (const file of readdirSync(join(root, 'docs/assets')).filter((f) => f.endsWith('.svg'))) {
    const svg = read(`docs/assets/${file}`);
    // The two drawn by hand carry a title and a description; the recording's alt text is in the README.
    if (file !== 'verify-guarded.svg')
      assert.match(svg, /<title\b[\s\S]*<desc\b/, `${file} has no title and description`);
    assert.doesNotMatch(svg, /<script\b|<image\b|href="https?:/, `${file} loads something`);
  }
});

test('docs/assets lists every file in it', () => {
  const listed = read('docs/assets/README.md');
  for (const file of readdirSync(join(root, 'docs/assets')).filter((f) => f !== 'README.md')) {
    assert.ok(listed.includes(file), `docs/assets/README.md does not mention ${file}`);
  }
  assert.equal(
    relative(root, dirname(join(root, 'docs/assets/README.md'))),
    join('docs', 'assets'),
  );
});
