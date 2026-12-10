/**
 * One sponsored transaction: ask what the node predicts, send only a success that the sponsor pays
 * for, then read from the chain who paid. A prediction is not a promise: state can change before
 * the transaction is included. See docs/PREFLIGHT.md.
 *
 *   npm run build
 *   node examples/send-sponsored.ts --key-file .env [--key VARIABLE] [--gas 100000] [--sponsor 0x..]
 *
 * The key is a testnet key in a file only you can read (`node dist/cli/main.js key new` writes one). The endpoint
 * is WONTPAY_RPC_URL, or the public Pharos Atlantic RPC.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  ATLANTIC,
  createRpc,
  describeSendError,
  explain,
  formatAmount,
  preflight,
  type Signer,
  signSponsoredTx,
  summarize,
} from 'wontpay';
import { DEFAULT_KEY_NAME, envSigners } from 'wontpay/node';

const { values } = parseArgs({
  options: {
    'key-file': { type: 'string', default: '.env' },
    key: { type: 'string', default: DEFAULT_KEY_NAME },
    gas: { type: 'string', default: '100000' },
    sponsor: { type: 'string', default: ATLANTIC.faucetSponsor },
  },
});
const url = process.env.WONTPAY_RPC_URL;
const rpc = createRpc({
  ...(url ? { url } : {}),
  onWait: (_ms, why) => console.error(why),
});
const { sender } = envSigners([values['key-file']], { sender: values.key });
if (!sender) throw new Error('no signer');

async function run(signer: Signer): Promise<number> {
  // 1. What does the node predict for this request, now? Put your contract and calldata here.
  const predicted = await preflight(rpc, {
    from: signer.address,
    to: signer.address,
    data: '0x',
    gas: BigInt(values.gas),
    payer: values.sponsor as `0x${string}`,
  });
  console.log(`sender ${signer.address}, sponsor ${predicted.transaction.payer}`);
  console.log(`gas limit ${predicted.transaction.gas}, block ${predicted.block.number}`);
  console.log(`predicted: ${predicted.outcome}, paid by ${predicted.payer} (${predicted.method})`);
  console.log(`  ${predicted.detail}`);
  console.log(`  gas estimate with the sponsor: ${predicted.gasEstimate ?? 'not asked'}`);
  console.log(`  quota reserved at most: ${formatAmount(predicted.reservation)}`);
  for (const caveat of predicted.caveats) {
    if (caveat !== predicted.gasFinding?.summary) console.log(`  - ${caveat}`);
  }

  // 2. Anything but a success paid by the sponsor stops here, before anything is signed. Two
  //    causes are named, because the fix is in the request: the gas limit, and a call that reverts.
  const finding = predicted.gasFinding;
  if (finding) {
    console.log(`gas limit problem (${finding.cause}): ${finding.summary}`);
    console.log('NOT SENT. Nothing was signed.');
    if (finding.suggestedGas !== null) {
      console.log(
        `Suggested gas limit: ${finding.suggestedGas}. Run it again with --gas ${finding.suggestedGas}.`,
      );
    }
    return 1;
  }
  if (predicted.outcome === 'app-revert') {
    console.log('The sponsor approves, but the call reverts: it would be included, the sponsor');
    console.log('charged and the quota used anyway. Fix the call first.');
    console.log('NOT SENT. Nothing was signed.');
    return 1;
  }
  if (predicted.outcome !== 'success' || predicted.payer !== 'sponsor') {
    console.log('NOT SENT. Nothing was signed.');
    return 1;
  }

  // 3. Sign exactly what was judged and send it once. Never resend: it may already be on its way.
  const { raw, hash } = await signSponsoredTx(predicted.transaction, signer);
  console.log(`sending ${hash}`);
  const sent = await rpc.request('eth_sendRawTransaction', [raw]).catch((error: Error) => error);
  const refusal = sent instanceof Error ? sent : 'error' in sent ? sent.error : null;
  if (refusal) {
    // Whatever the node said, say what it means and look the hash up: a node can answer a send with
    // an error and still list the transaction as pending, which can hold this account's nonce.
    const story = await describeSendError(rpc, refusal, {
      hash,
      sponsor: predicted.transaction.payer,
      maxFeePerGas: predicted.transaction.maxFeePerGas,
    });
    console.log(`the node said: ${story.message}`);
    console.log(story.summary);
    if (story.fix) console.log(`to change it: ${story.fix}`);
    if (story.whoPays === 'unknown') {
      console.log(`do not resend. Look later with: node dist/cli/main.js explain ${hash}`);
      return 3;
    }
    return 1;
  }
  let receipt: unknown = null;
  for (let tries = 0; tries < 30 && !receipt; tries += 1) {
    await sleep(2000);
    receipt = await rpc.result('eth_getTransactionReceipt', [hash]);
  }
  if (!receipt) {
    console.log(
      `no receipt yet. Do not resend; look later with: node dist/cli/main.js explain ${hash}`,
    );
    return 3;
  }

  // 4. Who paid, worked out from the chain, not from the prediction.
  const story = await explain(rpc, hash);
  console.log(`included in block ${story.block.number}: ${story.outcome}`);
  console.log(summarize(story));
  for (const caveat of story.caveats) console.log(`  - ${caveat}`);
  return story.outcome === 'success' && story.paidBy === 'sponsor' ? 0 : 1;
}

process.exitCode = await run(sender);
