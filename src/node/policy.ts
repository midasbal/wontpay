/**
 * Loads the contract a scenario names: a Solidity source, compiled here with the pinned solc, or a
 * build artifact. solc is only loaded when a source has to be compiled.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { InputError, type PolicyArtifact, type PolicySpec } from '../core/index.ts';
import { readText, slashed } from './files.ts';

type Json = Record<string, unknown>;

interface Compiled {
  abi?: PolicyArtifact['abi'];
  evm?: { bytecode?: { object?: string }; deployedBytecode?: { object?: string } };
  bytecode?: string | { object?: string };
  storageLayout?: PolicyArtifact['storageLayout'];
}

interface SolcOutput {
  errors?: { severity: string; formattedMessage: string }[];
  contracts?: Record<string, Record<string, Compiled>>;
}

/** An import resolved next to the source, or in a node_modules folder above it. */
function findImport(root: string, name: string): { contents: string } | { error: string } {
  const local = resolve(root, name);
  if (existsSync(local)) return { contents: readText(local) };
  for (let dir = root; ; dir = dirname(dir)) {
    const path = join(dir, 'node_modules', name);
    if (existsSync(path)) return { contents: readText(path) };
    if (dir === dirname(dir)) return { error: `${name} was not found` };
  }
}

/** Contracts of the file itself are listed under `path` as given. */
export function compileSource(path: string): SolcOutput {
  const solc = createRequire(import.meta.url)('solc') as {
    compile(input: string, options: object): string;
  };
  // The full path names the source, so that its relative imports resolve to real files.
  const file = slashed(resolve(path));
  const input = {
    language: 'Solidity',
    sources: { [file]: { content: readText(path) } },
    settings: {
      evmVersion: 'cancun',
      optimizer: { enabled: true, runs: 200 },
      // No source hash in the bytecode, so a changed comment does not change the code.
      metadata: { bytecodeHash: 'none' },
      outputSelection: {
        '*': {
          '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'storageLayout'],
        },
      },
    },
  };
  const root = dirname(file);
  const output = JSON.parse(
    solc.compile(JSON.stringify(input), { import: (name: string) => findImport(root, name) }),
  ) as SolcOutput;
  const errors = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length > 0) {
    throw new InputError(
      `${path} does not compile with solc 0.8.39 (use a build artifact if it needs other settings):\n${errors.map((e) => e.formattedMessage.trim()).join('\n')}`,
    );
  }
  const own = output.contracts?.[file];
  if (own && output.contracts && file !== path) {
    delete output.contracts[file];
    output.contracts[path] = own;
  }
  return output;
}

const hasWillPay = (contract: Compiled) =>
  contract.abi?.some((item) => item.type === 'function' && item.name === 'willPay') === true;

/** Picks the named contract, or the only one with a willPay. */
function choose(
  contracts: [string, Compiled][],
  wanted: string | null,
  where: string,
): [string, Compiled] {
  const matching = contracts.filter(([name, c]) =>
    wanted === null ? hasWillPay(c) && Boolean(c.evm?.bytecode?.object) : name === wanted,
  );
  if (matching.length === 1) return matching[0] as [string, Compiled];
  const names = matching.map(([name]) => name).join(', ');
  throw new InputError(
    matching.length === 0
      ? `${where} has no ${wanted === null ? 'contract with a willPay function' : `contract named ${wanted}`}.`
      : `${where} has several candidates (${names}): set policy.contract.`,
  );
}

function artifactOf(name: string, compiled: Compiled, where: string): PolicyArtifact {
  const bytecode =
    compiled.evm?.bytecode?.object ??
    (typeof compiled.bytecode === 'string' ? compiled.bytecode : compiled.bytecode?.object);
  if (!compiled.abi || !bytecode || bytecode === '0x') {
    throw new InputError(`${where}: ${name} has no abi and creation bytecode.`);
  }
  if (!compiled.storageLayout?.storage) {
    throw new InputError(
      `${where} has no storageLayout, which is needed to copy storage. Foundry: forge build --extra-output storageLayout, or extra_output = ["storageLayout"] in foundry.toml. Hardhat: add "storageLayout" to outputSelection and pass the build-info file.`,
    );
  }
  return {
    contract: name,
    abi: compiled.abi,
    creationCode: `0x${bytecode.replace(/^0x/, '')}`,
    storageLayout: compiled.storageLayout,
  };
}

function fromArtifact(path: string, wanted: string | null): PolicyArtifact {
  let json: Json;
  try {
    json = JSON.parse(readText(path)) as Json;
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`${path} is not JSON.`);
  }
  // Compiler output, as in a Hardhat build-info file.
  const output = (json.output ?? json) as SolcOutput;
  if (output.contracts) {
    const all = Object.values(output.contracts).flatMap((file) => Object.entries(file));
    const [name, compiled] = choose(all, wanted, path);
    return artifactOf(name, compiled, path);
  }
  // Hardhat names the contract; Foundry records it as the compilation target. The file name is
  // only a fallback: Foundry may add a compiler version or profile to it.
  const meta = json.metadata as { settings?: { compilationTarget?: Json } } | undefined;
  const target = Object.values(meta?.settings?.compilationTarget ?? {})[0] as string | undefined;
  const name = (json.contractName as string | undefined) ?? target ?? basename(path, '.json');
  if (wanted !== null && wanted !== name) {
    throw new InputError(`${path} holds ${name}, not ${wanted}.`);
  }
  return artifactOf(name, json as Compiled, path);
}

/** Paths in a scenario are relative to the scenario file. */
export function loadPolicy(spec: PolicySpec, scenarioPath: string): PolicyArtifact {
  const base = dirname(resolve(scenarioPath));
  if (spec.artifact !== null) return fromArtifact(resolve(base, spec.artifact), spec.contract);
  const path = resolve(base, String(spec.source));
  const output = compileSource(path);
  // Contracts of imported files are not candidates.
  const own = Object.entries(output.contracts?.[path] ?? {});
  const [name, compiled] = choose(own, spec.contract, String(spec.source));
  return artifactOf(name, compiled, String(spec.source));
}
