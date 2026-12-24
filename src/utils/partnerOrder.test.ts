import { readFileSync } from 'fs';
import path from 'path';
import { KEEP_APART, separateAdjacentPair, shufflePartnerOrder } from './partnerOrder';

/**
 * The partner row reshuffles on a timer, and two labels are too long to sit side by side.
 *
 * These run the shuffle ten thousand times against a SEEDED generator rather than Math.random,
 * so a green run is a statement about ten thousand known orders and not about whichever ten
 * thousand the machine happened to produce. The last case is the control: the same assertion
 * against a plain Fisher-Yates, which fails, so a green result above means the repair is doing
 * the work and not that the arrangement is rare.
 */

/** A small deterministic generator. mulberry32, enough for shuffling a list of fourteen. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The ids the collection publishes today, in its order. */
const PARTNER_IDS = [
  'zero', 'deepimagej', 'fiji', 'imjoy', 'ilastik', 'hpa', 'icy',
  'qupath', 'stardist', 'biapy', 'dl4miceverywhere', 'spotmax', 'careamics', 'morphographx',
];

const partners = PARTNER_IDS.map(id => ({ id, name: id.toUpperCase() }));
const idOf = (partner: { id: string }) => partner.id;

/** True when the two ids are neighbours anywhere in the row. */
function pairIsAdjacent(order: Array<{ id: string }>): boolean {
  const first = order.findIndex(partner => partner.id === KEEP_APART[0]);
  const second = order.findIndex(partner => partner.id === KEEP_APART[1]);
  if (first === -1 || second === -1) return false;
  return Math.abs(first - second) === 1;
}

function isPermutation(order: Array<{ id: string }>): boolean {
  if (order.length !== partners.length) return false;
  const seen = order.map(partner => partner.id).sort();
  return seen.join(',') === [...PARTNER_IDS].sort().join(',');
}

/** A plain Fisher-Yates, with no repair. The control. */
function plainShuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = out[i];
    out[i] = out[j];
    out[j] = held;
  }
  return out;
}

const RUNS = 10000;

describe('the partner row keeps the two long names apart', () => {
  it('never puts them next to each other, over 10000 shuffles', () => {
    const random = seeded(20261216);
    let adjacent = 0;
    for (let run = 0; run < RUNS; run++) {
      if (pairIsAdjacent(shufflePartnerOrder(partners, idOf, KEEP_APART, random))) adjacent++;
    }
    expect(adjacent).toBe(0);
  });

  it('still returns every partner exactly once, over 10000 shuffles', () => {
    const random = seeded(99);
    let broken = 0;
    for (let run = 0; run < RUNS; run++) {
      if (!isPermutation(shufflePartnerOrder(partners, idOf, KEEP_APART, random))) broken++;
    }
    expect(broken).toBe(0);
  });

  it('leaves the order alone when the two are already apart', () => {
    // The repair is not a second shuffle: an order that already satisfies the rule comes back
    // untouched, so it cannot keep nudging the row away from a shuffle that was fine.
    const order = [...partners];
    expect(separateAdjacentPair(order, idOf)).toEqual(partners);
  });

  it('separates them wherever in the row they meet, in either order', () => {
    for (let at = 0; at < partners.length - 1; at++) {
      for (const flipped of [false, true]) {
        const rest = partners.filter(p => p.id !== KEEP_APART[0] && p.id !== KEEP_APART[1]);
        const pairAt = flipped
          ? [{ id: KEEP_APART[1], name: 'B' }, { id: KEEP_APART[0], name: 'A' }]
          : [{ id: KEEP_APART[0], name: 'A' }, { id: KEEP_APART[1], name: 'B' }];
        const order = [...rest.slice(0, at), ...pairAt, ...rest.slice(at)];
        const repaired = separateAdjacentPair([...order], idOf);
        expect(pairIsAdjacent(repaired)).toBe(false);
        expect(repaired.map(p => p.id).sort()).toEqual(order.map(p => p.id).sort());
      }
    }
  });

  it('does what it can on a list too short to separate them', () => {
    // Two items cannot be arranged to keep them apart, and dropping one would be worse than
    // showing both. The list comes back whole.
    const two = [{ id: KEEP_APART[0], name: 'A' }, { id: KEEP_APART[1], name: 'B' }];
    expect(separateAdjacentPair([...two], idOf)).toEqual(two);
    const three = [{ id: KEEP_APART[0], name: 'A' }, { id: KEEP_APART[1], name: 'B' }, { id: 'x', name: 'X' }];
    expect(pairIsAdjacent(separateAdjacentPair([...three], idOf))).toBe(false);
  });

  it('CONTROL: a plain Fisher-Yates does put them next to each other', () => {
    // The same assertion as the first case, against the shuffle this replaces. If this ever goes
    // green, the first case proves nothing: it would mean the arrangement never comes up anyway.
    const random = seeded(20261216);
    let adjacent = 0;
    for (let run = 0; run < RUNS; run++) {
      if (pairIsAdjacent(plainShuffle(partners, random))) adjacent++;
    }
    expect(adjacent).toBeGreaterThan(0);
    // Roughly 2*(n-1)/(n*(n-1)) = 2/n of all orders, about 1 in 7 for fourteen partners.
    console.log(`control: the unrepaired shuffle put them side by side ${adjacent} times in ${RUNS}`);
  });

  it('the row is drawn once, so there is no wrap-around seam to repair', () => {
    // The owner's rule covers the neighbours at the ends too, IF the row loops. It does not:
    // PartnerScroll renders the list a single time inside a horizontal scroller. This is a
    // source check rather than a render because it is a claim about the markup, and if someone
    // duplicates the list to make it loop, this goes red and the repair has to be extended to
    // the seam.
    const source = readFileSync(
      path.join(__dirname, '..', 'components', 'PartnerScroll.tsx'),
      'utf8',
    );
    const renders = source.match(/partners\.map\(/g) ?? [];
    expect(renders).toHaveLength(1);
    // And nothing concatenates the list to itself, which is the other way to make it loop.
    expect(source).not.toMatch(/\[\s*\.\.\.partners\s*,\s*\.\.\.partners\s*\]/);
  });
});
