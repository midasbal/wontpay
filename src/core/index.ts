// Public library surface. Browser safe: no Node imports (see tsconfig.json in this folder).

export {
  type AdmissionCheck,
  admissionChecks,
  type CheckName,
  type WaterLevel,
} from './admission/checks.ts';
export { type AccountState, readAccount, readVault, type VaultState } from './admission/state.ts';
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
  RateLimitError,
  RefusedError,
  RpcError,
  WontpayError,
} from './errors.ts';
export { type PackContent, type PackFiles, packFiles } from './evidence/pack.ts';
export { canonical, commitmentHash } from './evidence/plain.ts';
export { type BlockGroup, blockGroups } from './evidence/together.ts';
export type {
  CommitmentRecord,
  Observation,
  PackIndex,
  PackStep,
  Plan,
  PlanStep,
  Prediction,
} from './evidence/types.ts';
export { type VerifiedStep, type VerifyReport, verify } from './evidence/verify.ts';
export {
  type ExplainOptions,
  type Explanation,
  explain,
  explainLoaded,
  formatAmount,
  formatRounded,
  formatRoundedUp,
  summarize,
} from './explain.ts';
export {
  blockText,
  type ChainView as GuardChainView,
  checkGuardLedger,
  createGuard,
  type DecideInputs as GuardInputs,
  type Decision as GuardDecision,
  decide as decideGuard,
  decidedFields as guardDecidedFields,
  decidedFieldsOf as guardDecidedFieldsOf,
  type EntryState as GuardEntryState,
  emptyGuardLedger,
  GUARD_DEFAULTS,
  type Guard,
  type GuardEntry,
  type GuardFile,
  type GuardLedger,
  type GuardLedgerState,
  type GuardOptions,
  type GuardRecord,
  type GuardRequest,
  guardStatus,
  guardWording,
  type HoldReason as GuardHoldReason,
  IN_FLIGHT as GUARD_IN_FLIGHT,
  inFlightOf as guardInFlightOf,
  inputsOf as guardInputsOf,
  memoryGuardLedger,
  NOT_SEEN as GUARD_NOT_SEEN,
  type RecoverReport as GuardRecoverReport,
  type RefuseReason as GuardRefuseReason,
  recordOf as guardRecordOf,
  type SettleReport as GuardSettleReport,
  type Signed as GuardSigned,
  type SubmitResult as GuardSubmitResult,
  settleEntry,
  type WaitOptions as GuardWaitOptions,
  WORST_ORDER as GUARD_WORST_ORDER,
  type WordingFacts as GuardWordingFacts,
} from './guard/index.ts';
export {
  type Admission,
  admissionOf,
  admissionProbe,
  type ProbeRequest as AdmissionProbeRequest,
} from './monitor/admission.ts';
export {
  type Baseline,
  baselineText,
  compareBaseline,
  type Drift,
  parseBaseline,
  showPin,
} from './monitor/baseline.ts';
export {
  type Excluded,
  type Forecast,
  type ForecastInput,
  forecast,
  MINIMUM_CLEAN_WINDOWS,
  SHARED_SLOPE,
  spanText,
  WINDOW_BLOCKS,
  type WindowRead,
} from './monitor/forecast.ts';
export {
  declaredView,
  KNOWN_GETTERS,
  type KnownGetter,
  readView,
  showRaw,
} from './monitor/known.ts';
export { jsonLines, windowLines } from './monitor/lines.ts';
export {
  type BaselineResult,
  baselineOf,
  type CheckStatus,
  DEFAULT_MAX_REQUESTS,
  declaredQuota,
  MONITOR_EXIT,
  type MonitorAccount,
  type MonitorCheckName,
  type MonitorCheckResult,
  type MonitorOptions,
  type MonitorPlan,
  type MonitorReport,
  type MonitorSize,
  monitor,
  planRun,
  readPins,
  reservationOf,
  runway,
} from './monitor/monitor.ts';
export { QUOTA_RESERVED, type SponsorEvents } from './monitor/series.ts';
export {
  monitorWindow,
  parseWindow,
  planWindow,
  type WindowOptions,
  type WindowReport,
} from './monitor/window.ts';
export { type Classification, classify } from './outcome/classify.ts';
export type { BlockTx, Outcome, Payer } from './outcome/types.ts';
export { checkVault, type VaultCheck } from './outcome/vault.ts';
export {
  type Preflight,
  type PreflightOptions,
  type PreflightRequest,
  preflight,
} from './preflight.ts';
export {
  type Boundary,
  type FieldName,
  type ProbeLine,
  type ProbeOptions,
  type ProbeReport,
  probe,
} from './probe/probe.ts';
export { type StepCost, stepCost } from './prove/plan.ts';
export {
  type CapRow,
  type DryRun,
  type DryRunOptions,
  dryRun,
  type PlanSummary,
  type ProveOptions,
  type ProveResult,
  prove,
  resume,
  spendCapRows,
} from './prove/prove.ts';
export { spent } from './prove/run.ts';
export type { Ledger, LedgerState, ProveEvent, RunOptions, Stop } from './prove/types.ts';
export { type CallResult, readCall } from './rpc/call.ts';
export { createRpc, type Rpc, type RpcOptions } from './rpc/rpc.ts';
export {
  checkHistory,
  requireSelfTest,
  type SelfTestCheck,
  type SelfTestOptions,
  type SelfTestReport,
  selfTest,
} from './rpc/self-test.ts';
export {
  type DescribeOptions,
  describeSendError,
  type FundingCause,
  gasPriceCause,
  type ListedAfter,
  lookupNodeError,
  MEANING_NOTE,
  meaningNote,
  NODE_ERRORS,
  type NodeError,
  nodeErrorOf,
  parseNodeError,
  type Seen,
  type SendErrorKind,
  type SendErrorStory,
  waterLevelCause,
  withdrawalCause,
} from './rpc/send-error.ts';
export { httpTransport, type RpcResponse, type Transport } from './rpc/transport.ts';
export { type Overlay, overlayRpc } from './setup/overlay.ts';
export { checkShape, runSetup, type SetupInput, type SetupResult } from './setup/run.ts';
export type {
  ArgValue,
  OverlayReport,
  PolicyArtifact,
  PolicySpec,
  StorageLayout,
} from './setup/types.ts';
export { type Authorization, directWillPay, type SimRequest } from './simulate/calls.ts';
export { type GasCause, type GasFinding, intrinsicGas } from './simulate/gas.ts';
export { type Judgement, judge } from './simulate/judge.ts';
export { type Replay, type ReplayLine, replay } from './simulate/replay.ts';
export { FEE_HEADROOM, type FeeAdvice, feeRule } from './size/fee.ts';
export { type Gain, type GainReading, readGain } from './size/gain.ts';
export { type ConditionReading, MARGIN_FLOOR, type Margin, marginRule } from './size/margin.ts';
export {
  type SizingOptions,
  type SizingReport,
  type SizingRequest,
  type SizingStatus,
  sizeGas,
} from './size/size.ts';
export { parseAmount } from './suite/amount.ts';
export {
  type CheckMethod,
  type CheckOptions,
  type CheckReport,
  check,
  OVERLAY_LABEL,
  type StepReport,
} from './suite/check.ts';
export { type ParseOptions, parseSuite } from './suite/parse.ts';
export { KIT_DECISIONS, type SponsorPreview } from './suite/preview.ts';
export { type Snapshot, snapshot } from './suite/snapshot.ts';
export type {
  ClaimedRequest,
  Fee,
  QuotaExpectation,
  QuotaView,
  Suite,
  SuiteStep,
} from './suite/types.ts';
export { type Signature, type Signer, signPlainTx, signSponsoredTx } from './tx/signer.ts';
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
export {
  type AppError,
  type Cause,
  type CauseKind,
  causeCode,
  decodeAppError,
  type EarlierInBlock,
  KNOWN_ERRORS,
  type Why,
  type WhyOptions,
  why,
} from './why.ts';
