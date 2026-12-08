/**
 * `input`: the request is wrong. `cannot-judge`: no verdict is possible. `rpc`: the endpoint failed.
 * `refused`: wontpay will not send, to protect funds or quota.
 */
export type ErrorKind = 'input' | 'cannot-judge' | 'rpc' | 'refused';

export class WontpayError extends Error {
  readonly kind: ErrorKind;

  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
  }
}

export class InputError extends WontpayError {
  constructor(message: string) {
    super('input', message);
  }
}

export class CannotJudgeError extends WontpayError {
  constructor(message: string) {
    super('cannot-judge', message);
  }
}

export class RefusedError extends WontpayError {
  constructor(message: string) {
    super('refused', message);
  }
}

export class CapabilityError extends WontpayError {
  readonly method: string;

  constructor(method: string) {
    super('cannot-judge', `The endpoint does not offer ${method}.`);
    this.method = method;
  }
}

export class RpcError extends WontpayError {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super('rpc', message);
    this.retryable = retryable;
  }
}
