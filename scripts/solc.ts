import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const solc = createRequire(import.meta.url)('solc') as { compile(input: string): string };

interface Output {
  errors?: { severity: string; formattedMessage: string }[];
  contracts: Record<string, Record<string, { evm: { deployedBytecode: { object: string } } }>>;
}

/** Runtime code of the sequence driver. Fixed settings, no metadata hash: same input, same bytes. */
export function compileDriver(): `0x${string}` {
  const source = readFileSync(
    join(import.meta.dirname, '..', 'contracts', 'SequenceDriver.sol'),
    'utf8',
  );
  const input = {
    language: 'Solidity',
    sources: { 'SequenceDriver.sol': { content: source } },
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
  const contract = output.contracts['SequenceDriver.sol']?.SequenceDriver;
  if (!contract) throw new Error('SequenceDriver was not compiled');
  return `0x${contract.evm.deployedBytecode.object}`;
}
