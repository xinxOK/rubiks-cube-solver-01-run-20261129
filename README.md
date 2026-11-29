# Rubik's Cube solver

A program that solves a set of 10 scrambled 3×3×3 cubes as short as possible
in the half-turn metric (U, U2, U' each count one move).

## How it works

Kociemba's two-phase algorithm, implemented from scratch in a single file
(`main.ts`, plain JavaScript, no dependencies, nothing installed):

- **Cubie model** — corners and edges with the 18 face turns; the input is a
  54-letter facelet string in Kociemba order (U, R, F, D, L, B).
- **Coordinates and tables** — twist (2,187), flip (2,048), slice (495),
  FRtoBR (11,880), URFtoDLF (20,160), URtoDF (20,160), URtoUL/UBtoDF (1,320),
  with move tables and pruning tables generated once at startup by
  breadth-first search.
- **Two-phase search** — phase 1 reaches the subgroup `<U, D, R2, F2, L2, B2>`
  by iterative deepening over the phase-1 depth; for every phase-1 prefix,
  phase 2 finishes inside the subgroup. The search keeps improving the best
  solution until its node budget is spent, so the answer is the shortest
  solution the budget found, not merely the first one.
- **Diversity** — every cube is also solved in all 24 whole-cube orientations
  and as its inverse cube; the shortest solution wins. Different orientations
  explore different two-phase decompositions of the same cube, which is worth
  about a move on average.
- **Deterministic** — the whole run is budgeted by search nodes, never by the
  wall clock, and uses no randomness, so two runs on the same input write the
  same bytes.

## Run

```
node main.ts
```

It reads `MAKEFUN_INPUT_DIR` (default `/input`) — one `cube.txt` per instance
under `<id>/` — and writes `<id>/solution.txt` (moves separated by spaces)
under `MAKEFUN_OUTPUT_DIR` (default `/output`), creating the directories.

Local run on the kit's practice set:

```
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Practice result

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 14 | 16 | 812.5 |
| i002 | 15 | 18 | 755.6 |
| i003 | 14 | 18 | 684.0 |
| i004 | 14 | 20 | 592.0 |
| i005 | 16 | 18 | 832.1 |
| i006 | 14 | 19 | 634.3 |
| i007 | 14 | 20 | 592.0 |
| i008 | 15 | 19 | 698.6 |
| i009 | 16 | 20 | 712.0 |
| i010 | 15 | 17 | 822.8 |

Total **713,591** (official two-phase 1.0.0 baseline: 564,967), in about 33 s
locally on one CPU, well inside the 60 s budget.

## License

MIT (see `LICENSE`). The two-phase algorithm is Herbert Kociemba's; this
implementation is original work written for this entry (see `NOTICE`).
