// Public library surface. Browser safe: no Node imports (see tsconfig.json in this folder).
export { ATLANTIC } from './chain.ts';
export {
  type Call,
  contextFromTransaction,
  type PaymentContext,
  sponsorAbi,
  willPayCalldata,
} from './context/payment-context.ts';
export {
  CannotJudgeError,
  CapabilityError,
  type ErrorKind,
  InputError,
  RpcError,
  WontpayError,
} from './errors.ts';
export {
  type ExplainOptions,
  type Explanation,
  explain,
  formatAmount,
  summarize,
} from './explain.ts';
export { type Classification, classify } from './outcome/classify.ts';
export type { BlockTx, Outcome, Payer } from './outcome/types.ts';
export { checkVault, type VaultCheck } from './outcome/vault.ts';
export { type CallResult, readCall } from './rpc/call.ts';
export { createRpc, type Rpc, type RpcOptions } from './rpc/rpc.ts';
export {
  requireSelfTest,
  type SelfTestOptions,
  type SelfTestReport,
  selfTest,
} from './rpc/self-test.ts';
export { httpTransport, type RpcResponse, type Transport } from './rpc/transport.ts';
export { type Replay, type ReplayLine, replay } from './simulate/replay.ts';
export {
  fromRpcTransaction,
  parseSponsoredTx,
  payerDigest,
  recoverEoaPayer,
  recoverSender,
  type SignedSponsoredTx,
  type SponsoredTx,
  senderDigest,
  serializeSponsoredTx,
  sponsoredTxHash,
} from './tx/sponsored.ts';
