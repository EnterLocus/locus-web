import { RoomMusic } from './RoomMusic';
import { Rain } from './Rain';
import { FireworkSound } from './FireworkSound';
import * as THREE from 'three';
import type { SoundManifest, SoundPlacement, SoundSourceSpec } from '../types/catalog';
import { cdnUrl } from '../core/assets';
import { azElToDirection, rotateYawY } from '../core/coordinates';

interface ActiveSoundSource {
  spec: SoundSourceSpec;
  owner: 'room' | 'view';
  gainNode: GainNode;
  pannerNode: PannerNode | null;
  buffers: AudioBuffer[];
  loopSource: AudioBufferSourceNode | null;
  timerId: number | null;
  lastClipIdx: number;
  lastPointIdx: number;
  stopped: boolean;
}

let cachedSilentWavUri: string | null = null;
function silentWavDataUri(): string {
  if (cachedSilentWavUri) return cachedSilentWavUri;
  // 0.5 s mono 8 kHz 8-bit unsigned PCM silence (0x80). Long enough that iOS
  // holds the media playback audio session open across the hardware Silent
  // switch, even in WKWebView where navigator.audioSession may not apply.
  const sampleRate = 8000;
  const samples = 4000;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8-bit
  writeStr(36, 'data');
  view.setUint32(40, samples, true);
  bytes.fill(0x80, 44);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  cachedSilentWavUri = `data:audio/wav;base64,${btoa(binary)}`;
  return cachedSilentWavUri;
}

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined' || typeof document === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1);
}

function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Quest|OculusBrowser/i.test(ua)) return false;
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1) {
    return !('xr' in navigator);
  }
  return false;
}

export class AmbientAudioEngine {
  onPlaybackChange?: () => void;
  get running(): boolean { return this.enabled && this.ctx?.state === 'running'; }
  get needsExplicitUnlock(): boolean { return this.explicitUnlockOnly && !this.explicitUnlocked && !this.running; }

  private readonly explicitUnlockOnly: boolean;
  private explicitUnlocked = false;
  private claimedPlayback = false;
  private mediaUnmute: HTMLAudioElement | null = null;

  private needsMediaChannel(): boolean {
    return isIOSDevice() && (!this.mediaUnmute || this.mediaUnmute.paused);
  }

  private playbackSession(on: boolean) {
    // Safari's automatic Web Audio session is tied to the ringer. A listening
    // session should use media volume, and yield when muted or backgrounded.
    // Combine navigator.audioSession with a silent <audio> fallback on iOS so
    // WKWebView (Chrome/in-app browsers) and post-background Safari also stay
    // audible when the hardware Silent switch is on.
    try {
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) {
        if (on) {
          if (session.type !== 'play-and-record' && session.type !== 'record') {
            session.type = 'playback';
            this.claimedPlayback = true;
          }
        } else if (this.claimedPlayback) {
          if (session.type === 'playback') session.type = 'auto';
          this.claimedPlayback = false;
        }
      }
    } catch { /* Optional media routing. Standard Web Audio still works. */ }

    if (!isIOSDevice()) return;
    try {
      if (on) {
        if (!this.mediaUnmute) {
          const el = document.createElement('audio');
          el.loop = true;
          el.preload = 'auto';
          el.setAttribute('playsinline', '');
          el.setAttribute('x-webkit-airplay', 'deny');
          el.src = silentWavDataUri();
          this.mediaUnmute = el;
        }
        if (this.mediaUnmute.paused) {
          void this.mediaUnmute.play().catch(() => {});
        }
      } else if (this.mediaUnmute && !this.mediaUnmute.paused) {
        this.mediaUnmute.pause();
      }
    } catch { /* Silent media fallback is best-effort. */ }
  }

  private fireworks?: FireworkSound;
  readonly music = new RoomMusic();
  private musicVolume = .55;
  private ctx: AudioContext | null = null;
  private rain: Rain | null = null;
  private rainAmount = 0;
  private shelter = 0;
  private transfer = new AbortController();
  private cacheBytes = 0;
  private masterGain: GainNode | null = null;
  private activeSources: ActiveSoundSource[] = [];
  private bufferCache = new Map<string, AudioBuffer>();
  private enabled = true;
  private transportRate = 1;
  private volume = 0.75;
  private viewYawRad = 0;
  private loadGen = 0;
  private loadingSources = false;
  private needsConfigure = false;

  private roomSound: SoundManifest | null = null;
  private viewSound: SoundManifest | null = null;

  // Reusable scratch math objects (zero per-frame allocations in updateListener)
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();

  private readonly visibility = () => {
    if (!this.ctx) return;
    if (document.hidden) {
      this.ctx.suspend().catch(() => {});
      this.playbackSession(false);
    } else if (this.enabled && (!this.explicitUnlockOnly || this.explicitUnlocked)) {
      this.unlock();
    }
  };

  private readonly pageHide = () => {
    if (!this.ctx) return;
    this.ctx.suspend().catch(() => {});
    this.playbackSession(false);
  };

  // On desktop and headsets, keyboard or pointer gestures unlock the scene's
  // audio automatically. On phones and tablets, stay silent until the visitor
  // explicitly enables sound so browsing in public never plays unexpectedly.
  private readonly gesture = (e: Event) => {
    if (this.explicitUnlockOnly && !this.explicitUnlocked) return;
    // The speaker and M are gestures of their own. Let them toggle from
    // the state the visitor saw before pointerdown, including on iOS
    // where resume() can settle between touchend and click.
    if (e.target instanceof Element && e.target.closest('[data-action="sound"],[data-action="sound-pill"]')) return;
    if (e instanceof KeyboardEvent && e.key.toLowerCase() === 'm') return;
    if (!this.enabled) return;
    // On iOS touch, defer initial AudioContext creation from pointerdown to
    // touchend/click so iOS treats the activation as a valid audio gesture.
    if (
      e.type === 'pointerdown' &&
      !this.ctx &&
      typeof PointerEvent !== 'undefined' &&
      e instanceof PointerEvent &&
      e.pointerType === 'touch' &&
      isIOSDevice()
    ) {
      return;
    }
    if (this.ctx?.state !== 'running' || this.needsMediaChannel()) this.unlock();
  };

  constructor() {
    this.explicitUnlockOnly = isMobileBrowser();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.visibility);
      window.addEventListener('pageshow', this.visibility);
      window.addEventListener('pagehide', this.pageHide);
      document.addEventListener('pointerdown', this.gesture, true);
      document.addEventListener('touchend', this.gesture, true);
      document.addEventListener('click', this.gesture, true);
      document.addEventListener('keydown', this.gesture, true);
    }
  }

  public hasAnySound(): boolean {
    return Boolean((this.roomSound?.sources?.length ?? 0) > 0 || (this.viewSound?.sources?.length ?? 0) > 0);
  }

  public unlock(explicit = false): void {
    if (explicit) this.explicitUnlocked = true;
    if (this.explicitUnlockOnly && !this.explicitUnlocked) return;
    if (!this.enabled || (typeof document !== 'undefined' && document.hidden)) return;
    const first = !this.ctx;
    this.playbackSession(true);
    this.ensureContext();
    if (!this.ctx) { this.playbackSession(false); return; }
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().then(() => this.onPlaybackChange?.()).catch(() => {});
    }
    if (first || this.needsConfigure) {
      this.onPlaybackChange?.();
      this.setRain(this.rainAmount, this.shelter);
      void this.configure(this.roomSound, this.viewSound, this.viewYawRad);
    }
  }

  public setTransportRate(rate: number): void {
    if (this.transportRate === rate) return;
    this.transportRate = rate;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const source of this.activeSources) {
      if (source.owner !== 'room' || source.spec.role !== 'background') continue;
      const gain = source.gainNode.gain;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.setTargetAtTime(rate ? source.spec.gain : 0, now, .14);
      source.loopSource?.playbackRate.setTargetAtTime(rate ? Math.sqrt(rate) : 1, now, .2);
    }
  }

  public showSound(seconds: number | null) {
    if (seconds === null || !this.enabled || this.volume === 0 || this.ctx?.state !== 'running' || !this.masterGain) {
      this.fireworks?.stop();
      return;
    }
    this.fireworks ??= new FireworkSound(this.ctx, this.masterGain);
    this.fireworks.update(seconds, this.viewYawRad);
  }

  public setRain(amount: number, shelter = this.shelter): void {
    this.rainAmount = amount;
    this.shelter = shelter;
    if (!this.ctx || !this.masterGain || !this.enabled || (!this.rain && amount <= 0)) return;
    this.rain ??= new Rain(this.ctx, this.masterGain);
    this.rain.set(amount, shelter);
  }

  public setEnabled(enabled: boolean, explicit = false): void {
    if (enabled && explicit) this.explicitUnlocked = true;
    if (enabled === this.enabled && !(enabled && explicit && !this.running)) return;
    this.enabled = enabled;
    this.music.mix(enabled, this.musicVolume);
    if (!enabled) this.playbackSession(false);
    if (enabled && explicit) {
      this.unlock(true);
      this.setVolume(this.volume);
      return;
    }
    if (!this.ctx || !this.masterGain) return;
    this.setVolume(this.volume);
    if (!enabled) {
      if (this.loadingSources) {
        this.transfer.abort();
        this.loadGen++;
        this.loadingSources = false;
        this.needsConfigure = true;
      }
      this.rain?.set(0, this.shelter);
    } else if (!this.explicitUnlockOnly || this.explicitUnlocked) {
      this.unlock();
      this.setRain(this.rainAmount);
      if (this.needsConfigure) {
        void this.configure(this.roomSound, this.viewSound, this.viewYawRad);
      }
    }
  }

  public setMusicVolume(volume: number) {
    if (volume === this.musicVolume) return;
    this.musicVolume = volume;
    this.music.mix(this.enabled, volume);
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const gain = this.masterGain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.setTargetAtTime(this.enabled ? this.volume : 0, now, 0.06);
  }

  public async configure(
    roomSound: SoundManifest | null,
    viewSound: SoundManifest | null,
    viewYawRad: number,
    keepMusic = false,
  ): Promise<void> {
    const gen = ++this.loadGen;
    this.transfer.abort();
    this.loadingSources = false;
    this.stopAll();
    this.roomSound = roomSound;
    this.viewSound = viewSound;
    this.viewYawRad = viewYawRad;

    if (!keepMusic) {
      const roomMusic = (roomSound?.sources ?? []).find((s) => s.role === 'music') ?? null;
      this.music.setSource(roomMusic);
    }

    // Assign the scene before the first gesture, but don't fetch/decode
    // ambient recordings for a muted or still-locked audio context.
    if (!this.hasAnySound() || !this.ctx || !this.enabled) {
      this.needsConfigure = Boolean(this.hasAnySound());
      return;
    }
    this.needsConfigure = false;
    this.transfer = new AbortController();

    // Arbitrate backgrounds by Locus backgroundPriority rule (strictly higher wins; equal mixes; effects always play)
    const roomBg = (roomSound?.sources ?? []).filter((s) => s.role === 'background');
    const viewBg = (viewSound?.sources ?? []).filter((s) => s.role === 'background');
    const roomPrio = roomSound?.backgroundPriority ?? 0;
    const viewPrio = viewSound?.backgroundPriority ?? 0;

    const chosen: Array<{ owner: 'room' | 'view'; spec: SoundSourceSpec }> = [];

    if (roomBg.length && viewBg.length) {
      if (roomPrio > viewPrio) {
        roomBg.forEach((spec) => chosen.push({ owner: 'room', spec }));
      } else if (viewPrio > roomPrio) {
        viewBg.forEach((spec) => chosen.push({ owner: 'view', spec }));
      } else {
        roomBg.forEach((spec) => chosen.push({ owner: 'room', spec }));
        viewBg.forEach((spec) => chosen.push({ owner: 'view', spec }));
      }
    } else {
      roomBg.forEach((spec) => chosen.push({ owner: 'room', spec }));
      viewBg.forEach((spec) => chosen.push({ owner: 'view', spec }));
    }

    for (const s of (roomSound?.sources ?? []).filter((x) => x.role === 'effect')) {
      chosen.push({ owner: 'room', spec: s });
    }
    for (const s of (viewSound?.sources ?? []).filter((x) => x.role === 'effect')) {
      chosen.push({ owner: 'view', spec: s });
    }

    if (!chosen.length) return;

    if (!this.masterGain) return;

    this.loadingSources = true;
    try {
      for (const item of chosen) {
        const buffers: AudioBuffer[] = [];
        for (const clipPath of item.spec.clips) {
          const buf = await this.loadBuffer(clipPath);
          if (gen !== this.loadGen) return;
          if (buf) buffers.push(buf);
        }
        if (!buffers.length || gen !== this.loadGen) continue;
        this.startSource(item.owner, item.spec, buffers);
      }
    } finally {
      if (gen === this.loadGen) this.loadingSources = false;
    }
  }

  public updateListener(camera: THREE.Camera): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const listener = this.ctx.listener;
    camera.getWorldPosition(this.tmpPos);
    camera.getWorldQuaternion(this.tmpQuat);
    this.tmpFwd.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat).normalize();

    if (listener.positionX) {
      const t = this.ctx.currentTime;
      listener.positionX.setValueAtTime(this.tmpPos.x, t);
      listener.positionY.setValueAtTime(this.tmpPos.y, t);
      listener.positionZ.setValueAtTime(this.tmpPos.z, t);
      listener.forwardX.setValueAtTime(this.tmpFwd.x, t);
      listener.forwardY.setValueAtTime(this.tmpFwd.y, t);
      listener.forwardZ.setValueAtTime(this.tmpFwd.z, t);
      listener.upX.setValueAtTime(this.tmpUp.x, t);
      listener.upY.setValueAtTime(this.tmpUp.y, t);
      listener.upZ.setValueAtTime(this.tmpUp.z, t);
    }
  }

  private ensureContext(): void {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();
    this.ctx.onstatechange = () => this.onPlaybackChange?.();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.enabled ? this.volume : 0;
    this.masterGain.connect(this.ctx.destination);
    this.music.connect(this.ctx);
  }

  private async loadBuffer(clipPath: string): Promise<AudioBuffer | null> {
    if (!this.ctx) return null;
    const cached = this.bufferCache.get(clipPath);
    if (cached) {
      this.bufferCache.delete(clipPath);
      this.bufferCache.set(clipPath, cached);
      return cached;
    }
    const { signal } = this.transfer;
    try {
      const res = await fetch(cdnUrl(clipPath), { signal });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      const decoded = await this.ctx.decodeAudioData(arr);
      if (signal.aborted) return null;
      const bytes = decoded.length * decoded.numberOfChannels * 4;
      const budget = 64 * 1024 * 1024;
      // Playing sources hold their buffers. Bound the extra reuse cache
      // even during a tour through the entire gallery, while keeping long
      // stereo loops (e.g. 120 s train ride, ~42 MB PCM) cached across mutes.
      if (bytes <= budget) {
        for (const [key, old] of this.bufferCache) {
          if (this.cacheBytes + bytes <= budget) break;
          this.bufferCache.delete(key);
          this.cacheBytes -= old.length * old.numberOfChannels * 4;
        }
        this.cacheBytes += bytes;
        this.bufferCache.set(clipPath, decoded);
      }
      return decoded;
    } catch {
      return null;
    }
  }

  private computeWorldPoint(placement: SoundPlacement, pointIdx: number): [number, number, number] {
    if (placement.type === 'point' && placement.point) {
      if (placement.point.positionMeters) return placement.point.positionMeters;
      return this.viewPointToWorld(
        placement.point.azimuthDegrees ?? 0,
        placement.point.elevationDegrees ?? 0,
        placement.point.distanceMeters ?? 12,
      );
    }
    if (placement.type === 'points' && placement.points?.length) {
      const pt = placement.points[pointIdx % placement.points.length];
      if (pt.positionMeters) return pt.positionMeters;
      return this.viewPointToWorld(pt.azimuthDegrees ?? 0, pt.elevationDegrees ?? 0, pt.distanceMeters ?? 12);
    }
    if (placement.type === 'region') {
      const azCenter = placement.azimuthCenterDegrees ?? 0;
      const azSpan = placement.azimuthSpanDegrees ?? 180;
      const az = azCenter + (Math.random() - 0.5) * azSpan;
      const elRange = placement.elevationRangeDegrees ?? [0, 25];
      const el = elRange[0] + Math.random() * (elRange[1] - elRange[0]);
      const dRange = placement.distanceRangeMeters ?? [8, 20];
      const dist = dRange[0] + Math.random() * (dRange[1] - dRange[0]);
      return this.viewPointToWorld(az, el, dist);
    }
    return [0, 1.5, -10];
  }

  private viewPointToWorld(azDeg: number, elDeg: number, dist: number): [number, number, number] {
    const rotated = rotateYawY(azElToDirection(azDeg, elDeg), this.viewYawRad);
    return [rotated[0] * dist, rotated[1] * dist + 1.2, rotated[2] * dist];
  }

  private startSource(owner: 'room' | 'view', spec: SoundSourceSpec, buffers: AudioBuffer[]): void {
    if (!this.ctx || !this.masterGain) return;

    const gainNode = this.ctx.createGain();
    const rate = owner === 'room' && spec.role === 'background' ? this.transportRate : 1;
    gainNode.gain.value = rate ? spec.gain : 0;

    let panner: PannerNode | null = null;
    if (spec.placement.type !== 'ambient') {
      panner = this.ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 4;
      panner.maxDistance = 120;
      panner.rolloffFactor = spec.placement.rolloff ?? 1.0;
      gainNode.connect(panner);
      panner.connect(this.masterGain);
    } else {
      gainNode.connect(this.masterGain);
    }

    const active: ActiveSoundSource = {
      spec,
      owner,
      gainNode,
      pannerNode: panner,
      buffers,
      loopSource: null,
      timerId: null,
      lastClipIdx: -1,
      lastPointIdx: -1,
      stopped: false,
    };

    if (spec.playback.type === 'loop') {
      if (panner) {
        const [x, y, z] = this.computeWorldPoint(spec.placement, 0);
        panner.positionX.value = x;
        panner.positionY.value = y;
        panner.positionZ.value = z;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buffers[0];
      src.loop = true;
      src.playbackRate.value = rate ? Math.sqrt(rate) : 1;
      const fadeIn = spec.playback.fadeInSeconds ?? 0.8;
      if (fadeIn > 0 && rate) {
        const now = this.ctx.currentTime;
        gainNode.gain.setValueAtTime(0.0001, now);
        gainNode.gain.linearRampToValueAtTime(spec.gain, now + fadeIn);
      }
      src.connect(gainNode);
      src.start();
      active.loopSource = src;
    } else {
      const scheduleNext = (initial: boolean) => {
        if (active.stopped || !this.ctx) return;
        const [minS, maxS] = spec.playback.intervalSeconds ?? [6, 18];
        const delayMs = (initial ? minS * 0.4 + Math.random() * minS : minS + Math.random() * Math.max(0.5, maxS - minS)) * 1000;
        active.timerId = window.setTimeout(() => {
          if (active.stopped || !this.ctx) return;
          if (this.ctx.state !== 'running') {
            scheduleNext(false);
            return;
          }
          let clipIdx = Math.floor(Math.random() * buffers.length);
          if (spec.playback.avoidImmediateRepeat && buffers.length > 1 && clipIdx === active.lastClipIdx) {
            clipIdx = (clipIdx + 1) % buffers.length;
          }
          active.lastClipIdx = clipIdx;

          if (panner) {
            const ptCount = spec.placement.points?.length ?? 1;
            let ptIdx = Math.floor(Math.random() * ptCount);
            if (spec.playback.avoidImmediateRepeat && ptCount > 1 && ptIdx === active.lastPointIdx) {
              ptIdx = (ptIdx + 1) % ptCount;
            }
            active.lastPointIdx = ptIdx;
            const [x, y, z] = this.computeWorldPoint(spec.placement, ptIdx);
            panner.positionX.value = x;
            panner.positionY.value = y;
            panner.positionZ.value = z;
          }

          const oneshot = this.ctx.createBufferSource();
          oneshot.buffer = buffers[clipIdx];
          oneshot.connect(gainNode);
          oneshot.onended = () => scheduleNext(false);
          oneshot.start();
        }, delayMs);
      };
      scheduleNext(true);
    }

    this.activeSources.push(active);
  }

  public stopAll(): void {
    for (const s of this.activeSources) {
      s.stopped = true;
      if (s.timerId !== null) window.clearTimeout(s.timerId);
      if (s.loopSource) {
        try {
          s.loopSource.stop();
        } catch {
          // ignore
        }
        s.loopSource.disconnect();
      }
      s.gainNode.disconnect();
      s.pannerNode?.disconnect();
    }
    this.activeSources = [];
  }

  public dispose(): void {
    this.onPlaybackChange = undefined;
    this.playbackSession(false);
    if (this.mediaUnmute) {
      this.mediaUnmute.removeAttribute('src');
      this.mediaUnmute = null;
    }
    if (typeof document !== 'undefined') {
      window.removeEventListener('pageshow', this.visibility);
      window.removeEventListener('pagehide', this.pageHide);
      document.removeEventListener('visibilitychange', this.visibility);
      document.removeEventListener('pointerdown', this.gesture, true);
      document.removeEventListener('touchend', this.gesture, true);
      document.removeEventListener('click', this.gesture, true);
      document.removeEventListener('keydown', this.gesture, true);
    }
    this.stopAll();
    this.music.dispose();
    this.rain?.dispose();
    this.fireworks?.dispose();
    this.loadGen++;
    this.loadingSources = false;
    this.transfer.abort();
    this.bufferCache.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
