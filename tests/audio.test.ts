import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmbientAudioEngine } from '../src/audio/AmbientAudioEngine';
import type { SoundManifest } from '../src/types/catalog';

function createFakeAudioEnv(opts: { ios?: boolean; audioSessionType?: string } = {}) {
  const listeners = new Map<string, Array<(e: Event) => void>>();
  const winListeners = new Map<string, Array<(e: Event) => void>>();
  const createdAudioEls: Array<{
    loop: boolean;
    preload: string;
    playsInline: boolean;
    paused: boolean;
    src: string;
    attrs: Record<string, string>;
    playCount: number;
    pauseCount: number;
    play: () => Promise<void>;
    pause: () => void;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
  }> = [];

  const audioSession = opts.audioSessionType !== undefined ? { type: opts.audioSessionType } : undefined;
  let hidden = false;

  const docMock = {
    get hidden() { return hidden; },
    addEventListener(type: string, fn: (e: Event) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
    createElement(tag: string) {
      if (tag === 'audio') {
        const el = {
          loop: false,
          preload: '',
          playsInline: false,
          paused: true,
          src: '',
          attrs: {} as Record<string, string>,
          playCount: 0,
          pauseCount: 0,
          play() {
            el.playCount++;
            el.paused = false;
            return Promise.resolve();
          },
          pause() {
            el.pauseCount++;
            el.paused = true;
          },
          setAttribute(k: string, v: string) { el.attrs[k] = v; },
          removeAttribute(k: string) { delete el.attrs[k]; },
        };
        createdAudioEls.push(el);
        return el;
      }
      return {};
    },
  };

  class FakeGainParam {
    value = 1;
    setValueAtTime(v: number) { this.value = v; }
    linearRampToValueAtTime(v: number) { this.value = v; }
    setTargetAtTime(v: number) { this.value = v; }
    cancelScheduledValues() {}
  }

  const createdContexts: FakeAudioContext[] = [];
  class FakeAudioContext {
    state: AudioContextState = 'suspended';
    currentTime = 0;
    destination = {};
    onstatechange: (() => void) | null = null;
    resumeCount = 0;
    suspendCount = 0;
    startedSources = 0;
    stoppedSources = 0;
    decodeCount = 0;
    resume() {
      this.resumeCount++;
      this.state = 'running';
      this.onstatechange?.();
      return Promise.resolve();
    }
    suspend() {
      this.suspendCount++;
      this.state = 'suspended';
      this.onstatechange?.();
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createGain() {
      return {
        gain: new FakeGainParam(),
        connect(dest: unknown) { return dest; },
        disconnect() {},
      };
    }
    createBufferSource() {
      const ctx = this;
      return {
        buffer: null as AudioBuffer | null,
        loop: false,
        playbackRate: new FakeGainParam(),
        onended: null as (() => void) | null,
        connect(dest: unknown) { return dest; },
        disconnect() {},
        start() { ctx.startedSources++; },
        stop() { ctx.stoppedSources++; this.onended?.(); },
      };
    }
    decodeAudioData(buf: ArrayBuffer) {
      this.decodeCount++;
      return Promise.resolve({
        length: Math.max(1000, buf.byteLength),
        numberOfChannels: 2,
        duration: 10,
      } as unknown as AudioBuffer);
    }
    constructor() {
      createdContexts.push(this);
    }
  }

  class FakePointerEvent {
    type: string;
    pointerType: string;
    target: unknown;
    constructor(type: string, pointerType = 'touch') {
      this.type = type;
      this.pointerType = pointerType;
      this.target = null;
    }
  }

  const winMock = {
    AudioContext: FakeAudioContext,
    addEventListener(type: string, fn: (e: Event) => void) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      const list = winListeners.get(type) ?? [];
      winListeners.set(type, list.filter((f) => f !== fn));
    },
    setTimeout,
    clearTimeout,
  };

  vi.stubGlobal('document', docMock);
  vi.stubGlobal('window', winMock);
  vi.stubGlobal('PointerEvent', FakePointerEvent);
  vi.stubGlobal('Element', class FakeElement {});
  vi.stubGlobal('KeyboardEvent', class FakeKeyboardEvent {});
  vi.stubGlobal('navigator', {
    userAgent: opts.ios
      ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1'
      : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Safari/605.1.15',
    platform: opts.ios ? 'iPhone' : 'MacIntel',
    maxTouchPoints: opts.ios ? 5 : 0,
    ...(audioSession ? { audioSession } : {}),
  });

  return {
    audioSession,
    createdAudioEls,
    createdContexts,
    FakePointerEvent,
    setHidden(v: boolean) {
      hidden = v;
      for (const fn of listeners.get('visibilitychange') ?? []) fn({ type: 'visibilitychange' } as Event);
    },
    fireDoc(type: string, event?: unknown) {
      for (const fn of listeners.get(type) ?? []) fn((event ?? { type }) as Event);
    },
    fireWin(type: string, event?: unknown) {
      for (const fn of winListeners.get(type) ?? []) fn((event ?? { type }) as Event);
    },
  };
}

const roomWithMusicAndAmbient: SoundManifest = {
  version: 2,
  backgroundPriority: 50,
  sources: [
    {
      id: 'rail-journey',
      title: 'Train Ride',
      role: 'background',
      gain: 0.36,
      clips: ['assets/train-ride.m4a'],
      placement: { type: 'ambient' },
      playback: { type: 'loop', fadeInSeconds: 1 },
    },
    {
      id: 'window-on-the-sea',
      title: 'Window on the Sea',
      role: 'music',
      gain: 0.3,
      clips: ['assets/window-on-the-sea.m4a'],
      placement: { type: 'ambient' },
      playback: { type: 'loop', fadeInSeconds: 1 },
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AmbientAudioEngine iOS unmute and CDN RoomMusic', () => {
  it('stays silent on random mobile touches, and unlocks with playback session + silent <audio> only on explicit opt-in', async () => {
    const env = createFakeAudioEnv({ ios: true, audioSessionType: 'ambient' });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(new ArrayBuffer(1024), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    const engine = new AmbientAudioEngine();
    expect(engine.needsExplicitUnlock).toBe(true);
    engine.music.setRoom('space.ocean-line-car');
    await engine.configure(roomWithMusicAndAmbient, null, 0);

    // Random mobile touches / clicks do NOT unlock audio or claim the media session
    env.fireDoc('pointerdown', new env.FakePointerEvent('pointerdown', 'touch'));
    env.fireDoc('touchend', { type: 'touchend', target: null });
    env.fireDoc('click', { type: 'click', target: null });
    expect(env.createdContexts.length).toBe(0);
    expect(env.createdAudioEls.length).toBe(0);
    expect(env.audioSession?.type).toBe('ambient');
    expect(engine.running).toBe(false);

    // Explicit opt-in (e.g. tapping Sound on pill or speaker button) unlocks audio
    engine.setEnabled(true, true);
    await vi.waitFor(() => expect(env.createdContexts[0]?.startedSources).toBe(2));
    expect(engine.needsExplicitUnlock).toBe(false);
    expect(env.audioSession?.type).toBe('playback');
    expect(env.createdAudioEls.length).toBe(1);
    expect(env.createdAudioEls[0].paused).toBe(false);
    expect(env.createdAudioEls[0].src.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(env.createdAudioEls[0].loop).toBe(true);
    expect(env.createdAudioEls[0].attrs['x-webkit-airplay']).toBe('deny');
    expect(engine.music.activeTrack).toEqual({ title: 'Window on the Sea', kind: 'cdn' });

    // Muting pauses silent <audio> and restores audioSession, without re-fetching on unmute
    const fetchesBeforeMute = fetchMock.mock.calls.length;
    engine.setEnabled(false, true);
    expect(env.createdAudioEls[0].paused).toBe(true);
    expect(env.audioSession?.type).toBe('auto');

    engine.setEnabled(true, true);
    expect(env.createdAudioEls[0].paused).toBe(false);
    expect(env.audioSession?.type).toBe('playback');
    expect(fetchMock.mock.calls.length).toBe(fetchesBeforeMute);

    // Backgrounding pauses <audio> and suspends context
    env.setHidden(true);
    expect(env.createdAudioEls[0].paused).toBe(true);
    expect(env.createdContexts[0].state).toBe('suspended');

    engine.dispose();
  });

  it('keeps CDN RoomMusic playing without restarting when only the View changes, and fades out on vista', async () => {
    const env = createFakeAudioEnv({ ios: false });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(new ArrayBuffer(2048), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    const engine = new AmbientAudioEngine();
    engine.music.setRoom('space.ocean-line-car');
    await engine.configure(roomWithMusicAndAmbient, null, 0);

    // Desktop mouse pointerdown unlocks immediately and does NOT create iOS <audio> fallback
    env.fireDoc('pointerdown', new env.FakePointerEvent('pointerdown', 'mouse'));
    await vi.waitFor(() => expect(env.createdContexts[0]?.startedSources).toBe(2));
    expect(env.createdAudioEls.length).toBe(0);

    // Changing View in the same Room keeps the RoomMusic source running uninterrupted
    const stoppedBeforeViewSwitch = env.createdContexts[0].stoppedSources;
    const viewSound: SoundManifest = {
      version: 2,
      backgroundPriority: 0,
      sources: [{
        id: 'sea',
        title: 'Sea',
        role: 'background',
        gain: 0.5,
        clips: ['assets/sea.m4a'],
        placement: { type: 'ambient' },
        playback: { type: 'loop' },
      }],
    };
    await engine.configure(roomWithMusicAndAmbient, viewSound, 0.5);
    // Only the ambient source was restarted on configure; RoomMusic was NOT stopped
    expect(env.createdContexts[0].stoppedSources).toBe(stoppedBeforeViewSwitch + 1);

    // Entering Vista mode with keepMusic=true keeps RoomMusic playing while stopping room ambient
    const stoppedBeforeVista = env.createdContexts[0].stoppedSources;
    await engine.configure(null, viewSound, 0.5, true);
    expect(engine.music.activeTrack).toEqual({ title: 'Window on the Sea', kind: 'cdn' });
    expect(engine.music.hasTrack).toBe(true);
    // Only the 1 active room ambient source stopped; RoomMusic was NOT stopped
    expect(env.createdContexts[0].stoppedSources).toBe(stoppedBeforeVista + 1);

    // Explicit clear still fades out
    engine.music.setRoom('');
    await engine.configure(null, viewSound, 0.5);
    expect(engine.music.activeTrack).toBeNull();
    expect(engine.music.hasTrack).toBe(false);

    engine.dispose();
  });

  it('picks a random free-room track for rooms without authored music and avoids immediate repeats', async () => {
    const env = createFakeAudioEnv({ ios: false });
    const fetchMock = vi.fn(() => Promise.resolve(new Response(new ArrayBuffer(2048), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);

    const engine = new AmbientAudioEngine();
    const pool = [
      {
        id: 'cloud-terrace',
        title: 'Cloud Terrace',
        role: 'music' as const,
        gain: 0.3,
        clips: ['assets/cloud-terrace.m4a'],
        placement: { type: 'ambient' as const },
        playback: { type: 'loop' as const, fadeInSeconds: 1, fadeOutSeconds: 0.5 },
      },
      {
        id: 'winter-celesta-waltz',
        title: 'Winter Celesta Waltz',
        role: 'music' as const,
        gain: 0.3,
        clips: ['assets/winter-celesta-waltz.m4a'],
        placement: { type: 'ambient' as const },
        playback: { type: 'loop' as const, fadeInSeconds: 1, fadeOutSeconds: 0.5 },
      },
    ];
    engine.music.setPool(pool);
    expect(engine.music.poolSize).toBe(2);

    // Room with no authored music gets a random track from the pool
    engine.music.setRoomTrack('space.atrium-loft', null);
    const first = engine.music.activeTrack;
    expect(first).not.toBeNull();
    expect(first?.pooled).toBe(true);
    expect(['Cloud Terrace', 'Winter Celesta Waltz']).toContain(first?.title);

    env.fireDoc('pointerdown', new env.FakePointerEvent('pointerdown', 'mouse'));
    await vi.waitFor(() => expect(env.createdContexts[0]?.startedSources).toBe(1));

    // Re-calling setRoomTrack for the same room (e.g. View switch) keeps the same track uninterrupted
    engine.music.setRoomTrack('space.atrium-loft', null);
    expect(engine.music.activeTrack?.title).toBe(first?.title);

    // Switching to another music-less room picks a different pool track (no immediate repeat)
    engine.music.setRoomTrack('space.courtyard-gallery', null);
    const second = engine.music.activeTrack;
    expect(second?.pooled).toBe(true);
    expect(second?.title).not.toBe(first?.title);

    // Switching to a room with its own authored track plays that authored track directly
    engine.music.setRoomTrack('space.cloud-promenade-terrace', pool[0]);
    expect(engine.music.activeTrack).toEqual({ title: 'Cloud Terrace', kind: 'cdn' });

    engine.dispose();
  });
});
