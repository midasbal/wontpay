#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { run } from './run.ts';

/** The first line of standard input, or nothing if it closes first. */
const ask = () =>
  new Promise<string>((resolve) => {
    const lines = createInterface({ input: process.stdin });
    lines.once('close', () => resolve(''));
    lines.once('line', (line) => {
      resolve(line);
      lines.close();
    });
  });

process.exitCode = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  env: process.env,
  color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR,
  ask,
});
