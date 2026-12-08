import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileDriver } from '../../scripts/solc.ts';
import { DRIVER_CODE } from '../../src/core/simulate/driver-code.ts';

test('the embedded sequence driver is what its source compiles to', () => {
  assert.equal(DRIVER_CODE, compileDriver());
});
