import { Vector3 } from 'three';

export const snapAngle = Math.PI / 8;
export const turnInterval = .5;
const courseStep = Math.PI / 12;
const speed = {slow:.3, medium:.8, fast:1.8};
const stride = {slow:.35, medium:.65, fast:1.1};
const rise = {slow:.25, medium:.45, fast:.75};
const storeKey = 'locus-web.glide.v1';

export interface GlideSettings {
  motion: 'smooth' | 'steps';
  course: 'locked' | 'stepped';
  speed: keyof typeof speed;
  vignette: boolean;
  autoSteps: boolean;
}

export function glideSettings(saved?: Partial<GlideSettings> | null, reduce = false): GlideSettings {
  return {
    motion: saved?.motion === 'steps' || (saved?.motion !== 'smooth' && reduce) ? 'steps' : 'smooth',
    course: saved?.course === 'locked' ? 'locked' : 'stepped',
    speed: saved?.speed === 'slow' || saved?.speed === 'medium' ? saved.speed : 'fast',
    vignette: saved?.vignette !== false,
    autoSteps: saved?.autoSteps !== false,
  };
}

export function loadGlide(): GlideSettings {
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  try { return glideSettings(JSON.parse(localStorage.getItem(storeKey) ?? 'null'), reduce); }
  catch { return glideSettings(null, reduce); }
}

/** One push fixes the horizontal coordinate frame. The current eye pose is
 * only read on a new push. Steering changes a path, never the user's view.
 * Distances are in metres, yaw follows Three (+Y), stick bearings clockwise. */
export class Glide {
  private readonly delta = new Vector3();
  private baseYaw = 0;
  private course = 0;
  private headingSet = false;
  private intent = 0;
  private held = 0;
  private braking = 0;
  private ramp = 0;
  private beat = 0;
  private engaged = false;
  private closed = 0;
  private dip = 0;
  private turnWait = 0;
  private waiting = false;
  private altitude = 0;
  private boost = 0;

  constructor(public settings: GlideSettings = glideSettings()) {}

  configure(patch: Partial<GlideSettings>) {
    this.settings = glideSettings({...this.settings, ...patch});
    this.reset();
    try { localStorage.setItem(storeKey, JSON.stringify(this.settings)); } catch { /* Session only. */ }
  }

  get active() { return this.engaged; }
  get heightStep() { return this.settings.motion==='steps' ? rise[this.settings.speed] : .2; }
  get aperture() { return 1 - .18 * this.dip; }
  get shade() { return this.settings.vignette ? Math.max(this.closed, this.dip) : 0; }

  /** An isolated snap should not leave the aperture closed on release. */
  pulse() { this.dip = 1; }

  reset(requireNeutral = false) {
    this.release();
    this.waiting = requireNeutral;
    this.turnWait = this.dip = this.closed = 0;
  }

  private release() {
    this.engaged = this.headingSet = false;
    this.intent = this.held = this.braking = this.beat = 0;
    this.ramp = this.altitude = this.boost = 0;
  }

  /** Independent of movement, so the viewer can still turn in place. */
  turn(x: number, y: number, dt: number) {
    if (!Number.isFinite(x+y+dt) || dt<0) return 0;
    this.turnWait = Math.max(0, this.turnWait - dt);
    if (this.turnWait > 1e-6 || this.waiting || Math.max(Math.abs(x), Math.abs(y)) < .54) return 0;
    this.turnWait = turnInterval;
    this.pulse();
    return Math.abs(x) >= Math.abs(y) ? Math.sign(x) : 2 * Math.sign(y);
  }

  private steer(input: number, dt: number): boolean {
    const diff = Math.atan2(Math.sin(input-this.course), Math.cos(input-this.course));
    const angle = Math.abs(diff);
    if (this.settings.course === 'locked') {
      // A new sideways or opposing push must not keep driving forwards.
      return angle < Math.PI/3;
    }
    const direction = angle + .0002 < courseStep ? 0 : Math.sign(diff);
    if (direction !== this.intent) {
      this.held = this.braking = 0;
      this.intent = direction;
    }
    if (!direction) return true;
    // A reversal or new cardinal key is a fresh push inside the same
    // locked frame. Stop immediately, without swinging through a U-turn.
    if (angle >= Math.PI/3) {
      this.course += Math.round(diff / courseStep) * courseStep;
      this.intent = this.held = this.braking = this.ramp = 0;
      return false;
    }
    this.held += dt;
    if (this.held < .18 - 1e-6) return true;
    this.braking += dt;
    if (this.braking >= .12 - 1e-6) {
      this.course += direction * courseStep;
      this.held = this.braking = this.ramp = 0;
      return false;
    }
    return true;
  }

  /** Reuses one output vector. No inertia, queued step or automatic
   * re-aim survives a release, a menu, tracking loss or a new seat. */
  advance(dt: number, right: number, forward: number, up: number, yaw: number, fast: boolean, xr: boolean) {
    const out = this.delta.set(0,0,0);
    if (!(dt >= 0) || !Number.isFinite(right+forward+up+yaw) || dt > .25) {
      this.reset(true);
      return out;
    }
    dt = Math.min(.1, dt);
    this.dip = Math.max(0, this.dip - dt/.12);
    const horizontal = Math.hypot(right, forward);
    const strength = Math.hypot(horizontal, up);
    if (strength <= (this.engaged ? .022 : .065) || this.waiting) {
      if (strength <= .022) this.waiting = false;
      this.release();
      this.closed = Math.max(0, this.closed - dt/.35);
      return out;
    }

    if (horizontal > .03 && !this.headingSet) {
      this.baseYaw = yaw;
      this.course = Math.atan2(right,forward);
      this.headingSet = true;
    } else if (horizontal <= .03) {
      this.headingSet = false;
      this.intent = this.held = this.braking = 0;
    }
    const input = Math.atan2(right,forward);
    this.engaged = true;
    // Shield the periphery first. A key or thumb pad needs a shorter lead
    // than a headset, especially for small corrections at a desk.
    // Discrete travel has no optic flow to ramp into. A short tap must
    // still yield exactly one jump, with the mask on that same frame.
    const lead = this.settings.vignette && this.settings.motion==='smooth' ? (xr ? .25 : .115) : 0;
    const cover = lead * (1-this.closed);
    this.closed = lead > 0 ? Math.min(1, this.closed + dt/lead) : 1;
    if (dt <= cover) return out;
    dt -= cover;
    if (this.headingSet && !this.steer(input,dt)) {
      this.ramp = 0;
      return out;
    }
    if (up*this.altitude < 0) this.ramp = 0;
    this.altitude = up;
    const gain = 1 - this.braking/.12;
    const h = this.headingSet ? horizontal/strength : 0, v = up/strength;
    const setting = this.settings.speed;
    let distance: number;
    if (this.settings.motion === 'steps') {
      this.beat -= dt * gain;
      if (this.beat > 1e-6 || this.braking) return out;
      this.beat = Math.max(.32, this.beat + .42);
      this.pulse();
      const s = fast ? 'fast' : setting;
      distance = h*h*stride[s] + v*v*rise[s];
    } else {
      const a = this.ramp;
      this.ramp = Math.min(1, a + dt/.15);
      // Integrate the linear speed ramp, including the partial final frame.
      const elapsed = dt - (this.ramp-a)*(2-this.ramp-a)*.075;
      this.boost = Math.max(0,Math.min(1,this.boost+(fast ? dt : -dt)/.22));
      const cruise = speed[setting] + (speed.fast-speed[setting])*this.boost;
      distance = elapsed * cruise * Math.min(1,strength) * gain;
    }
    const bearing = this.course-this.baseYaw;
    return out.set(Math.sin(bearing)*h, v, -Math.cos(bearing)*h).multiplyScalar(distance);
  }
}
