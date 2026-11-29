// rubiks-cube-solver: a two-phase (Kociemba) solver with a min2phase-style
// optimiser on top. For every scrambled cube it first takes a quick greedy
// two-phase solution, then searches for the shortest two-phase solution of
// each of six views of the cube (three choices of the up/down axis, each
// normal and inverse) under a deterministic node budget, and answers with
// the best solution found. All budgeting is by node counts, never the
// clock, so two runs of the program write byte-identical output.
//
// Layout: cubie model and facelet conversion, Kociemba coordinates, move
// tables and pruning tables (all generated at start-up by breadth-first
// search from the solved cube), the phase-1 / phase-2 IDA* searches, the
// per-view optimiser, and the /input -> /output driver at the bottom.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR, numbered so (the task's own numbering).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Moves are numbered face * 3 + power, power 0 = clockwise quarter,
// 1 = half turn, 2 = counter-clockwise quarter. Faces: U R F D L B.
const MOVE_CUBES = [];
for (let face = 0; face < 6; face++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, BASIC[face]);
    MOVE_CUBES.push(cur);
  }
}
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
function applyMoves(cube, moves) {
  let c = cube;
  for (const m of moves) c = multiply(c, MOVE_CUBES[m]);
  return c;
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], face = (m / 3) | 0, p = m % 3;
    out.push(face * 3 + (p === 1 ? 1 : (2 - p + 3) % 3 === 0 ? 0 : 2 - p));
  }
  return out;
}

// ------------------------------------------------------- facelet conversion
const F = (face, n) => 9 * 'URFDLB'.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const sortedKey = (s) => s.split('').sort().join('');
const CORNER_BY_COLOR = new Map(CORNER_COLOR.map((c, i) => [sortedKey(c), i]));
const EDGE_BY_COLOR = new Map(EDGE_COLOR.map((c, i) => [sortedKey(c), i]));

function fromFacelets(str) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i].map((ix) => str[ix]);
    let ori = 0;
    for (let j = 0; j < 3; j++) if (fl[j] === 'U' || fl[j] === 'D') ori = j;
    cp[i] = CORNER_BY_COLOR.get(sortedKey(fl.join('')));
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i].map((ix) => str[ix]);
    ep[i] = EDGE_BY_COLOR.get(sortedKey(fl.join('')));
    if (fl[0] === 'U' || fl[0] === 'D') eo[i] = 0;
    else if (fl[1] === 'U' || fl[1] === 'D') eo[i] = 1;
    else eo[i] = fl[0] === 'F' || fl[0] === 'B' ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// Whole-cube rotations, used to point another axis up: each facelet gets a
// 3D position and outward normal (x to R, y to U, z to F), a rotation is a
// signed permutation matrix, and the rotated string is read back off the
// moved stickers. A solution found in the rotated frame maps back by the
// transpose rotation applied to each move's face normal (powers unchanged,
// a proper rotation preserves turning direction).
const FACE_NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACELET_POS = [];
for (let face = 0; face < 6; face++) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    if (face === 0) FACELET_POS.push([c - 1, 1, r - 1]);
    else if (face === 1) FACELET_POS.push([1, 1 - r, 1 - c]);
    else if (face === 2) FACELET_POS.push([c - 1, 1 - r, 1]);
    else if (face === 3) FACELET_POS.push([c - 1, -1, 1 - r]);
    else if (face === 4) FACELET_POS.push([-1, 1 - r, c - 1]);
    else FACELET_POS.push([1 - c, 1 - r, -1]);
  }
}
const FACELET_KEY = new Map();
FACELET_POS.forEach((p, i) => {
  const n = FACE_NORMALS[(i / 9) | 0];
  FACELET_KEY.set(p.join(',') + '|' + n.join(','), i);
});
function rotationPerm(M) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = FACELET_POS[i], n = FACE_NORMALS[(i / 9) | 0];
    const p2 = [0, 1, 2].map((r) => M[r][0] * p[0] + M[r][1] * p[1] + M[r][2] * p[2]);
    const n2 = [0, 1, 2].map((r) => M[r][0] * n[0] + M[r][1] * n[1] + M[r][2] * n[2]);
    perm[i] = FACELET_KEY.get(p2.join(',') + '|' + n2.join(','));
  }
  return perm;
}
function rotateFacelets(str, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = str[i];
  return out.join('');
}
function rotatedMoveMap(M) {
  // original face of a move whose rotated-frame face normal is n2
  const map = new Array(18);
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0, p = m % 3, n = FACE_NORMALS[face];
    const orig = [0, 1, 2].map((r) => M[0][r] * n[0] + M[1][r] * n[1] + M[2][r] * n[2]); // M^T n
    const of = FACE_NORMALS.findIndex((v) => v[0] === orig[0] && v[1] === orig[1] && v[2] === orig[2]);
    map[m] = of * 3 + p;
  }
  return map;
}
const ROT_X = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]; // F normal -> U
const ROT_Z = [[0, -1, 0], [1, 0, 0], [0, 0, 1]]; // R normal -> U
const ROTATIONS = [
  { perm: null, moveMap: null },
  { perm: rotationPerm(ROT_X), moveMap: rotatedMoveMap(ROT_X) },
  { perm: rotationPerm(ROT_Z), moveMap: rotatedMoveMap(ROT_Z) },
];

// ------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function rankPerm(a) {
  const n = a.length;
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    rank += cnt * FACT[n - 1 - i];
  }
  return rank;
}
function unrankPerm(rank, n) {
  const a = [], used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let d = (rank / FACT[n - 1 - i]) | 0;
    rank %= FACT[n - 1 - i];
    let v = -1;
    while (d >= 0) { v++; if (!used[v]) d--; }
    used[v] = true;
    a.push(v);
  }
  return a;
}
const twistOf = (c) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + c.co[i]; return t; };
const flipOf = (c) => { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i]; return f; };
function sliceOf(c) {
  let rank = 0, k = 1;
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  for (let i = 0; i < 4; i++) rank += binom(pos[i], i + 1);
  return rank;
}
const SLICE_SOLVED = 494;
function unrankSlice(rank) {
  const pos = [];
  let r = rank;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (binom(p + 1, k) <= r) p++;
    pos.push(p);
    r -= binom(p, k);
  }
  pos.reverse();
  const ep = new Array(12);
  let s = 8, o = 0;
  for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? s++ : o++;
  return ep;
}
function unrankTwist(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function unrankFlip(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f >>= 1; }
  eo[11] = sum % 2;
  return eo;
}
const ID_CUBE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// -------------------------------------------------------------- move tables
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const rep = { ...ID_CUBE, co: unrankTwist(t) };
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(multiply(rep, MOVE_CUBES[m]));
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const rep = { ...ID_CUBE, eo: unrankFlip(f) };
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipOf(multiply(rep, MOVE_CUBES[m]));
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const rep = { ...ID_CUBE, ep: unrankSlice(s) };
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(multiply(rep, MOVE_CUBES[m]));
  }
  return { twistMove, flipMove, sliceMove };
}
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2
function buildPhase2MoveTables() {
  const cpermMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const rep = { ...ID_CUBE, cp: unrankPerm(c, 8) };
    for (let k = 0; k < 10; k++) cpermMove[c * 10 + k] = rankPerm(multiply(rep, MOVE_CUBES[P2_MOVES[k]]).cp);
  }
  const udpermMove = new Uint16Array(40320 * 10);
  for (let u = 0; u < 40320; u++) {
    const ep = unrankPerm(u, 8).concat([8, 9, 10, 11]);
    const rep = { ...ID_CUBE, ep };
    for (let k = 0; k < 10; k++) udpermMove[u * 10 + k] = rankPerm(multiply(rep, MOVE_CUBES[P2_MOVES[k]]).ep.slice(0, 8));
  }
  const slicepermMove = new Uint16Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(unrankPerm(s, 4).map((v) => v + 8));
    const rep = { ...ID_CUBE, ep };
    for (let k = 0; k < 10; k++) {
      const ne = multiply(rep, MOVE_CUBES[P2_MOVES[k]]).ep;
      slicepermMove[s * 10 + k] = rankPerm(ne.slice(8).map((v) => v - 8));
    }
  }
  return { cpermMove, udpermMove, slicepermMove };
}

// ----------------------------------------------------------- pruning tables
function bfsPrune(size, start, neighbors) {
  const dist = new Int8Array(size).fill(-1);
  dist[start] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const ns of neighbors(s)) {
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}
function buildPruning(mt, p2) {
  const twistSlice = bfsPrune(2187 * 495, SLICE_SOLVED, (s) => {
    const t = (s / 495) | 0, sl = s % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(mt.twistMove[t * 18 + m] * 495 + mt.sliceMove[sl * 18 + m]);
    return out;
  });
  const flipSlice = bfsPrune(2048 * 495, SLICE_SOLVED, (s) => {
    const f = (s / 495) | 0, sl = s % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(mt.flipMove[f * 18 + m] * 495 + mt.sliceMove[sl * 18 + m]);
    return out;
  });
  const cpermSlice = bfsPrune(40320 * 24, 0, (s) => {
    const c = (s / 24) | 0, sp = s % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(p2.cpermMove[c * 10 + k] * 24 + p2.slicepermMove[sp * 10 + k]);
    return out;
  });
  const udpermSlice = bfsPrune(40320 * 24, 0, (s) => {
    const u = (s / 24) | 0, sp = s % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(p2.udpermMove[u * 10 + k] * 24 + p2.slicepermMove[sp * 10 + k]);
    return out;
  });
  return { twistSlice, flipSlice, cpermSlice, udpermSlice };
}

const MT = buildMoveTables();
const P2 = buildPhase2MoveTables();
const PRUN = buildPruning(MT, P2);

// ------------------------------------------------------------------ search
let nodes = 0;
let nodeLimit = Infinity;
let attemptLimit = Infinity;
const budgetOut = () => nodes > nodeLimit || nodes > attemptLimit;
const opp = (f) => (f + 3) % 6;
const p1Stack = [];
const p2Stack = [];

function enumPhase1(twist, flip, slice, depth, lastFace, cb) {
  if (budgetOut()) return true;
  nodes++;
  const h = Math.max(PRUN.twistSlice[twist * 495 + slice], PRUN.flipSlice[flip * 495 + slice]);
  if (h > depth) return false;
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) return cb();
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === opp(lastFace) && f < lastFace) continue;
    p1Stack.push(m);
    const stop = enumPhase1(MT.twistMove[twist * 18 + m], MT.flipMove[flip * 18 + m], MT.sliceMove[slice * 18 + m], depth - 1, f, cb);
    p1Stack.pop();
    if (stop) return true;
  }
  return false;
}
let p2Solution = null;
function searchPhase2(cperm, udperm, sliceperm, depth, lastFace) {
  if (budgetOut()) return false;
  nodes++;
  const h = Math.max(PRUN.cpermSlice[cperm * 24 + sliceperm], PRUN.udpermSlice[udperm * 24 + sliceperm]);
  if (h > depth) return false;
  if (depth === 0) {
    if (cperm === 0 && udperm === 0 && sliceperm === 0) { p2Solution = p2Stack.slice(); return true; }
    return false;
  }
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k], f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === opp(lastFace) && f < lastFace) continue;
    p2Stack.push(m);
    const found = searchPhase2(P2.cpermMove[cperm * 10 + k], P2.udpermMove[udperm * 10 + k], P2.slicepermMove[sliceperm * 10 + k], depth - 1, f);
    p2Stack.pop();
    if (found) return true;
  }
  return false;
}
function phase2Coords(cube) {
  return {
    cperm: rankPerm(cube.cp),
    udperm: rankPerm(cube.ep.slice(0, 8)),
    sliceperm: rankPerm(cube.ep.slice(8).map((v) => v - 8)),
  };
}
function phase2LowerBound(c2) {
  return Math.max(PRUN.cpermSlice[c2.cperm * 24 + c2.sliceperm], PRUN.udpermSlice[c2.udperm * 24 + c2.sliceperm]);
}
// Phase 2 with a hard node cap for this single attempt. The phase-2 lower
// bound can underestimate the true distance by several moves, and plain
// iterative deepening then burns millions of nodes re-searching depths
// that cannot succeed; capping each attempt and moving on to the next
// phase-1 endpoint is far cheaper overall. Returns the phase-2 moves when
// a solution strictly shorter than `limit` (total length) exists.
function phase2Capped(c2, limit, cap) {
  const lb2 = phase2LowerBound(c2);
  const prevLimit = attemptLimit;
  attemptLimit = Math.min(prevLimit, nodes + cap);
  try {
    for (let d2 = lb2; d2 < limit; d2++) {
      if (searchPhase2(c2.cperm, c2.udperm, c2.sliceperm, d2, -1)) return p2Solution;
      if (nodes > attemptLimit) return null;
    }
    return null;
  } finally {
    attemptLimit = prevLimit;
  }
}
// One view of the cube: for phase-1 lengths in increasing order, enumerate
// every phase-1 solution of that length, keep the distinct phase-2 states,
// try them in order of increasing phase-2 lower bound, and keep the
// shortest total found. `initBest` prunes everything from the start.
function solveView(cube, initBest, attemptCap) {
  const twist = twistOf(cube), flip = flipOf(cube), slice = sliceOf(cube);
  const lb1 = Math.max(PRUN.twistSlice[twist * 495 + slice], PRUN.flipSlice[flip * 495 + slice]);
  let best = initBest, bestSol = null;
  const seen = new Set();
  for (let d1 = lb1; d1 <= 12 && d1 + 1 < best; d1++) {
    seen.clear();
    const endpoints = [];
    enumPhase1(twist, flip, slice, d1, -1, () => {
      const c2 = phase2Coords(applyMoves(cube, p1Stack));
      const key = (c2.cperm * 40320 + c2.udperm) * 24 + c2.sliceperm;
      if (seen.has(key)) return false;
      seen.add(key);
      const lb2 = phase2LowerBound(c2);
      if (d1 + lb2 < best) endpoints.push({ moves1: p1Stack.slice(), c2, lb2 });
      return false;
    });
    if (budgetOut()) break;
    endpoints.sort((a, b) => a.lb2 - b.lb2);
    for (const ep of endpoints) {
      if (d1 + ep.lb2 >= best) break;
      const sol2 = phase2Capped(ep.c2, best - d1, attemptCap);
      if (sol2) {
        best = d1 + sol2.length;
        bestSol = ep.moves1.concat(sol2);
        if (best <= d1 + ep.lb2 + 0) break; // cannot improve at this d1 any more
      }
      if (budgetOut()) break;
    }
  }
  return bestSol;
}

const NODE_BUDGET_PER_CUBE = 32000000;
function solveCube(facelets) {
  const cube = fromFacelets(facelets);
  nodes = 0;
  nodeLimit = NODE_BUDGET_PER_CUBE;
  attemptLimit = Infinity;
  // Identity view first with generous per-attempt caps: this both
  // guarantees a complete solution and optimises the main view.
  let best = solveView(cube, Infinity, 5000000);
  if (!best) {
    // Pathological fallback: fresh counters, effectively uncapped.
    nodes = 0;
    nodeLimit = Infinity;
    best = solveView(cube, Infinity, Infinity);
  }
  if (best.length <= 15) return best;
  // Five more views: the other two axes, each normal and inverse.
  const views = [];
  for (const rot of ROTATIONS) {
    const c = rot.perm ? fromFacelets(rotateFacelets(facelets, rot.perm)) : cube;
    if (rot.perm) views.push({ cube: c, rot });
    views.push({ cube: invertCube(c), rot, inverse: true });
  }
  for (const view of views) {
    if (budgetOut()) break;
    let sol = solveView(view.cube, best.length, 1200000);
    if (!sol) continue;
    if (view.inverse) sol = invertMoves(sol);
    if (view.rot.moveMap) sol = sol.map((m) => view.rot.moveMap[m]);
    if (sol.length < best.length) best = sol;
    if (best.length <= 15) break;
  }
  return best;
}

// ------------------------------------------------------------------ driver
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push('URFDLB'[f] + (p === 0 ? '' : p === 1 ? '2' : "'"));
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(facelets);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
