/** A headset can expose two pads, both hands and a gaze source at once.
 * Three only connects target-ray spaces requested before session entry. */
export const rayCount = 5;

/**
 * Conservative detector for Apple Vision Pro Safari (visionOS WebXR).
 * visionOS Safari masks its UA as desktop macOS Safari (`Macintosh; Intel Mac OS X`
 * with `AppleWebKit` + `Safari`), while exposing `navigator.xr` and multi-touch
 * (`maxTouchPoints >= 2`), or explicitly naming `VisionOS` / `Apple Vision`.
 * Quest, Android, Desktop Chrome/Firefox/Edge, SteamVR, macOS Safari and iPadOS
 * Safari (no `navigator.xr`) are never classified as AVP.
 */
export function isVisionOSBrowser(
  ua?: string,
  platform?: string,
  maxTouchPoints?: number,
  hasXR?: boolean,
): boolean {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const agent = ua ?? nav?.userAgent ?? '';
  if (!agent) return false;
  if (/OculusBrowser|Quest|Android|Pico|Vive|Wolvic|Windows|Linux|CrOS|Chrome|CriOS|FxiOS|Firefox|Edg|OPR/i.test(agent)) {
    return false;
  }
  if (/\bVisionOS\b|Apple\s*Vision/i.test(agent)) return true;
  const plat = platform ?? nav?.platform ?? '';
  const touches = maxTouchPoints ?? nav?.maxTouchPoints ?? 0;
  const xrPresent = hasXR ?? Boolean(nav && 'xr' in nav && (nav as Navigator & { xr?: unknown }).xr);
  const isSafari = /AppleWebKit/i.test(agent) && /Safari/i.test(agent);
  const isMacLike = /Macintosh|Mac OS X/i.test(agent) || plat === 'MacIntel';
  return isSafari && isMacLike && touches >= 2 && xrPresent;
}

export function controllerPad(src?: XRInputSource): Gamepad | null {
  const pad = src?.gamepad;
  // A hand's emulated gamepad must not absorb a real stick or a pinch.
  if (!src || src.hand || src.targetRayMode !== 'tracked-pointer' ||
      !pad || pad.connected === false) return null;
  return pad;
}

// Vive wands expose a single capacitive pad. A thumb resting on it
// reports full-scale axes. Only its click is an intention to travel.
function usesTrackpad(src?: XRInputSource | null): boolean {
  const pad = src?.gamepad;
  return !!pad && pad.axes.length === 2 && pad.buttons.length >= 3 &&
    (pad.mapping === 'xr-standard' || !!src?.profiles?.includes('htc-vive'));
}

type Sticks = 'paired' | 'left' | 'single' | 'none';
const openers = {
  both: 'A / X', right: 'A', left: 'X', trigger: 'Trigger', pinch: 'Pinch', select: 'Pinch or select',
} as const;
type Gesture = keyof typeof openers;

function includes(sources: XRInputSourceArray, target: XRInputSource): boolean {
  for (let i = 0; i < sources.length; i++) if (sources[i] === target) return true;
  return false;
}

function axis(pad: Gamepad, i: number) {
  // xr-standard reserves the first pair for a touchpad. A controller
  // without a stick can still report a two-axis trackpad.
  const x = pad.axes[pad.axes.length >= 4 ? i + 2 : i];
  return Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0;
}

export const buttons = {
  trigger: 1,
  grip: 1 << 1,
  touchpad: 1 << 2,
  stick: 1 << 3,
  menu: 1 << 4,
  secondary: 1 << 5,
  systemMenu: 1 << 6,
};

class Pad {
  source: XRInputSource | null = null;
  buttons = 0;
  down = 0;
  x = 0;
  y = 0;
  locked = false;
  liftLocked = false;
  private role = 0;

  read(src: XRInputSource, pad: Gamepad, deadzone: number) {
    let bits = 0;
    for (let j = 0; j < 7; j++) if (pad.buttons[j]?.pressed) bits |= 1 << j;
    // A newly exposed pad can already be held, including after a reconnect.
    // Only a release followed by a new press may select the current card.
    this.down = this.source ? bits & ~this.buttons : 0;
    this.buttons = bits;
    this.source = src;
    const engaged = !usesTrackpad(src) || !!(bits & buttons.touchpad);
    this.x = engaged ? axis(pad, 0) : 0;
    this.y = engaged ? axis(pad, 1) : 0;
    if (Math.hypot(this.x, this.y) <= deadzone) this.locked = false;
    if ((bits & (buttons.menu | buttons.secondary)) === 0) this.liftLocked = false;
  }

  assign(walk: boolean, turn: boolean, deadzone: number) {
    const role = (walk ? 1 : 0) | (turn ? 2 : 0);
    // A held altitude command must not become forward travel if the
    // other controller sleeps. Require neutral when the assignment changes.
    if (this.role && role !== this.role) this.hold(deadzone);
    this.role = role;
  }

  hold(deadzone: number) {
    if (Math.hypot(this.x, this.y) > deadzone) this.locked = true;
    if (this.buttons & (buttons.menu | buttons.secondary)) this.liftLocked = true;
  }

  clear() {
    this.source = null;
    this.role = this.x = this.y = this.buttons = this.down = 0;
    this.locked = false;
    this.liftLocked = false;
  }
}

export class InputLayout {
  readonly pads = Array.from({ length: rayCount }, () => new Pad());
  sticks: Sticks = 'none';
  menu: Gesture = 'select';
  transient = false;
  // A transient gaze pointer need not include a trackable wrist. Only
  // teach continuous hand travel once a real grip sample has arrived.
  transientGrip = false;
  private backKeys = 0;
  // WebKit removes the gaze pointer between pinches. Retain its guidance
  // only while there is no persistent controller or tracked hand to point.
  get gazePinch(): boolean { return this.transient && !this.tracked; }
  get pinchTravel(): boolean { return this.gazePinch && this.transientGrip; }
  get backKey(): boolean { return this.backKeys !== 0; }
  get isAVP(): boolean {
    return isVisionOSBrowser() || (this.transient && !this.hasControllerPad);
  }
  get isQuestController(): boolean { return this.controllerWithControls; }
  get hasTrackedHand(): boolean { return this.trackedHand; }
  get hasLeft(): boolean { return this.left; }
  get hasRight(): boolean { return this.right; }
  get opener(): string {
    if (this.gazePinch && this.menu === 'select') return 'Pinch';
    return openers[this.menu];
  }
  get menuButtonLabel(): string {
    if (this.leftHasMenu) return 'X / Menu';
    if (this.isAVP || this.gazePinch) return 'Pinch';
    return this.opener;
  }
  get backLabel(): string {
    return this.backKeys===3 ? 'B / Y' : this.backKeys===2 ? 'B' : this.backKeys===1 ? 'Y' : '';
  }
  get walkPad(): boolean { return usesTrackpad(this.walk?.source); }
  get turnPad(): boolean { return usesTrackpad(this.turn?.source); }
  get guidance() {
    return Number(this.gazePinch) | this.backKeys << 1 |
      Number(this.walkPad) << 3 | Number(this.turnPad) << 4 | Number(this.pinchTravel) << 5 |
      Number(this.isAVP) << 6 | Number(this.isQuestController) << 7 | Number(this.leftHasMenu) << 8 |
      Number(this.trackedHand) << 9;
  }
  get hasMenuKey(): boolean {
    return this.menu === 'left' || this.menu === 'right' || this.menu === 'both';
  }
  walk: Pad | null = null;
  turn: Pad | null = null;
  rightPad: Pad | null = null;
  private initialFrame = true;
  private tracked = false;
  private trackedHand = false;
  private left = false;
  private right = false;
  private hasControllerPad = false;
  private controllerWithControls = false;
  private leftHasMenu = false;

  /** The system can restore gaze, hands and individual controllers on
   * different frames, with fresh source identities and no intervening
   * release events. Each returning pad must establish its own baseline. */
  suspend() {
    this.initialFrame = false;
    for (let i = 0; i < this.pads.length; i++) this.pads[i].clear();
  }

  reset() {
    this.initialFrame = true;
    this.transient = this.transientGrip = false;
    this.backKeys = 0;
    for (const pad of this.pads) pad.clear();
    this.sticks = 'none';
    this.menu = 'select';
    this.walk = this.turn = this.rightPad = null;
    this.tracked = this.trackedHand = this.left = this.right = false;
    this.hasControllerPad = this.controllerWithControls = this.leftHasMenu = false;
  }

  /** Suppress idle duplicates without disabling explicit select events. */
  showPointer(src?: XRInputSource): boolean {
    if (!src || src.targetRayMode === 'transient-pointer') return false;
    if (src.targetRayMode === 'gaze' && this.tracked) return false;
    if (src.hand && (src.handedness === 'left' ? this.left : src.handedness === 'right' && this.right)) return false;
    return true;
  }

  private slot(src: XRInputSource): Pad | null {
    let free: Pad | null = null;
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i];
      if (p.source === src) return p;
      if (!free && !p.source) free = p;
    }
    return free;
  }

  read(sources: XRInputSourceArray, deadzone: number) {
    const previous = this.walk?.source;
    this.walk = this.turn = this.rightPad = null;
    this.tracked = this.trackedHand = this.left = this.right = false;
    this.hasControllerPad = this.controllerWithControls = this.leftHasMenu = false;
    // Keep button edges with the input source, even across reordering or
    // replacement by another device with the same handedness.
    for (let k = 0; k < this.pads.length; k++) {
      const pad = this.pads[k], src = pad.source;
      if (src && (!includes(sources, src) || !controllerPad(src))) pad.clear();
    }
    this.backKeys = 0;
    let pinch = false, trigger = false, menuKeys = 0;
    let hasTrackedNonHand = false, hasTrackedHand = false;
    let first: Pad | null = null, second: Pad | null = null;
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      if (!src) continue;
      if (src.targetRayMode === 'transient-pointer') this.transient = true;
      if (src.targetRayMode === 'tracked-pointer') {
        if (src.hand) hasTrackedHand = true;
        else hasTrackedNonHand = true;
      }
      const gp = controllerPad(src);
      if (!gp) {
        if (src.hand || src.targetRayMode === 'transient-pointer') pinch = true;
        continue;
      }
      this.hasControllerPad = true;
      if (gp.axes.length >= 2 || gp.buttons.length > 0) this.controllerWithControls = true;
      const slot = this.slot(src);
      if (!slot) continue;
      const returning = !this.initialFrame && !slot.source;
      slot.read(src, gp, deadzone);
      if (returning) slot.hold(deadzone);
      // Index labels both controllers A/B. On Touch a lone left remote
      // has X/Y, even when paired with a right hand or a different pad.
      const isIndex = !!src.profiles?.includes('valve-index');
      const labels = isIndex ? 2 :
        src.handedness === 'left' ? 1 : src.handedness === 'right' ? 2 : 3;
      if (gp.buttons.length >= 6) this.backKeys |= labels;
      if (gp.buttons.length >= 5) {
        menuKeys |= labels;
        if (src.handedness === 'left' && !isIndex) this.leftHasMenu = true;
      } else if (gp.buttons.length) trigger = true;
      if (src.handedness === 'left') this.left = true;
      if (src.handedness === 'right') {
        this.right = true;
        this.rightPad = slot;
      }
      if (gp.axes.length < 2) continue;

      if (src.handedness === 'left') this.walk = slot;
      else if (src.handedness === 'right') this.turn = slot;
      else if (!first || src === previous) { second = first; first = slot; }
      else second = slot;
    }

    // On AVP / transient-pointer without physical controllers, keep gazePinch
    // available for open-space pinch-glide while exposing trackedHand for dual hand rays.
    this.trackedHand = hasTrackedHand;
    this.tracked = hasTrackedNonHand || (hasTrackedHand && !this.isAVP && !this.transient);

    this.initialFrame = false;
    if (!this.walk && first) { this.walk = first; first = second; }
    if (!this.turn) this.turn = first;
    if (!this.turn && this.walk?.source?.handedness === 'none') this.turn = this.walk;
    if (!this.walk) this.walk = this.turn;
    this.sticks = !this.walk ? 'none' : !this.turn ? 'left' : this.walk === this.turn ? 'single' : 'paired';
    // A transient pointer disappears between pinches.
    if (sources.length || this.menu !== 'pinch') {
      this.menu = menuKeys === 3 ? 'both' : menuKeys === 2 ? 'right' : menuKeys === 1 ? 'left' :
        trigger ? 'trigger' : pinch ? 'pinch' : 'select';
    }
    for (let i = 0; i < this.pads.length; i++) {
      const pad = this.pads[i];
      if (pad.source) pad.assign(this.walk === pad, this.turn === pad, deadzone);
    }
  }

  hold(deadzone: number) {
    for (let i = 0; i < this.pads.length; i++) {
      if (this.pads[i].source) this.pads[i].hold(deadzone);
    }
  }
}
