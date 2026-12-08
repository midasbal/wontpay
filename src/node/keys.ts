/**
 * The only module that touches a private key. A key goes from an env file into a closure that can
 * sign, and nowhere else: no message, return value or property carries it.
 */
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { Address, Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, sign } from 'viem/accounts';
import { InputError, RefusedError, type Signer } from '../core/index.ts';

export const DEFAULT_KEY_NAME = 'WONTPAY_PRIVATE_KEY';

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const LOOKS_LIKE_KEY = /^(0x)?[0-9a-fA-F]{40,}$/;

function variableName(name: string): string {
  if (VARIABLE.test(name) && !LOOKS_LIKE_KEY.test(name)) return name;
  // The value is not repeated: someone may have pasted the key itself.
  throw new InputError('Give the name of an env variable, never a key.');
}

export interface KeyOptions {
  /** Told when something could not be checked. Default: a line on standard error. */
  notice?: (line: string) => void;
}

/** Windows does not report who can read a file, so there is nothing to check or to refuse. */
const reportsPermissions = () => process.platform !== 'win32';

function sayUnchecked(paths: readonly string[], options: KeyOptions): void {
  const notice = options.notice ?? ((line: string) => void process.stderr.write(`${line}\n`));
  notice(
    `Note: file permissions cannot be checked on this system, so wontpay does not know who else can read ${paths.join(' and ')}.`,
  );
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'unknown error';

/** Writes a new key to a new file readable only by its owner. Returns the address and nothing else. */
export function createKeyFile(
  path: string,
  name: string = DEFAULT_KEY_NAME,
  options: KeyOptions = {},
): Address {
  const variable = variableName(name);
  const key = generatePrivateKey();
  const { address } = privateKeyToAccount(key);
  const text = `# wontpay test key for ${address}. Testnet only. Never commit or share this file.\n${variable}=${key}\n`;
  try {
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
    chmodSync(path, 0o600);
  } catch (error) {
    throw new InputError(
      code(error) === 'EEXIST'
        ? `${path} already exists. It is not touched; choose another --key-file.`
        : `Cannot write ${path} (${code(error)}).`,
    );
  }
  if (!reportsPermissions()) sayUnchecked([path], options);
  return address;
}

/** Only the wanted variables are kept from a file. */
function readEnvFile(path: string, wanted: ReadonlySet<string>): Map<string, string> {
  let text: string;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new InputError(`${path} is not a file.`);
    if (reportsPermissions() && (stat.mode & 0o077) !== 0) {
      throw new RefusedError(
        `${path} is readable by others (mode ${(stat.mode & 0o777).toString(8)}). Run: chmod 600 ${path}`,
      );
    }
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof InputError || error instanceof RefusedError) throw error;
    throw new InputError(`Cannot read ${path} (${code(error)}).`);
  }
  const found = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(["']?)(.*?)\2\s*$/.exec(line);
    if (match?.[1] && wanted.has(match[1])) found.set(match[1], match[3] ?? '');
  }
  return found;
}

function signerFor(key: Hex): Signer {
  const { address } = privateKeyToAccount(key);
  return {
    address,
    async signHash(hash) {
      const signature = await sign({ hash, privateKey: key });
      return {
        r: BigInt(signature.r),
        s: BigInt(signature.s),
        yParity: signature.yParity === 1 ? 1 : 0,
      };
    },
  };
}

/** `mapping`: account name to env variable name. */
export function envSigners(
  files: readonly string[],
  mapping: Readonly<Record<string, string>>,
  options: KeyOptions = {},
): Record<string, Signer> {
  const wanted = new Set(Object.values(mapping).map(variableName));
  const found = new Map<string, { value: string; file: string }>();
  for (const file of files) {
    for (const [name, value] of readEnvFile(file, wanted)) {
      if (found.has(name)) {
        throw new InputError(`${name} is set in both ${found.get(name)?.file} and ${file}.`);
      }
      found.set(name, { value, file });
    }
  }
  if (!reportsPermissions()) sayUnchecked(files, options);
  return Object.fromEntries(
    Object.entries(mapping).map(([account, name]) => {
      const entry = found.get(name);
      if (!entry) throw new InputError(`${name} is not set in ${files.join(' or ')}.`);
      const hex = entry.value.startsWith('0x') ? entry.value : `0x${entry.value}`;
      const bad = new InputError(`${name} in ${entry.file} is not a private key.`);
      if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw bad;
      try {
        return [account, signerFor(hex as Hex)];
      } catch {
        // Library errors can quote their input.
        throw bad;
      }
    }),
  );
}
