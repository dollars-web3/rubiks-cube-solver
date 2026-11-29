# rubiks-cube-solver — a two-phase 3×3 solver tuned for short solutions

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dollars-web3/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dollars-web3/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

`main.ts` is a self-contained Kociemba two-phase solver (Node 22, standard
library only). It reads `/input/<id>/cube.txt` facelet strings and writes
`/output/<id>/solution.txt` move sequences in HTM notation. On the kit's
practice set it solves all 10 cubes in **671,393 points** (16–21 moves,
≈14 s total), against ≈565,000 for the house baseline (cubejs at
maxLength 22, first solution, one view).

## How it works

- **Own cubie model.** Corner/edge permutation and orientation arrays with
  move tables built from the six basic turns; the facelet→cubie conversion
  follows the standard Kociemba facelet order. The model is cross-checked
  against the kit's own checker cube (single moves, random scrambles,
  coordinate transitions).
- **Generated tables.** Coordinate move tables (twist 2187, flip 2048,
  slice 495, corner/UD-edge/slice permutations) and BFS pruning tables
  (twist×slice, flip×slice, cperm×sliceperm, udperm×sliceperm) are built
  at startup in about a second — no data files.
- **Endpoint-first optimisation.** Instead of taking the first phase-1
  solution and optimising its phase 2 (the phase-2 lower bound can
  underestimate by 5+ moves, which makes plain IDA* thrash for millions of
  nodes), the solver enumerates *all* phase-1 solutions per length,
  deduplicates the resulting phase-2 states, tries them in order of
  increasing phase-2 lower bound, and caps each phase-2 attempt in nodes
  so a bad endpoint can never eat the budget.
- **Six views.** The search runs on the cube as-is, on two whole-cube
  rotations, and on the inverse of each, mapping solutions back to the
  original orientation; the shortest result wins.
- **Deterministic by construction.** All limits are node counts, never
  wall-clock reads, so two runs on the same input are byte-identical.

## Layout

- `main.ts` — the whole solver and driver.
- `LICENSE` — MIT.
