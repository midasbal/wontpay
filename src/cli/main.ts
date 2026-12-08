#!/usr/bin/env node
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

process.exitCode = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  env: process.env,
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  ask,
});
reader?.close();
