#!/usr/bin/env node
import { basename, relative, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { run } from './run.ts';

// One reader for the whole run: a second question must not lose lines that arrived with the first.
let reader: ReturnType<typeof createInterface> | undefined;
let lines: AsyncIterator<string> | undefined;

/** The next line of standard input, or nothing once it is closed. */
const ask = async () => {
  reader ??= createInterface({ input: process.stdin });
  lines ??= reader[Symbol.asyncIterator]();
  const next = await lines.next();
  return next.done ? '' : next.value;
};

/** `wontpay` when installed; otherwise the command that was typed, so a printed one can be pasted. */
function command(): string {
  const script = process.argv[1] ?? 'wontpay';
  if (basename(script) === 'wontpay') return 'wontpay';
  const path = relative(process.cwd(), script).split(sep).join('/');
  return path.includes(' ') ? `node "${path}"` : `node ${path}`;
}

/** Ctrl-C: say how to go on, then stop with the shell's code for it. */
function onInterrupt(say: () => string): () => void {
  const stop = () => {
    process.stderr.write(say());
    process.exit(130);
  };
  process.once('SIGINT', stop);
  return () => void process.off('SIGINT', stop);
}

process.exitCode = await run(process.argv.slice(2), {
  command: command(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  env: process.env,
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  ask,
  onInterrupt,
});
reader?.close();
