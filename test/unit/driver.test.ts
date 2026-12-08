import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileDriver, DRIVERS } from '../../scripts/solc.ts';
import { SETUP_DRIVER_CODE } from '../../src/core/setup/setup-driver-code.ts';
import { DRIVER_CODE } from '../../src/core/simulate/driver-code.ts';

const embedded = { DRIVER_CODE, SETUP_DRIVER_CODE };

for (const { source, contract, constant } of DRIVERS) {
  test(`the embedded ${contract} is what its source compiles to`, () => {
    assert.equal(embedded[constant], compileDriver(source, contract));
  });
}
