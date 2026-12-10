/** Turns what the simulation calls answered into one outcome. Never guesses. */
import type { Outcome } from '../outcome/types.ts';
import { type CallResult, ranOutOfGas } from '../rpc/call.ts';
import type { Authorization } from './calls.ts';

export interface Evidence {
  /** The node's sponsored simulation. */
  sponsored: CallResult;
  body: CallResult;
  /** `willPay` asked directly, or null when it was not asked. */
  direct: Authorization | null;
  /** The node's form cannot express this request's context, so the direct answer rules. */
  directDecides: boolean;
  /**
   * Only with `directDecides`: the node's simulation that shows willPay the request's own fee
   * fields. The direct answer says whether the policy approves; this one says whether the request
   * fits in its gas limit, which a direct call (given generous gas) does not test. Absent when the
   * node's simulation cannot be used at this block.
   */
  fit?: CallResult;
}

export interface Judgement {
  outcome: Outcome;
  detail: string;
  by: 'sponsored' | 'direct';
}

/**
 * The node answers "out of gas" for a request whose willPay it let through, where a willPay that
 * fails comes back as a revert (observed on ChallengeSponsor and FaucetSponsor, 2026-12-10). By the
 * specification the transaction is then included with status 0 and the sponsor is charged. That
 * part was seen on chain once, on the ChallengeSponsor: evidence pack 08c (34,265 gas, status 0, the
 * sponsor paid, the quota used). For another sponsor it stays the node's reading.
 */
const CALL_OUT_OF_GAS =
  "willPay approves, and the node answers that the call runs out of gas at this limit: the transaction would be included with status 0, the sponsor charged and the quota used (predicted from the node's answer)";

const sponsored = (outcome: Outcome, detail: string): Judgement => ({
  outcome,
  detail,
  by: 'sponsored',
});
const direct = (outcome: Outcome, detail: string): Judgement => ({ outcome, detail, by: 'direct' });

function afterApproval(body: CallResult): Judgement {
  if (body.kind === 'ok') {
    return direct('success', 'willPay approves when asked directly, and the call succeeds');
  }
  if (body.kind === 'revert') {
    return direct('app-revert', 'willPay approves when asked directly, and the call alone reverts');
  }
  return direct('undetermined', 'willPay approves, but the call alone cannot be judged');
}

/**
 * The policy approves (asked directly, with ample gas). Whether the request also fits in its gas
 * limit is read from the node's simulation with the request's own fee fields.
 */
function afterDirectApproval(body: CallResult, fit: CallResult | undefined): Judgement {
  if (fit === undefined || (fit.kind !== 'ok' && fit.kind !== 'revert' && fit.kind !== 'unknown')) {
    return afterApproval(body);
  }
  if (fit.kind === 'ok') {
    return direct(
      'success',
      'willPay approves when asked directly, and the node simulates the request to success',
    );
  }
  if (ranOutOfGas(fit)) return direct('call-out-of-gas', CALL_OUT_OF_GAS);
  if (fit.kind === 'unknown') {
    return direct(
      'undetermined',
      `willPay approves when asked directly; the node's simulation of the request answers: ${fit.message}`,
    );
  }
  if (body.kind === 'ok') {
    return direct(
      'refused',
      'willPay approves with ample gas, yet the request reverts at this limit while the call alone succeeds: willPay runs out of gas',
    );
  }
  // Both revert. A willPay that runs out of gas comes back empty; an app revert carries its error.
  if (fit.data === '0x') {
    return direct(
      'undetermined',
      'willPay approves, but the request and the call alone both revert without a reason: a willPay out of gas and an app revert look the same',
    );
  }
  return afterApproval(body);
}

export function judge({
  sponsored: got,
  body,
  direct: asked,
  directDecides,
  fit,
}: Evidence): Judgement {
  if (got.kind === 'rejected') return sponsored('rejected', got.reason);
  const known = asked === 'unknown' ? null : asked;

  if (directDecides) {
    if (known === null) {
      return direct('undetermined', 'this request needs a direct willPay check, which failed');
    }
    return known === 'refused'
      ? direct('refused', 'willPay refuses when asked directly')
      : afterDirectApproval(body, fit);
  }

  if (ranOutOfGas(got) && known !== 'refused') return sponsored('call-out-of-gas', CALL_OUT_OF_GAS);
  if (got.kind === 'unknown') return sponsored('undetermined', got.message);
  if (got.kind === 'ok') {
    return known === 'refused'
      ? direct('undetermined', 'the node approves but willPay refuses when asked directly')
      : sponsored('success', 'approved, and the call succeeds');
  }

  if (known === 'refused') {
    return body.kind === 'ok'
      ? sponsored('refused', 'reverts, while the call alone succeeds')
      : direct('refused', 'willPay refuses when asked directly');
  }
  if (known === 'approved') {
    return body.kind === 'ok'
      ? direct(
          'undetermined',
          'willPay approves and the call succeeds alone, yet together they revert: too little gas?',
        )
      : afterApproval(body);
  }
  return body.kind === 'ok'
    ? sponsored('refused', 'reverts, while the call alone succeeds')
    : sponsored(
        'undetermined',
        'reverts, but so does the call alone: refusal and app revert look the same',
      );
}
