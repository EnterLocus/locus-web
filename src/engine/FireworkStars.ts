import { fireColours, fireworkScore, relativeTime, type Break, type Dye } from '../core/fireworks';

// One instance is five vec4s. Split the ascent prefix from the break so
// dozens of shells in flight do not pay vertex cost for unlit stars.
const stride = 20;
const tau = Math.PI * 2;
function stars(b: Break) {
  const data: number[] = [];
  let seed = b.seed;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const {x, height:y, distance:z, time:t, radius:r, form, inner, outer, pistil} = b;
  const giant = r > 200;
  // Limit overlapping incandescent cores without dimming isolated blooms.
  const neighbors = fireworkScore.filter(c => Math.abs(relativeTime(c.time, t)) < .59 &&
    Math.abs(c.height-y) < 65 && Math.abs(c.x-x) < r*1.6).length;
  const gain = 1 / Math.sqrt(1 + .23 * (neighbors-1));
  let end = 0;
  function star(start: number, vx: number, vy: number, vz: number, drag: number,
      life: number, tail: number, size: number, kind: number, hot: Dye, cool: Dye,
      gravity: number, ox = x, oy = y, oz = -z) {
    data.push(ox, oy, oz, start, vx, vy, vz, drag, life, tail, kind < 0 ? size : size * gain, kind,
      ...fireColours[hot], rand(), ...fireColours[cool], gravity);
    end = Math.max(end, start - t + life + tail);
  }

  // A comb of comets climbs from a broad line of mortars. Their tips
  // change colour as the plume travels across the stage.
  if (form === 'cometWall') {
    const n = giant ? 26 : 22, width = giant ? 153 : 126;
    const reverse = rand() > .5;
    const colors = [outer, inner, outer, pistil ?? 'sapphire'] as const;
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1), u = f * 2 - 1;
      const d = b.flight * (.91 + .10 * rand());
      const start = t - b.flight + (reverse ? f : 1 - f) * .46;
      const top = y * (.76 - .23 * u * u + .06 * rand());
      const g = 2 * (top - 22 * d) / (d * d);
      for (let j = 0; j < 4; j++) {
        const vx = u * 26 + (rand() - .5) * (2 + j * 5);
        const col = colors[i % 4];
        star(start, vx, g * d + 22 - j * 4, rand() * 7 - 3, 0, d, .76 + rand() * .53,
          j ? .46 : 1.48, 1, col, j ? col : 'silver', g, x + u * width, 1, -z + rand() * 9);
      }
    }
  } else if (b.flight) {
    const d = b.flight, dx = x * .22 + 14 * rand() - 7, g = 2 * (y - 3 - 11 * d) / (d * d);
    star(t - d, dx/d, 11 + g*d, 0, 0, d, .51, 1.10, -1, 'amber', 'gold', g, x - dx, 3);
  }
  const lift = data.length;

  function mines() {
    const plumes = giant ? 9 : 8;
    for (let i = 0; i < plumes; i++) {
      const u = 2 * i / (plumes - 1) - 1;
      const delay = Math.abs(u) * .13 + .035 * rand();
      const speed = (giant ? 137 : 111) * (1 - u*u*.28 + .09*rand());
      for (let j = 0; j < 13; j++) {
        const angle = u * .45 + (rand() - .5) * (.04 + j * .023);
        const v = speed * (1.10 - .031*j + .10*rand());
        star(t + delay + rand() * .07, Math.sin(angle) * v, Math.cos(angle) * v,
          rand()*26 - 13, .79, 1.43 + rand()*1.18, .45 + rand()*1.09, j ? .61 : 1.25,
          1, outer, j % 3 ? inner : 'gold', 9.5, x + u*63);
      }
    }
  }

  // Split the leaders along their actual ballistic paths. The launch
  // positions here integrate exactly the drag, drift and drop in GLSL.
  function secondary(cross: boolean) {
    const n = cross ? 16 : 13;
    const roll = rand() * tau;
    for (let i = 0; i < n; i++) {
      const h = 2 * (i + .5) / n - 1;
      const a = roll + i * 2.3999632, q = Math.sqrt(1 - h*h);
      const vx = r*q*Math.cos(a), vy = r*h, vz = r*q*Math.sin(a);
      const d = .94 + .31 * rand(), k = .67, scale = Math.exp(-k*d);
      const path = (1 - scale) / k;
      star(t, vx, vy, vz, k, d, .33, 1.31, 0, outer, outer, 8);
      const ox = x + vx*path + .61*d*d, oy = y + vy*path - 4*d*d, oz = -z + vz*path;
      const phase = rand() * tau, count = cross ? 4 : 22;
      for (let j = 0; j < count; j++) {
        const angle = phase + (cross ? j * tau / count : j * 2.3999632);
        const depth = cross ? 0 : 2 * (j + .5) / count - 1;
        const v = cross ? 51 : 41, planar = v * Math.sqrt(1 - depth * depth);
        star(t + d, .38*scale*vx + Math.cos(angle)*planar, .38*scale*vy + Math.sin(angle)*planar,
          .38*scale*vz + depth*v, .80, 1.22 + .53*rand(), cross ? .47 : .19, cross ? 1.16 : .83,
          0, cross ? inner : 'silver', inner, 7.8, ox, oy, oz);
      }
    }
  }

  const palm = form === 'palm', willow = form === 'willow', lace = form === 'brocade';
  const ring = form === 'ring' || form === 'doubleRing';
  const tilt = .35 * (rand() - .5);
  function layer(count: number, radius: number, shape: 'outer'|'heart'|'hoop', primary: Dye, secondary: Dye) {
    const roll = rand() * tau;
    const heart = shape === 'heart', hoop = shape === 'hoop';
    const frond = palm && !heart, long = !heart && (lace || willow || frond);
    for (let i = 0; i < count; i++) {
      const n = frond ? Math.floor(i/11) : i, m = frond ? Math.ceil(count/11) : count;
      const angle = roll + (hoop ? i*tau/count : n*2.3999632 + (rand()-.5)*(frond ? .066 : .24));
      const h = hoop ? 0 : (n + .03 + rand()*.94)*2/m - 1;
      const q = Math.sqrt(1 - h*h);
      const dx = Math.cos(angle)*q;
      let dy = h, dz = Math.sin(angle)*q;
      if (hoop) {
        dy = dz*Math.cos(tilt);
        dz *= Math.sin(tilt);
      } else if (frond) {
        dy = dy*.91 + .24 + (rand()-.5)*.08;
      }
      const k = willow && !heart ? .61 : long ? .70 : .96;
      const scatter = frond ? .34 : hoop ? .057 : long ? .26 : .15;
      const speed = radius*k*((long ? 1.08 : 1.14) + scatter*(rand()-.5));
      const duration = heart ? 1.61 : willow ? 6.75 : lace ? (giant ? 5.76 : 4.85) :
        frond ? 3.38 : hoop ? 2.19 : 2.54;
      const lifetime = duration * (.79 + .35 * rand());
      const tail = long ? (frond ? .74 : willow ? 1.31 : .73)*(.97 + rand()) :
        hoop ? .13 : .12 + rand()*.19;
      const size = (.81 + .54*rand()) * (frond ? .8 : hoop ? 1.24 : long ? .91 : .96);
      const kind = form === 'strobe' ? 2 : long ? 1 : 0;
      star(t + (heart ? .10 : 0) + rand()*.036, dx*speed, dy*speed+6, dz*speed,
        k, lifetime, tail, size, kind, primary, secondary,
        willow ? 9 + rand()*3.4 : long ? 7 + rand()*2.5 : 6.55);
    }
  }

  if (form === 'mineWall') mines();
  else if (form === 'crossette' || form === 'senrin') secondary(form === 'crossette');
  else if (form !== 'cometWall') {
    if (ring) {
      layer(94, r, 'hoop', outer, form === 'doubleRing' ? outer : inner);
      if (form === 'doubleRing') layer(61, r*.645, 'hoop', inner, inner);
    } else {
      const count = palm ? 176 : willow ? 322 : lace ? (giant ? 407 : 221) : 132;
      layer(count, r, 'outer', outer, inner);
    }
    if (pistil) layer(giant ? 99 : ring ? 48 : 72, r * (ring ? .30 : .39), 'heart', pistil, pistil);
  }
  const stream = new Float32Array(data);
  return {stream, rising: stream.subarray(0, lift), end};
}

let cached: ReturnType<typeof compile> | undefined;
export function festivalStars() {
  return cached ??= compile();
}

function compile() {
  const blocks = fireworkScore.map(stars);
  // The only instants at which more particles are needed are a lift or a
  // break. Size the shared GPU instance buffer for the actual peak, even
  // for a seek across the loop seam or a future, denser firing sheet.
  let peak = 0;
  for (const b of fireworkScore) {
    for (const now of [b.time - b.flight, b.time]) {
      let total = 0;
      for (let i = 0; i < blocks.length; i++) {
        const cue = fireworkScore[i], block = blocks[i], dt = relativeTime(now, cue.time);
        if (dt >= -cue.flight - 1e-6 && dt <= block.end)
          total += dt >= -1e-6 ? block.stream.length : block.rising.length;
      }
      peak = Math.max(peak, total / stride);
    }
  }
  return {blocks, peak};
}
