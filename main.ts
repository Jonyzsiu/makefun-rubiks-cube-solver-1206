// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
//
// A single-file, dependency-free solver: Herbert Kociemba's two-phase
// algorithm, written from scratch in this session.
//
//   Phase 1  searches (corner twist, edge flip, middle-slice position)
//            down to the subgroup G1 = <U, D, R2, F2, L2, B2>.
//   Phase 2  finishes inside G1 with (corner permutation, UD-edge
//            permutation, slice permutation, corner parity).
//
// Both phases are depth-first iterative-deepening searches guided by
// breadth-first pruning tables, all built at startup from the cube
// itself (no tables are shipped). The search is budgeted by counting
// nodes, never by reading the clock, so two runs write byte-identical
// answers. The whole set of 10 cubes shares one node budget: a cheap
// first pass guarantees a solution for every cube, then the remaining
// budget is spent in rounds on the cubes with the longest solutions.
//
// Run:  node main.ts            (reads /input, writes /output)
//       MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories.
//       node main.ts calibrate <nodes>   dev aid: solve the input cubes
//       with <nodes> nodes each and print lengths, without writing files.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Small combinatorics
// ---------------------------------------------------------------------------

// Binomial coefficients C[n][k] for n <= 12.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k < 0 || k > n) CNK[n][k] = 0;
    else if (k === 0 || k === n) CNK[n][k] = 1;
    else CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];

// ---------------------------------------------------------------------------
// The cubie model
// ---------------------------------------------------------------------------
//
// Facelet string: 54 letters, faces in the order U, R, F, D, L, B, nine
// facelets each, read row by row as the face is seen from outside with U
// up for R, F, L and B, F at the bottom of U and at the top of D. The
// solved cube is U*9 R*9 F*9 D*9 L*9 B*9.
//
// A cube is kept as corner permutation cp[8] with orientation co[8]
// (0..2) and edge permutation ep[12] with orientation eo[12] (0..1).
// Corners: URF UFL ULB UBR DFR DLF DBL DRB. Edges: UR UF UL UB DR DF DL
// DB FR FL BL BR. A corner's orientation is the position (0, 1 or 2) of
// its U/D sticker among the corner's three facelets; an edge's
// orientation is 0 when its U/D sticker (F/B sticker for the four middle
// edges) sits on the first of its two facelets.

const FACES = 'URFDLB';

// Facelet indices of each corner position, in the order the corner's
// colours are listed (URF means U, then R, then F).
const CORNER_FACELETS = [
  [8, 9, 20], // URF: U9 R1 F3
  [6, 18, 38], // UFL: U7 F1 L3
  [0, 36, 47], // ULB: U1 L1 B3
  [2, 45, 11], // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];
const EDGE_FACELETS = [
  [5, 10], // UR: U6 R2
  [7, 19], // UF: U8 F2
  [3, 37], // UL: U4 L2
  [1, 46], // UB: U2 B2
  [32, 16], // DR: D6 R8
  [28, 25], // DF: D2 F8
  [30, 43], // DL: D4 L8
  [34, 52], // DB: D8 B8
  [23, 12], // FR: F6 R4
  [21, 41], // FL: F4 L6
  [50, 39], // BL: B6 L4
  [48, 14], // BR: B4 R6
];
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** The cube a 54-letter facelet string names, or null when it names none. */
function cubieFromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACES.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[9 * f + 4] !== FACES[f]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const name = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const piece = CORNER_COLORS.indexOf(name);
    if (piece < 0 || seenC.has(piece)) return null;
    seenC.add(piece);
    c.cp[i] = piece;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let piece = EDGE_COLORS.indexOf(a + b);
    let o = 0;
    if (piece < 0) {
      piece = EDGE_COLORS.indexOf(b + a);
      o = 1;
    }
    if (piece < 0 || seenE.has(piece)) return null;
    seenE.add(piece);
    c.ep[i] = piece;
    c.eo[i] = o;
  }
  if (cubieToFacelets(c) !== s) return null;
  return c;
}

/** The facelet string of a cubie cube. */
function cubieToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELETS[i][(n + c.co[i]) % 3]] = CORNER_COLORS[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELETS[i][(n + c.eo[i]) % 2]] = EDGE_COLORS[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// The six face turns
// ---------------------------------------------------------------------------
//
// Each turn is a permutation of the cubies plus an orientation change,
// written as: after the turn, position `to` holds the cubie that was at
// position move.cp[to], twisted by move.co[to] (corners) / move.eo[to]
// (edges). A clockwise quarter turn as seen looking straight at the face.
//
// Move numbers are face * 3 + power, power 0 = quarter, 1 = half,
// 2 = counter-quarter; faces in the order U R F D L B.

interface Turn {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

const BASIC: Turn[] = [
  {
    // U
    cp: [3, 0, 1, 2, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    // R
    cp: [4, 1, 2, 0, 7, 5, 6, 3],
    co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    // F
    cp: [1, 5, 2, 3, 0, 4, 6, 7],
    co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
    eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  {
    // D
    cp: [0, 1, 2, 3, 5, 6, 7, 4],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    // L
    cp: [0, 2, 6, 3, 4, 1, 5, 7],
    co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    // B
    cp: [0, 1, 3, 7, 4, 5, 2, 6],
    co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
    eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

/** Applies one clockwise quarter turn of face `f` to cubie state `c`, in place. */
function applyFace(c: Cubie, f: number): void {
  const t = BASIC[f];
  const cp = c.cp;
  const co = c.co;
  const ep = c.ep;
  const eo = c.eo;
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = cp[t.cp[i]];
    nco[i] = (co[t.cp[i]] + t.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = ep[t.ep[i]];
    neo[i] = (eo[t.ep[i]] + t.eo[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

/** Applies move `m` (0..17) to cubie state `c`, in place. */
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, f);
}

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
//
// twist: corner orientation as a base-3 number of co[0..6] (2187 values).
// flip:  edge orientation as a base-2 number of eo[0..10] (2048 values).
// A permutation coordinate tracks a run of cubies lo..hi among the first
// nPos positions: index = C-rank of their positions * k! + Lehmer rank
// of their order. The slice coordinate (FRtoBR, the four middle edges)
// counts positions from the end, so rank 0 means all four middle edges
// sit in the middle layer -- exactly the phase-1 goal.

function twistOf(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}

function twistSet(co: number[], v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = v % 3;
    v = (v / 3) | 0;
    co[i] = o;
    parity += o;
  }
  co[7] = (3 - (parity % 3)) % 3;
}

function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}

function flipSet(eo: number[], v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    const o = v % 2;
    v = (v / 2) | 0;
    eo[i] = o;
    parity += o;
  }
  eo[11] = (2 - (parity % 2)) % 2;
}

interface PermCoord {
  lo: number;
  hi: number;
  nPos: number; // positions scanned (8 corners, 12 edges)
  fromEnd: boolean; // rank combinations from the far end (slice only)
  size: number;
}

const COORD_TWIST = 2187;
const COORD_FLIP = 2048;
const COORD_FRTOBR: PermCoord = { lo: 8, hi: 11, nPos: 12, fromEnd: true, size: 11880 };
const COORD_URFTODLF: PermCoord = { lo: 0, hi: 5, nPos: 8, fromEnd: false, size: 20160 };
const COORD_URTODF: PermCoord = { lo: 0, hi: 5, nPos: 12, fromEnd: false, size: 20160 };
const COORD_URTOUL: PermCoord = { lo: 0, hi: 2, nPos: 12, fromEnd: false, size: 1320 };
const COORD_UBTODF: PermCoord = { lo: 3, hi: 5, nPos: 12, fromEnd: false, size: 1320 };

/** The combination rank and piece order of a permutation coordinate. */
function permDecode(coord: PermCoord, index: number): { pos: number[]; order: number[] } {
  const k = coord.hi - coord.lo + 1;
  let a = (index / FACT[k]) | 0;
  let b = index % FACT[k];
  // Unrank the permutation: factorial number system, most significant first.
  const rest: number[] = [];
  for (let p = coord.lo; p <= coord.hi; p++) rest.push(p);
  const order: number[] = [];
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const d = (b / f) | 0;
    b %= f;
    order.push(rest.splice(d, 1)[0]);
  }
  // Unrank the combination: greedy from the end that makes rank 0 the
  // "last k" positions when fromEnd, else the "first k" positions.
  const pos: number[] = [];
  let x = k - 1;
  if (!coord.fromEnd) {
    for (let j = coord.nPos - 1; j >= 0 && x >= 0; j--) {
      const c = CNK[j][x + 1];
      if (a >= c) {
        pos.push(j);
        a -= c;
        x--;
      }
    }
  } else {
    for (let j = 0; j < coord.nPos && x >= 0; j++) {
      const c = CNK[coord.nPos - 1 - j][x + 1];
      if (a >= c) {
        pos.push(j);
        a -= c;
        x--;
      }
    }
  }
  pos.sort((p, q) => p - q);
  return { pos, order };
}

/** Writes a representative cubie state for a permutation coordinate index. */
function permSet(perm: number[], coord: PermCoord, index: number): void {
  const { pos, order } = permDecode(coord, index);
  const n = perm.length;
  for (let i = 0; i < n; i++) perm[i] = -1;
  for (let i = 0; i < pos.length; i++) perm[pos[i]] = order[i];
  let u = 0;
  for (let i = 0; i < n; i++) {
    if (perm[i] !== -1) continue;
    while (u >= coord.lo && u <= coord.hi) u++;
    perm[i] = u++;
  }
}

/** Reads a permutation coordinate off a cubie permutation array. */
function permGet(perm: number[], coord: PermCoord): number {
  const k = coord.hi - coord.lo + 1;
  const seq: number[] = [];
  const pos: number[] = [];
  for (let j = 0; j < coord.nPos; j++) {
    const p = perm[j];
    if (p >= coord.lo && p <= coord.hi) {
      seq.push(p);
      pos.push(j);
    }
  }
  let a = 0;
  if (!coord.fromEnd) {
    for (let i = 0; i < pos.length; i++) a += CNK[pos[i]][i + 1];
  } else {
    for (let i = 0; i < pos.length; i++) a += CNK[coord.nPos - 1 - pos[pos.length - 1 - i]][i + 1];
  }
  let b = 0;
  for (let i = 0; i < seq.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < seq.length; j++) if (seq[j] < seq[i]) smaller++;
    b += smaller * FACT[k - 1 - i];
  }
  return a * FACT[k] + b;
}

/** Corner parity: 0 for an even corner permutation, 1 for an odd one. */
function cornerParity(cp: number[]): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) {
    for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  }
  return s % 2;
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const N_SLICE = 495; // C(12,4)
const N_SLICE24 = 24; // 4!
const N_PARITY = 2;

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]; // U U2 U' R2 F2 D D2 D' L2 B2

// Allowed next moves after a move of face `last` (6 = no previous move):
// never the same face twice running, and two opposite faces only in the
// order U D, R L, F B. Phase 1 uses all 18 moves, phase 2 the 10 above.
function allowedMoves(moves: number[], last: number): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const f = (m / 3) | 0;
    if (last === 6 || (f !== last && f !== last - 3)) out.push(m);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1: number[][] = [];
const NEXT2: number[][] = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(allowedMoves(ALL_MOVES, last));
  NEXT2.push(allowedMoves(MOVES2, last));
}

interface Tables {
  twistMove: Int32Array;
  flipMove: Int32Array;
  frtoBRMove: Int32Array;
  urftodlfMove: Int32Array;
  urtodfMove: Int32Array;
  urtoulMove: Int32Array;
  ubtodfMove: Int32Array;
  merge: Int32Array; // URtoUL x UBtoDF -> URtoDF, -1 when the pair is impossible
  pruneFlipSlice: Uint8Array; // (flip, slice) -> phase-1 distance
  pruneTwistSlice: Uint8Array; // (twist, slice) -> phase-1 distance
  pruneURtoDF: Uint8Array; // (URtoDF, slice perm, parity) -> phase-2 distance
  pruneURFtoDLF: Uint8Array; // (URFtoDLF, slice perm, parity) -> phase-2 distance
}

function buildMoveTable(
  kind: 'twist' | 'flip' | 'perm',
  coord: PermCoord | null,
  size: number,
): Int32Array {
  const table = new Int32Array(size * 18);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    // Reset to the solved cube, then set this one coordinate.
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    if (kind === 'twist') twistSet(c.co, i);
    else if (kind === 'flip') flipSet(c.eo, i);
    else if (coord !== null) {
      if (coord.lo <= 5 && coord.nPos === 8) permSet(c.cp, coord, i);
      else permSet(c.ep, coord, i);
    }
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        applyFace(c, f);
        let v: number;
        if (kind === 'twist') v = twistOf(c.co);
        else if (kind === 'flip') v = flipOf(c.eo);
        else if (coord !== null) {
          v = coord.lo <= 5 && coord.nPos === 8 ? permGet(c.cp, coord) : permGet(c.ep, coord);
        } else v = -1;
        table[i * 18 + f * 3 + p] = v;
      }
      applyFace(c, f); // fourth quarter turn restores the state
    }
  }
  return table;
}

/** Breadth-first pruning table: distance from 0 under `moves`. */
function buildPrune(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  const queue = new Int32Array(size);
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i];
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (j >= 0 && j < size && table[j] === 255) {
        table[j] = d + 1;
        queue[tail++] = j;
        if (++done === size) return table;
      }
    }
  }
  return table;
}

function buildTables(): Tables {
  const twistMove = buildMoveTable('twist', null, COORD_TWIST);
  const flipMove = buildMoveTable('flip', null, COORD_FLIP);
  const frtoBRMove = buildMoveTable('perm', COORD_FRTOBR, COORD_FRTOBR.size);
  const urftodlfMove = buildMoveTable('perm', COORD_URFTODLF, COORD_URFTODLF.size);
  const urtodfMove = buildMoveTable('perm', COORD_URTODF, COORD_URTODF.size);
  const urtoulMove = buildMoveTable('perm', COORD_URTOUL, COORD_URTOUL.size);
  const ubtodfMove = buildMoveTable('perm', COORD_UBTODF, COORD_UBTODF.size);

  // Merge the two 3-edge coordinates into the 6-edge one. Each side is
  // decoded once; a pair is impossible when both claim one position.
  const merge = new Int32Array(1320 * 1320);
  const decA: { pos: number[]; order: number[] }[] = [];
  const decB: { pos: number[]; order: number[] }[] = [];
  for (let x = 0; x < 1320; x++) decA.push(permDecode(COORD_URTOUL, x));
  for (let y = 0; y < 1320; y++) decB.push(permDecode(COORD_UBTODF, y));
  for (let x = 0; x < 1320; x++) {
    const a = decA[x];
    for (let y = 0; y < 1320; y++) {
      const b = decB[y];
      // The six (position, piece) pairs, merged in position order.
      let i = 0;
      let j = 0;
      let taken = 0;
      let comb = 0;
      let perm = 0;
      let seen = 0;
      let ok = true;
      const seq: number[] = [];
      while (i < 3 || j < 3) {
        let p: number;
        let piece: number;
        if (j === 3 || (i < 3 && a.pos[i] < b.pos[j])) {
          p = a.pos[i];
          piece = a.order[i];
          i++;
        } else if (i === 3 || (j < 3 && b.pos[j] < a.pos[i])) {
          p = b.pos[j];
          piece = b.order[j];
          j++;
        } else {
          ok = false; // both sides claim this position
          break;
        }
        comb += CNK[p][taken + 1];
        seq.push(piece);
        taken++;
        seen |= 1 << p;
      }
      void seen;
      if (ok) {
        for (let q = 0; q < 6; q++) {
          let smaller = 0;
          for (let r = q + 1; r < 6; r++) if (seq[r] < seq[q]) smaller++;
          perm += smaller * FACT[5 - q];
        }
        merge[x * 1320 + y] = comb * 720 + perm;
      } else {
        merge[x * 1320 + y] = -1;
      }
    }
  }

  // Phase-1 pruning: (flip, slice) and (twist, slice). A slice value here
  // is the FRtoBR combination rank (0 = middle layer, the G1 state).
  const pruneFlipSlice = buildPrune(COORD_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
    const flip = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    const nf = flipMove[flip * 18 + m];
    const ns = (frtoBRMove[slice * 24 * 18 + m] / 24) | 0;
    return nf * N_SLICE + ns;
  });
  const pruneTwistSlice = buildPrune(COORD_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
    const twist = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    const nt = twistMove[twist * 18 + m];
    const ns = (frtoBRMove[slice * 24 * 18 + m] / 24) | 0;
    return nt * N_SLICE + ns;
  });

  // Phase-2 pruning: (coord, slice permutation, parity). A quarter turn
  // flips the corner parity, a half turn leaves it.
  const pruneURtoDF = buildPrune(COORD_URTODF.size * N_SLICE24 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const slice = rest % N_SLICE24;
    const coord = (rest / N_SLICE24) | 0;
    const nc = urtodfMove[coord * 18 + m];
    const ns = frtoBRMove[slice * 18 + m];
    return (nc * N_SLICE24 + ns) * 2 + (parity ^ (m % 3 === 1 ? 0 : 1));
  });
  const pruneURFtoDLF = buildPrune(COORD_URFTODLF.size * N_SLICE24 * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const rest = (i / 2) | 0;
    const slice = rest % N_SLICE24;
    const coord = (rest / N_SLICE24) | 0;
    const nc = urftodlfMove[coord * 18 + m];
    const ns = frtoBRMove[slice * 18 + m];
    return (nc * N_SLICE24 + ns) * 2 + (parity ^ (m % 3 === 1 ? 0 : 1));
  });

  return {
    twistMove,
    flipMove,
    frtoBRMove,
    urftodlfMove,
    urtodfMove,
    urtoulMove,
    ubtodfMove,
    merge,
    pruneFlipSlice,
    pruneTwistSlice,
    pruneURtoDF,
    pruneURFtoDLF,
  };
}

// ---------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------

interface SolveResult {
  moves: number[] | null;
  nodes: number;
}

/**
 * Solves one cube within a node budget. Returns the shortest solution
 * found of at most `maxLen` moves, or null when none was found in budget.
 * With `first`, stops at the first solution found (a cheap pass that
 * only guarantees an answer). Deterministic: the node count alone
 * decides when the search stops.
 */
function solveCube(
  T: Tables,
  start: Cubie,
  nodeBudget: number,
  maxLen: number,
  first: boolean,
): SolveResult {
  const flip0 = flipOf(start.eo);
  const twist0 = twistOf(start.co);
  const frtobr0 = permGet(start.ep, COORD_FRTOBR);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(start.cp);
  const urftodlf0 = permGet(start.cp, COORD_URFTODLF);
  const urtoul0 = permGet(start.ep, COORD_URTOUL);
  const ubtodf0 = permGet(start.ep, COORD_UBTODF);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slice: number): number => {
    const a = T.pruneFlipSlice[flip * N_SLICE + slice];
    const b = T.pruneTwistSlice[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (urtodf: number, urftodlf: number, slice: number, parity: number): number => {
    const a = T.pruneURtoDF[(urtodf * N_SLICE24 + slice) * 2 + parity];
    const b = T.pruneURFtoDLF[(urftodlf * N_SLICE24 + slice) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    frtobr: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > nodeBudget) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.urtodfMove[urtodf * 18 + m],
          T.urftodlfMove[urftodlf * 18 + m],
          T.frtoBRMove[frtobr * 18 + m],
          parity ^ (m % 3 === 1 ? 0 : 1),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlfMove[urftodlf * 18 + m];
      frtobr = T.frtoBRMove[frtobr * 18 + m];
      parity ^= m % 3 === 1 ? 0 : 1;
      urtoul = T.urtoulMove[urtoul * 18 + m];
      ubtodf = T.ubtodfMove[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 1320 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const slice = frtobr; // inside G1 the FRtoBR value is just its permutation
    const d2min = dist2(urtodf, urftodlf, slice, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(
    depth: number,
    togo: number,
    flip: number,
    twist: number,
    slice: number,
    last: number,
  ): void {
    if (++spent > nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In G1: run phase 2, unless the last phase-1 move already belongs
      // to phase 2 -- that split is found again one move earlier, with
      // the move counted in phase 2 instead.
      if (
        dist1(flip, twist, slice) === 0 &&
        (depth === 0 || !MOVES2.includes(path[depth - 1]))
      ) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flipMove[flip * 18 + m],
        T.twistMove[twist * 18 + m],
        (T.frtoBRMove[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent };
}

// ---------------------------------------------------------------------------
// Driver: one node budget for the whole set
// ---------------------------------------------------------------------------

// Node budgets. Stage 1 buys a first solution (<= 22 moves) for every
// cube, cheaply. Stage 2 then gives each cube one big search, capped at
// its current length less one, with the remaining budget split evenly:
// a single search tightens its own best length as it goes, so splitting
// the work into one-step improvements would re-pay the shallow search
// tree at every step, while one search per cube pays it once.
const STAGE1_NODES = 5000000;
const TOTAL_NODES = 300000000;
const MAX_LEN = 22;

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const ids = readdirSync(inputDir).sort();
  const cubes: { id: string; cube: Cubie }[] = [];
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = cubieFromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    cubes.push({ id, cube });
  }

  const T = buildTables();

  const best: (number[] | null)[] = new Array(cubes.length).fill(null);
  let spent = 0;

  // Stage 1: guarantee an answer for every cube, cheaply.
  for (let i = 0; i < cubes.length; i++) {
    let budget = STAGE1_NODES;
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = solveCube(T, cubes[i].cube, budget, MAX_LEN, true);
      spent += r.nodes;
      if (r.moves !== null) {
        best[i] = r.moves;
        break;
      }
      budget *= 10;
    }
  }

  // Stage 2: one big search per cube, capped below its stage-1 length,
  // with the remaining budget split evenly over the cubes still to go.
  for (let i = 0; i < cubes.length; i++) {
    if (best[i] === null) continue;
    const remaining = TOTAL_NODES - spent;
    const left = cubes.length - i;
    if (remaining <= 0) break;
    const budget = Math.max(0, Math.floor(remaining / left));
    if (budget <= 0) break;
    const r = solveCube(T, cubes[i].cube, budget, best[i]!.length - 1, false);
    spent += r.nodes;
    if (r.moves !== null && r.moves.length < best[i]!.length) best[i] = r.moves;
  }

  for (let i = 0; i < cubes.length; i++) {
    const moves = best[i] ?? [];
    mkdirSync(join(outputDir, cubes[i].id), { recursive: true });
    writeFileSync(
      join(outputDir, cubes[i].id, 'solution.txt'),
      moves.map(moveName).join(' ') + '\n',
    );
  }
}

// Dev aid: `node main.ts calibrate <nodes>` solves the input cubes with
// <nodes> nodes each and prints `id length nodes`, writing no files.
function calibrate(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const perCube = Number(process.argv[3] ?? '1000000');
  const maxLen = Number(process.argv[4] ?? String(MAX_LEN));
  const ids = readdirSync(inputDir).sort();
  const T = buildTables();
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = cubieFromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const r = solveCube(T, cube, perCube, maxLen, false);
    // eslint-disable-next-line no-console
    console.log(`${id} ${r.moves === null ? '-' : r.moves.length} ${r.nodes}`);
  }
}

if (process.argv[2] === 'calibrate') calibrate();
else main();
