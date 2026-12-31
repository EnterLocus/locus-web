import * as THREE from 'three';
import { clamp } from './coordinates';
import type { Bounds3, Vec3 } from '../types/catalog';

/** Flat displays can inspect the sky up close. XR uses the headset projection. */
export function clampFov(degrees: number, wide = false): number {
  return clamp(degrees, 18, wide ? 122 : 84);
}

/** Reserve a small border around the projected tips, even on a phone. */
export function discFov(aspect: number): number {
  return clampFov(Math.max(49,2 * Math.atan(.8 / aspect) * 180 / Math.PI),true);
}

/** Radial dead zone keeps diagonal travel at the same maximum speed. */
export function stick(out: THREE.Vector2, x: number, y: number, deadzone = .17): THREE.Vector2 {
  const length = Math.hypot(x, y);
  if (!Number.isFinite(length) || length <= deadzone) return out.set(0, 0);
  return out.set(x, y).multiplyScalar((Math.min(1, length) - deadzone) / ((1 - deadzone) * length));
}

/** Movement is horizontal even while looking straight up. +forward points down local -Z. */
export function travel(out: THREE.Vector3, right: number, forward: number, up: number, yaw: number, metres: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const scale = metres / Math.max(1, Math.hypot(right, forward, up));
  return out.set(c * right - s * forward, up, -s * right - c * forward).multiplyScalar(scale);
}

export const flightMargin = 16;

export function boundFlight(feet: THREE.Vector3, bounds: Bounds3): void {
  const { min, max } = bounds;
  feet.x = clamp(feet.x, min[0] - flightMargin, max[0] + flightMargin);
  feet.z = clamp(feet.z, min[2] - flightMargin, max[2] + flightMargin);
  feet.y = clamp(feet.y, min[1] - .35, max[1] + 12);
}

export function parsePosition(text: string | null, bounds: Bounds3): Vec3 | null {
  if (!text) return null;
  const parts = text.split(',');
  if (parts.length !== 3 || parts.some(s => !s.trim() || !Number.isFinite(Number(s)))) return null;
  const feet = new THREE.Vector3().fromArray(parts.map(Number));
  boundFlight(feet, bounds);
  return feet.toArray();
}

const NAV_KEYS = new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ArrowUp','ArrowLeft','ArrowDown','ArrowRight',
  'ShiftLeft','ShiftRight']);

export type PadAction = 'reset' | 'seat' | 'lights';

/** Keyboard, pointer-captured touch stick and Web Gamepad input. XR has its own input sources. */
export class NavigationInput {
  readonly touch = new THREE.Vector2();
  readonly move = new THREE.Vector2();
  readonly look = new THREE.Vector2();
  private readonly keys = new Set<string>();
  // A short discrete tap can begin and end between animation frames.
  // Only consume the initial press once; OS key repeats never queue turns.
  private readonly taps = new Set<string>();
  private readonly events = new AbortController();
  private readonly padAxis = new THREE.Vector2();
  private lastButtons = 0;
  private lastPad = -1;
  private blocked = false;
  private waitForPad = false;
  lift = 0;
  fast = false;
  touchLift = 0;

  constructor(private readonly action: (action: PadAction) => void) {
    const { signal } = this.events;
    window.addEventListener('keydown', e => {
      if (this.blocked || !NAV_KEYS.has(e.code) || e.metaKey || e.ctrlKey || e.altKey ||
          e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement || (e.target instanceof HTMLElement && e.target.isContentEditable)) return;
      if (!e.code.startsWith('Shift')) e.preventDefault();
      if (!e.repeat) {
        this.keys.add(e.code);
        this.taps.add(e.code);
      }
    }, {signal});
    window.addEventListener('keyup', e => this.keys.delete(e.code), {signal});
    window.addEventListener('blur', () => this.clear(), {signal});
    document.addEventListener('visibilitychange', () => this.clear(), {signal});
  }

  block(value: boolean): void {
    this.blocked = value;
    this.clear();
  }

  clear(): void {
    this.waitForPad ||= this.lastPad >= 0 && (this.blocked || this.move.lengthSq() > .001 ||
      this.look.lengthSq() > .001 || Math.abs(this.lift) > .02);
    this.keys.clear();
    this.taps.clear();
    this.touch.set(0, 0);
    this.touchLift = this.lift = 0;
    this.move.set(0, 0);
    this.look.set(0, 0);
    this.fast = false;
    this.lastPad = -1;
  }

  private key(code: string): number { return this.keys.has(code) || this.taps.has(code) ? 1 : 0; }

  read(): void {
    if (this.blocked || document.hidden) return;
    this.move.set(this.key('KeyD') - this.key('KeyA'), this.key('KeyW') - this.key('KeyS')).add(this.touch);
    this.look.set(this.key('ArrowRight') - this.key('ArrowLeft'), this.key('ArrowUp') - this.key('ArrowDown'));
    this.lift = this.key('KeyE') - this.key('KeyQ') + this.touchLift;
    this.fast = !!(this.key('ShiftLeft') || this.key('ShiftRight'));
    this.taps.clear();
    if (!navigator.getGamepads || !document.hasFocus()) return;
    let pads: (Gamepad | null)[];
    try {
      pads = navigator.getGamepads();
    } catch {
      // Embedders may disable the Gamepad API via permissions policy.
      return;
    }
    for (const pad of pads) {
      if (!pad?.connected || pad.mapping !== 'standard') continue;
      if (this.waitForPad) {
        const moving = Math.hypot(pad.axes[0] || 0,pad.axes[1] || 0) > .17 ||
          Math.hypot(pad.axes[2] || 0,pad.axes[3] || 0) > .17 ||
          Math.abs((pad.buttons[7]?.value ?? 0)-(pad.buttons[6]?.value ?? 0)) > .02;
        if (moving) return;
        this.waitForPad = false;
      }
      this.move.add(stick(this.padAxis, pad.axes[0], -pad.axes[1]));
      this.look.add(stick(this.padAxis, pad.axes[2], -pad.axes[3]));
      const buttons = pad.buttons;
      this.fast ||= !!buttons[10]?.pressed;
      this.lift += (buttons[7]?.value ?? 0) - (buttons[6]?.value ?? 0);
      let bits = 0;
      for (let i = 0; i < 6; i++) if (buttons[i]?.pressed) bits |= 1 << i;
      const pressed = this.lastPad === pad.index ? bits & ~this.lastButtons : 0;
      this.lastButtons = bits;
      this.lastPad = pad.index;
      if (pressed & 1) this.action('seat');
      if (pressed & 2) this.action('reset');
      if (pressed & 4) this.action('lights');
      return;
    }
    this.lastPad = -1;
  }

  dispose(): void { this.events.abort(); }
}
