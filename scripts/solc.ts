import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const solc = createRequire(import.meta.url)('solc') as { compile(input: string): string };

interface Output {
  errors?: { severity: string; formattedMessage: string }[];
  contracts: Record<string, Record<string, { evm: { deployedBytecode: { object: string } } }>>;
}

export const DRIVERS = [
  {
    source: 'SequenceDriver.sol',
    contract: 'SequenceDriver',
    target: 'src/core/simulate/driver-code.ts',
    constant: 'DRIVER_CODE',
  },
  {
    source: 'SetupDriver.sol',
    contract: 'SetupDriver',
    target: 'src/core/setup/setup-driver-code.ts',
    constant: 'SETUP_DRIVER_CODE',
  },
] as const;

/** Runtime code of a driver. Fixed settings, no metadata hash: same input, same bytes. */
export function compileDriver(file: string, name: string): `0x${string}` {
  const source = readFileSync(join(import.meta.dirname, '..', 'contracts', file), 'utf8');
  const input = {
    language: 'Solidity',
    sources: { [file]: { content: source } },
    settings: {
      evmVersion: 'cancun',
      optimizer: { enabled: true, runs: 200 },
      metadata: { bytecodeHash: 'none' },
      viaIR: true,
      outputSelection: { '*': { '*': ['evm.deployedBytecode.object'] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input))) as Output;
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length > 0) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const contract = output.contracts[file]?.[name];
  if (!contract) throw new Error(`${name} was not compiled`);
  return `0x${contract.evm.deployedBytecode.object}`;
}
