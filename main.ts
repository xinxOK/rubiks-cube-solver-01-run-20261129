// Rubik's Cube solver — Kociemba two-phase algorithm, original implementation.
//
// Solves each 3x3x3 cube in a set (10 instances, 16-18 move scrambles) as short as
// possible in the half-turn metric, within one deterministic node budget for the
// whole set. No clock, no randomness, no network, no files outside the repository:
// two runs on the same input write the same bytes.
//
// Method:
//  * Cubie model (corners + edges) with the 18 face turns.
//  * Kociemba coordinates (twist 2187, flip 2048, slice 495, FRtoBR 11880,
//    URFtoDLF 20160, URtoDF 20160, URtoUL/UBtoDF 1320) with move tables and
//    pruning tables generated once at startup by breadth-first search.
//  * Two-phase search: phase 1 reaches the subgroup <U,D,R2,F2,L2,B2> by
//    iterative deepening over the phase-1 depth; for every phase-1 prefix,
//    phase 2 finishes inside the subgroup. The search keeps improving the
//    best solution until its node budget is spent, so the answer is the
//    shortest solution the budget found, never just the first one.
//  * Diversity: every cube is also solved upside-down in all 24 whole-cube
//    orientations and as its inverse cube; the shortest solution wins.
//    Orientations and inverses explore different two-phase decompositions
//    of the same cube, which is worth about a move on average.
//  * The whole run is budgeted by search nodes, not by the wall clock, so
//    the output is identical on every execution.
//
// The two-phase algorithm is Herbert Kociemba's; this code is an original
// implementation written for this entry (see NOTICE).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cubie model

export const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

// The six quarter turns as cubie permutations + orientation deltas.
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) { const from = m.cp[to]; cp[to] = this.cp[from]; co[to] = (this.co[from] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) { const from = m.ep[to]; ep[to] = this.ep[from]; eo[to] = (this.eo[from] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  // Move number m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // Inverse cube: the cube that undoes this one.
  inverse() {
    const inv = new Cube();
    for (let i = 0; i < 8; i++) { inv.cp[this.cp[i]] = i; inv.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { inv.ep[this.ep[i]] = i; inv.eo[this.ep[i]] = this.eo[i]; }
    return inv;
  }
}

const faceIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [faceIdx('U', 9), faceIdx('R', 1), faceIdx('F', 3)], [faceIdx('U', 7), faceIdx('F', 1), faceIdx('L', 3)],
  [faceIdx('U', 1), faceIdx('L', 1), faceIdx('B', 3)], [faceIdx('U', 3), faceIdx('B', 1), faceIdx('R', 3)],
  [faceIdx('D', 3), faceIdx('F', 9), faceIdx('R', 7)], [faceIdx('D', 1), faceIdx('L', 9), faceIdx('F', 7)],
  [faceIdx('D', 7), faceIdx('B', 9), faceIdx('L', 7)], [faceIdx('D', 9), faceIdx('R', 9), faceIdx('B', 7)],
];
const EDGE_FACELET = [
  [faceIdx('U', 6), faceIdx('R', 2)], [faceIdx('U', 8), faceIdx('F', 2)], [faceIdx('U', 4), faceIdx('L', 2)], [faceIdx('U', 2), faceIdx('B', 2)],
  [faceIdx('D', 6), faceIdx('R', 8)], [faceIdx('D', 2), faceIdx('F', 8)], [faceIdx('D', 4), faceIdx('L', 8)], [faceIdx('D', 8), faceIdx('B', 8)],
  [faceIdx('F', 6), faceIdx('R', 4)], [faceIdx('F', 4), faceIdx('L', 6)], [faceIdx('B', 6), faceIdx('L', 4)], [faceIdx('B', 4), faceIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = new Cube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Inverse of a move sequence: reverse order, invert each move (power p -> 2 - p).
const invertMoves = (moves) => moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3)));

// ------------------------------------------------------------------ coordinates

const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
// Binomial coefficients C[n][k] for 0 <= n, k <= 12.
const CNK = Array.from({ length: 13 }, () => new Array(13).fill(0));
for (let n = 0; n <= 12; n++) { CNK[n][0] = CNK[n][n] = 1; for (let k = 1; k < n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k]; }
const cnk = (n, k) => (n < k || k < 0 || n < 0 ? 0 : CNK[n][k]);

const rotateLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotateRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// A permutation coordinate: the positions (combination) and order (Lehmer code)
// of the cubies `start..end` among the corners (8) or the edges (12).
// `fromEnd` counts the combination from the far end (used for FRtoBR).
function permutationCoord(corners, start, end, fromEnd = false) {
  const nOur = end - start; // tracked cubies - 1
  const nB = factorial(nOur + 1); // permutations of the tracked cubies
  const nAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(nOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= nOur; i++) our[i] = i + start;
      let b = index % nB;
      let a = (index / nB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= nAll; i++) perm[i] = -1;
      for (let j = 1; j <= nOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(our, 0, j); k--; }
      }
      let x = nOur;
      if (fromEnd) {
        for (let j = 0; j <= nAll; j++) {
          const c = cnk(nAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[nOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = nAll; j >= 0; j--) {
          const c = cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= nOur; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = nAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(nAll - j, x + 1); our[nOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= nAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += cnk(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = nOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * nB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) { const ori = twist % 3; twist = (twist / 3) | 0; cube.co[i] = ori; parity += ori; }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) { const ori = flip % 2; flip = (flip / 2) | 0; cube.eo[i] = ori; parity += ori; }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permutationCoord(true, 0, 5),
  URtoUL: permutationCoord(false, 0, 2),
  UBtoDF: permutationCoord(false, 3, 5),
  URtoDF: permutationCoord(false, 0, 5),
  FRtoBR: permutationCoord(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ------------------------------------------------------------------ tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495; // slice positions of the FR..BR edges
const N_SLICE2 = 24; // their order inside the slice
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

// Corner parity after each of the 18 moves, from each starting parity.
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face f: no face twice running, opposite faces
// only in the order U D, R L, F B (last = 6 means "no previous move").
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) { cube[apply](BASIC[j]); table[i * 18 + j * 3 + k] = COORD[coord].get(cube); }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

// Breadth-first distances from the solved state, by queue (one pass).
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
    }
  }
  return table;
}

function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merge (URtoUL, UBtoDF) into URtoDF: -1 where the two halves overlap.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: (slice, twist) and (slice, flip) joint distances.
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: (slice order, corner/edge permutation, parity) distances.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ------------------------------------------------------------------ two-phase search

// The shortest solution of `cube` found within `maxLength` moves and `nodes`
// search nodes (counting phase-1 and phase-2 nodes alike). The search keeps
// going after its first solution for shorter ones until the budget is spent;
// it returns null when the budget runs out before any solution is found.
function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const twist = T.twist, flip = T.flip, frtobr = T.FRtoBR;
  const urftodlf = T.URFtoDLF, urtodf = T.URtoDF, urtoul = T.URtoUL, ubtodf = T.UBtoDF;
  const sliceFlip = T.sliceFlip, sliceTwist = T.sliceTwist;
  const prunCD = T.sliceURFtoDLFParity, prunED = T.sliceURtoDFParity, merge = T.merge;
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (fl, tw, sl) => {
    const a = sliceFlip[N_SLICE * fl + sl];
    const b = sliceTwist[N_SLICE * tw + sl];
    return a > b ? a : b;
  };
  const dist2 = (udf, udlf, fr, par) => {
    const a = prunED[(N_SLICE2 * udf + fr) * 2 + par];
    const b = prunCD[(N_SLICE2 * udlf + fr) * 2 + par];
    return a > b ? a : b;
  };

  function phase2(depth, togo, udf, udlf, fr, par, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(udf, udlf, fr, par) === 0;
    if (dist2(udf, udlf, fr, par) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodf[udf * 18 + m], urftodlf[udlf * 18 + m], frtobr[fr * 18 + m], PARITY_MOVE[par][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let udlf = urftodlf0;
    let fr = frtobr0;
    let par = parity0;
    let uul = urtoul0;
    let ubd = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      udlf = urftodlf[udlf * 18 + m];
      fr = frtobr[fr * 18 + m];
      par = PARITY_MOVE[par][m];
      uul = urtoul[uul * 18 + m];
      ubd = ubtodf[ubd * 18 + m];
    }
    const udf = merge[uul * 336 + ubd];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(udf, udlf, fr, par);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, udf, udlf, fr, par, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, fl, tw, sl, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (frtobr[sl * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ------------------------------------------------------------------ whole-cube rotations

// A sticker's 3D position and outward normal, derived from the facelet layout.
function stickerGeom(i) {
  const f = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (f) {
    case 0: return { pos: [c - 1, 1, r - 1], n: [0, 1, 0] };
    case 1: return { pos: [1, 1 - r, 1 - c], n: [1, 0, 0] };
    case 2: return { pos: [c - 1, 1 - r, 1], n: [0, 0, 1] };
    case 3: return { pos: [c - 1, -1, 1 - r], n: [0, -1, 0] };
    case 4: return { pos: [-1, 1 - r, c - 1], n: [-1, 0, 0] };
    default: return { pos: [1 - c, 1 - r, -1], n: [0, 0, -1] };
  }
}
function stickerIndex(face, pos) {
  let r, c;
  switch (face) {
    case 0: c = pos[0] + 1; r = pos[2] + 1; break;
    case 1: r = 1 - pos[1]; c = 1 - pos[2]; break;
    case 2: c = pos[0] + 1; r = 1 - pos[1]; break;
    case 3: c = pos[0] + 1; r = 1 - pos[2]; break;
    case 4: r = 1 - pos[1]; c = pos[2] + 1; break;
    default: c = 1 - pos[0]; r = 1 - pos[1]; break;
  }
  return face * 9 + r * 3 + c;
}
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const mulMat = (M, v) => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
const det3 = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
const normalIndex = (n) => NORMALS.findIndex((x) => x[0] === n[0] && x[1] === n[1] && x[2] === n[2]);
function allPerms(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i++) for (const rest of allPerms(arr.slice(0, i).concat(arr.slice(i + 1)))) out.push([arr[i], ...rest]);
  return out;
}

// The 24 orientations of the cube. Each carries:
//   perm:    newStickers[newIdx] = oldStickers[perm[newIdx]] (then relabelled),
//   relabel: the colour letter of original face f now sits on another face,
//   faceMap: a move on face g in the rotated frame is a move on face faceMap[g]
//            in the original frame (same power), and
//   identity: whether this is the do-nothing rotation.
function rotations() {
  const rots = [];
  for (const p of allPerms([0, 1, 2])) {
    for (const s0 of [1, -1]) for (const s1 of [1, -1]) for (const s2 of [1, -1]) {
      const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      M[0][p[0]] = s0; M[1][p[1]] = s1; M[2][p[2]] = s2;
      if (det3(M) !== 1) continue;
      const perm = new Array(54);
      for (let i = 0; i < 54; i++) {
        const g = stickerGeom(i);
        perm[stickerIndex(normalIndex(mulMat(M, g.n)), mulMat(M, g.pos))] = i;
      }
      const faceMap = new Array(6);
      const relabel = {};
      for (let f = 0; f < 6; f++) {
        const g = normalIndex(mulMat(M, NORMALS[f]));
        faceMap[g] = f;
        relabel[FACES[f]] = FACES[g];
      }
      const identity = perm.every((v, i) => v === i);
      rots.push({ perm, faceMap, relabel, identity });
    }
  }
  return rots;
}
function rotateFacelets(facelets, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = rot.relabel[facelets[rot.perm[i]]];
  return out.join('');
}
const mapMovesBack = (moves, rot) => moves.map((m) => rot.faceMap[(m / 3) | 0] * 3 + (m % 3));

// ------------------------------------------------------------------ driver

// Fixed node budgets: the whole run is deterministic — no clock, no randomness.
const NODES_FORWARD = 15000000;
const NODES_INVERSE = 15000000;
const NODES_ROTATION = 750000;
const ROTS = rotations();

function solveCube(facelets) {
  const cube = cubeFromFacelets(facelets);
  if (cube === null) return [];
  let best = null;
  const consider = (moves) => { if (moves && (best === null || moves.length < best.length)) best = moves; };
  let r = solve(cube, { maxLength: 22, nodes: NODES_FORWARD, first: false });
  consider(r.moves);
  const inv = cube.inverse();
  r = solve(inv, { maxLength: 22, nodes: NODES_INVERSE, first: false });
  if (r.moves) consider(invertMoves(r.moves));
  for (const rot of ROTS) {
    if (rot.identity) continue;
    const c2 = cubeFromFacelets(rotateFacelets(facelets, rot));
    if (c2 === null) continue;
    const rr = solve(c2, { maxLength: 22, nodes: NODES_ROTATION, first: false });
    if (rr.moves) consider(mapMovesBack(rr.moves, rot));
    const ri = solve(c2.inverse(), { maxLength: 22, nodes: NODES_ROTATION, first: false });
    if (ri.moves) consider(invertMoves(mapMovesBack(ri.moves, rot)));
  }
  if (best === null) {
    // Fallback: the first solution the search finds (always exists for a
    // legal cube); only reached if every budget above somehow found nothing.
    const fb = solve(cube, { maxLength: 22, first: true });
    best = fb.moves ?? [];
  }
  return best;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
