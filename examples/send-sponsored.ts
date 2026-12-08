/**
 * One sponsored transaction: ask what the node predicts, send only a success that the sponsor pays
 * for, then read from the chain who paid. A prediction is not a promise: state can change before
 * the transaction is included. See docs/PREFLIGHT.md.
 *
 *   npm run build
 *   node examples/send-sponsored.ts --key-file .env [--key VARIABLE] [--gas 100000] [--sponsor 0x..]
 *
 * The key is a testnet key in a file only you can read (`wontpay key new` writes one). The endpoint
 * is WONTPAY_RPC_URL, or the public Pharos Atlantic RPC.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  ATLANTIC,
  createRpc,
  explain,
  formatAmount,
  preflight,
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
const rpc = createRpc(url ? { url } : {});
const { sender } = envSigners([values['key-file']], { sender: values.key });
if (!sender) throw new Error('no signer');

// 1. What does the node predict for this request, now? Put your contract and calldata here.
const predicted = await preflight(rpc, {
  from: sender.address,
  to: sender.address,
  data: '0x',
  gas: BigInt(values.gas),
  payer: values.sponsor as `0x${string}`,
});
console.log(`sender ${sender.address}, sponsor ${predicted.transaction.payer}`);
console.log(`gas limit ${predicted.transaction.gas}, block ${predicted.block.number}`);
console.log(`predicted: ${predicted.outcome}, paid by ${predicted.payer} (${predicted.method})`);
console.log(`  ${predicted.detail}`);
console.log(`  gas estimate with the sponsor: ${predicted.gasEstimate ?? 'not asked'}`);
console.log(`  quota reserved at most: ${formatAmount(predicted.reservation)}`);
for (const caveat of predicted.caveats) console.log(`  - ${caveat}`);

// 2. Anything but a success paid by the sponsor stops here, before anything is signed.
if (predicted.outcome !== 'success' || predicted.payer !== 'sponsor') {
  console.log('NOT SENT. Nothing was signed.');
  process.exit(1);
}

// 3. Sign exactly what was judged and send it once. Never resend: it may already be on its way.
const { raw, hash } = await signSponsoredTx(predicted.transaction, sender);
console.log(`sending ${hash}`);
const sent = await rpc.request('eth_sendRawTransaction', [raw]).catch((error: Error) => {
  console.log(`${error.message}. It may have been sent: do not resend.`);
  console.log(`look later with: wontpay explain ${hash}`);
  process.exit(3);
});
if ('error' in sent) {
  console.log(`the node did not accept it: ${sent.error.message}`);
  process.exit(1);
}
let receipt: unknown = null;
for (let tries = 0; tries < 30 && !receipt; tries += 1) {
  await sleep(2000);
  receipt = await rpc.result('eth_getTransactionReceipt', [hash]);
}
if (!receipt) {
  console.log(`no receipt yet. Do not resend; look later with: wontpay explain ${hash}`);
  process.exit(3);
}

// 4. Who paid, worked out from the chain, not from the prediction.
const story = await explain(rpc, hash);
console.log(`included in block ${story.block.number}: ${story.outcome}`);
console.log(summarize(story));
for (const caveat of story.caveats) console.log(`  - ${caveat}`);
if (story.outcome !== 'success' || story.paidBy !== 'sponsor') process.exitCode = 1;
