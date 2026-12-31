/**
 * Locus Grand Finale, revision 4. Same 28 cues as the native show, restaged
 * on the centreline of the bay. All times are seconds from the first lift.
 * The Web show loops without an intermission and is seekable in both eyes.
 */
export const showSeconds = 78;
export const festivalFov = 83;
export const festivalPitch = 32;

export function fireworksFov(aspect: number, nominal = festivalFov): number {
  const needed = 2 * Math.atan(.69 / Math.max(.01, aspect)) * 180 / Math.PI;
  return Math.max(nominal, Math.min(114, needed));
}

export const fireColours = {
  gold: [1, .47, .083], silver: [.77, .88, 1], crimson: [1, .028, .054],
  emerald: [.036, 1, .38], violet: [.55, .14, 1], sapphire: [.057, .245, 1],
  amber: [1, .24, .039],
} as const;
export type Dye = keyof typeof fireColours;
type Flower = 'ring' | 'doubleRing' | 'brocade' | 'willow' | 'strobe' | 'palm' |
  'crossette' | 'senrin' | 'chrysanthemum' | 'cometWall' | 'mineWall';
const calibers = {
  medium: { height: 190, radius: 92.5, ascent: 2.7 },
  large:  { height: 285, radius: 145, ascent: 3.4 },
  giant:  { height: 385, radius: 215, ascent: 3.9 },
};

type Cue = [
  id: string, at: number, form: Flower, caliber: keyof typeof calibers,
  count: number, spacing: number, span: number, elevation: number,
  color: Dye, shift?: Dye, pistil?: Dye,
];

// A volley is evenly spaced. The two starmine sequences scatter within
// the same arc, keeping the same stable per-cue seeds as the native show.
const cues: Cue[] = [
  ['gf-mine-open', 2, 'mineWall', 'large', 2, 0.4, 14, 0, 'gold', 'violet'],
  ['gf-open-salvo', 3.2, 'doubleRing', 'large', 3, 0, 24, 1.5, 'gold', 'crimson', 'silver'],
  ['gf-disney-flanks', 6.4, 'brocade', 'large', 3, 0, 32, 1.5, 'gold', 'crimson', 'silver'],
  ['gf-disney-curtain-a', 7.6, 'cometWall', 'giant', 3, 0.28, 14, 3.5, 'crimson', 'silver', 'sapphire'],
  ['gf-strobe-fan', 12.8, 'strobe', 'medium', 8, 0.28, 28, 0.5, 'silver', 'sapphire'],
  ['gf-mine-mid1', 17.5, 'mineWall', 'large', 2, 0.45, 14, 0, 'gold', 'sapphire'],
  ['gf-ring-fan', 18.2, 'ring', 'large', 5, 0.35, 28, 2, 'emerald', 'gold', 'crimson'],
  ['gf-crossette-wave', 24.2, 'crossette', 'large', 6, 0.42, 28, 2.5, 'sapphire', 'silver'],
  ['gf-comet-sweep-mid', 26, 'cometWall', 'large', 2, 0.4, 12, 2, 'crimson', 'gold', 'silver'],
  ['gf-palm-pillars', 31.2, 'palm', 'large', 3, 0, 26, 2, 'amber', undefined, 'silver'],
  ['gf-senrin-bouquet', 33.8, 'senrin', 'large', 5, 0.6, 28, 2.5, 'gold'],
  ['gf-mine-willow', 40.5, 'mineWall', 'large', 2, 0.35, 16, 0, 'silver', 'violet'],
  ['gf-willow-curtain', 41.2, 'willow', 'large', 5, 0.38, 30, 3, 'silver', undefined, 'gold'],
  ['gf-disney-dual-wall', 47.6, 'cometWall', 'giant', 3, 0.32, 14, 3, 'crimson', 'silver', 'sapphire'],
  ['gf-crescendo-rings', 48.4, 'doubleRing', 'large', 5, 0.22, 30, 3, 'gold', 'crimson', 'silver'],
  ['gf-rapid-starmine', 53, 'chrysanthemum', 'medium', 10, 0.18, 30, 0.5, 'gold', 'emerald'],
  ['gf-finale-mine-1', 57.5, 'mineWall', 'giant', 2, 0.3, 14, 0, 'gold', 'violet'],
  ['gf-finale-brocade-w1', 58.6, 'brocade', 'large', 5, 0.22, 30, 1, 'gold', 'crimson', 'emerald'],
  ['gf-finale-comet-1', 60.8, 'cometWall', 'giant', 2, 0.28, 12, 2.5, 'crimson', 'silver', 'sapphire'],
  ['gf-finale-mine-2', 62.4, 'mineWall', 'giant', 2, 0.28, 16, 0, 'silver', 'sapphire'],
  ['gf-finale-brocade-w2', 62.8, 'brocade', 'large', 6, 0.16, 32, 2.5, 'gold', 'emerald', 'sapphire'],
  ['gf-finale-apex-1', 64.6, 'brocade', 'giant', 2, 0, 18, 4, 'gold', 'emerald', 'silver'],
  ['gf-finale-mine-3', 66.8, 'mineWall', 'giant', 3, 0.25, 18, 0, 'gold', 'violet'],
  ['gf-finale-brocade-wall', 66.8, 'brocade', 'large', 7, 0.08, 34, 1, 'gold', 'crimson', 'emerald'],
  ['gf-finale-apex-crown', 68.4, 'brocade', 'giant', 3, 0, 24, 5, 'gold', 'crimson', 'emerald'],
  ['gf-finale-mine-4', 68.8, 'mineWall', 'giant', 2, 0.22, 18, 0, 'silver', 'sapphire'],
  ['gf-finale-comet-final', 69.6, 'cometWall', 'giant', 3, 0.22, 16, 2, 'crimson', 'gold', 'silver'],
  ['gf-finale-shaku-climax', 69, 'brocade', 'giant', 1, 0, 0, 7, 'amber', 'silver', 'crimson'],
];

export interface Break {
  time: number;
  x: number;
  height: number;
  distance: number;
  radius: number;
  form: Flower;
  outer: Dye;
  inner: Dye;
  pistil?: Dye;
  flight: number;
  seed: number;
}

// ASCII cue ID, separator, little-endian ordinal. FNV-1a and SplitMix64
// are used only while laying out the stage, never in the animation loop.
function scatter(id: string, ordinal: number) {
  let seed = 0xcbf29ce484222325n ^ 20261212n;
  const mask = (1n << 64n) - 1n;
  for (const c of id + String.fromCharCode(255, ordinal) + '\0'.repeat(7)) {
    seed = ((seed ^ BigInt(c.charCodeAt(0))) * 0x100000001b3n) & mask;
  }
  return () => {
    seed = (seed + 0x9e3779b97f4a7c15n) & mask;
    let x = seed;
    x = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
    x = ((x ^ (x >> 27n)) * 0x94d049bb133111ebn) & mask;
    return Number((x ^ (x >> 31n)) >> 40n) / 16777216;
  };
}

function choreograph(): Break[] {
  const score: Break[] = [];
  const offset = (degrees: number) => 450 * Math.tan(degrees * Math.PI / 180);
  for (const [id, at, form, size, count, step, span, elevation, outer, shift, pistil] of cues) {
    const caliber = calibers[size];
    const starmine = form === 'strobe' || form === 'chrysanthemum';
    const ascent = form === 'mineWall' ? 0 :
      form === 'cometWall' ? (size === 'giant' ? 2.15 : 1.9) : caliber.ascent;
    for (let i = 0; i < count; ++i) {
      const random = scatter(id, i);
      const time = at + i * step;
      const azimuth = (starmine ? random() - .5 : count === 1 ? 0 : i / (count - 1) - .5) * span;
      const distance = 450 * (.9 + .2 * random());
      const height = form === 'mineWall' ? 1 :
        caliber.height + offset(elevation + .5) + (count === 1 ? 0 : 40 * random() - 18);
      score.push({time, form, x: offset(azimuth), distance, height, radius: caliber.radius,
        outer, inner: shift ?? outer, pistil, flight: Math.min(time, ascent),
        seed: Math.floor(random() * 2147483648)});
    }
  }
  return score.sort((a, b) => a.time - b.time);
}
export const fireworkScore: readonly Break[] = choreograph();

export function relativeTime(clock: number, when: number) {
  const d = clock - when;
  return d - showSeconds * Math.round(d / showSeconds);
}
