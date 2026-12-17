# Images in the README

| File | What it is | How it was made |
|---|---|---|
| [`banner.svg`](banner.svg) | the banner: the name, the tagline and the four stages of a request | written by hand; system fonts only, no images, no scripts |
| [`gas-zones.svg`](gas-zones.svg) | what a gas limit does to `run(1)` on ChallengeSponsor | `node docs/assets/make-gas-zones.mjs docs/assets/gas-zones.svg` reads the numbers from [`size-before-08.json`](../../evidence/challenge/size-before-08.json) and the sizing packs and stops if they disagree |
| [`verify-guarded.svg`](verify-guarded.svg) | a recording of `verify` on the guarded race pack | rendered from [`verify-guarded.cast`](verify-guarded.cast) |
| [`verify-guarded.cast`](verify-guarded.cast) | the recording itself, asciicast v2, 166 columns | [`record-verify.py`](record-verify.py) |

## The recording

It is a real run of `node dist/cli/main.js verify evidence/rehearsal/faucet-race-guarded` against the public endpoint: no key, nothing sent, about 40 read requests. The command line is typed with simulated keystrokes. The output and its timing are the run's own, with two changes that the script makes and states: a wait for the node longer than 8 seconds is shortened to 8 seconds (the run took 20.4 s, the recording is 17 s), and the last screen is held for 5 seconds.

The terminal is 166 columns wide because the command's table and its sentences are written without wrapping. A narrower terminal wraps them.

To record it again, after `npm run build`:

```
python3 docs/assets/record-verify.py docs/assets/verify-guarded.cast
npx svg-term-cli --in docs/assets/verify-guarded.cast --out docs/assets/verify-guarded.svg --window --width 168 --height 22 --padding 14
```

`svg-term-cli` 2.1.1 made the file here. It is not a dependency of this package. The timestamp in the header of a new cast differs from the one here; the SVG rendered from the shipped cast is byte for byte the shipped SVG. `python3 docs/assets/record-verify.py --shorten full.cast short.cast` applies only the shortening to a recording you made some other way.
