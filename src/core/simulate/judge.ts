/** Turns what the simulation calls answered into one outcome. Never guesses. */
import type { Outcome } from '../outcome/types.ts';
import type { CallResult } from '../rpc/call.ts';
import type { Authorization } from './calls.ts';

export interface Evidence {
  /** The node's sponsored simulation. */
  sponsored: CallResult;
  body: CallResult;
  /** `willPay` asked directly, or null when it was not asked. */
  direct: Authorization | null;
  /** The node's form cannot express this request's context, so the direct answer rules. */
  directDecides: boolean;
}

export interface Judgement {
  outcome: Outcome;
  detail: string;
  by: 'sponsored' | 'direct';
}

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

export function judge({ sponsored: got, body, direct: asked, directDecides }: Evidence): Judgement {
  if (got.kind === 'rejected') return sponsored('rejected', got.reason);
  const known = asked === 'unknown' ? null : asked;

  if (directDecides) {
    if (known === null) {
      return direct('undetermined', 'this request needs a direct willPay check, which failed');
    }
    return known === 'refused'
      ? direct('refused', 'willPay refuses when asked directly')
      : afterApproval(body);
  }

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
