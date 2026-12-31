import { hasNightSky, hasSurf, hasWeather, isTimedSky, type Cycle } from '../core/atmosphere';
import type { LocusEngine } from '../engine/LocusEngine';

export type Action = [title: string, action: () => void, active?: boolean];
export type Setting = [label: string, choices: Action[]];

/** Build only while the corresponding binocular panel is visible. All paths
 * use the same engine actions as the 2D HUD, including the paused states. */
export function roomSettings(e: LocusEngine): Setting[] {
  const room = e.getCurrentRoom(),
    s = e.getState();
  if (!room) return [];
  const rows: Setting[] = [];
  if (s.vista) return [['View only', [['Show room', () => e.setVista(false)]]]];
  rows.push([
    'Room lights',
    [
      ['Auto', () => e.setLightMode('auto'), s.lightMode === 'auto'],
      ['On', () => e.setLightMode('on'), s.lightMode === 'on'],
      ['Off', () => e.setLightMode('off'), s.lightMode === 'off'],
    ],
  ]);
  rows.push([
    'Brightness',
    [
      ['Dimmer', () => e.setRoomEV(s.roomEV - 0.5)],
      [s.roomEV.toFixed(1) + ' EV', () => e.setRoomEV(0), s.roomEV === 0],
      ['Brighter', () => e.setRoomEV(s.roomEV + 0.5)],
    ],
  ]);
  for (const control of room.interactiveStates) {
    const state = s.interactiveStates[control.id] ?? control.defaultStateID;
    rows.push([
      control.displayName,
      control.states.map((option) => [
        option.displayName,
        () => e.setInteractiveState(control.id, option.id),
        state === option.id,
      ]),
    ]);
  }
  const lights = room.lighting.luminaireGroups;
  for (let i = 0; i < lights.length; i += 2) {
    rows.push([
      'Lamps',
      lights.slice(i, i + 2).map((light) => [
        light.displayName,
        () => {
          if (!s.lightsOn) e.setLightsOn(true);
          if (s.lightsOn || s.disabledLuminaires.includes(light.id)) e.toggleLuminaire(light.id);
        },
        s.lightsOn && !s.disabledLuminaires.includes(light.id),
      ]),
    ]);
  }
  return rows;
}

export function outdoorSettings(e: LocusEngine): Setting[] {
  const view = e.getCurrentView(),
    s = e.getState(),
    a = s.air;
  const rows: Setting[] = [];
  if (!view) return [];
  if (isTimedSky(a.sky)) {
    const aim = (progress: number, playing = false) => {
      if (playing && !s.motionEnabled) e.setMotionEnabled(true);
      e.setAtmosphere({ progress, playing });
      e.focusSky(a.sky);
    };
    if (a.sky === 'fireworks') {
      rows.push([
        'Fireworks',
        [
          ['Restart', () => aim(0, true)],
          ['Willow', () => aim(0.27, true)],
          ['Finale', () => aim(0.88, true)],
        ],
      ]);
    } else {
      rows.push([
        'Eclipse',
        [
          ['Ingress', () => aim(0.16)],
          ['Totality', () => aim(0.5)],
          ['Exit', () => aim(0.84)],
          ['Replay', () => aim(0, true)],
        ],
      ]);
    }
  } else {
    if (hasWeather(view)) {
      rows.push([
        'Weather',
        [
          ['Clear', () => e.setAtmosphere({ weather: 'clear' }), a.weather === 'clear'],
          ['Rain', () => e.setAtmosphere({ weather: 'rain' }), a.weather === 'rain'],
          ['Snow', () => e.setAtmosphere({ weather: 'snow' }), a.weather === 'snow'],
        ],
      ]);
      if (a.weather !== 'clear') {
        rows.push([
          'Intensity',
          [
            ['Drizzle', () => e.setAtmosphere({ amount: 0.22 }), a.amount < 0.4],
            ['Medium', () => e.setAtmosphere({ amount: 0.55 }), a.amount >= 0.4 && a.amount < 0.8],
            ['Heavy', () => e.setAtmosphere({ amount: 1 }), a.amount >= 0.8],
          ],
        ]);
      }
    }
    if (view.environment.sunPath) {
      const cycle = (value: Cycle, title: string): Action => [
        title,
        () => {
          if (value && !s.motionEnabled) e.setMotionEnabled(true);
          e.setAtmosphere({ cycle: value });
        },
        a.cycle === value,
      ];
      rows.push(['Day cycle', [cycle(0, 'Still'), cycle(120, '2 min'), cycle(600, '10 min'), cycle(86400, '24 h')]]);
    }
    if (hasNightSky(view)) {
      const phase = (value: number, title: string): Action => [
        title,
        () => {
          e.setAtmosphere({ sky: 'moon', illumination: value });
          e.focusSky('moon');
        },
        a.sky === 'moon' && Math.abs(a.illumination - value) < 0.01,
      ];
      rows.push([
        'Moon phase',
        [phase(0.16, 'Crescent'), phase(0.5, 'Half'), phase(0.84, 'Gibbous'), phase(1, 'Full')],
      ]);
    }
  }
  if (hasSurf(view)) {
    rows.push([
      'Swell',
      [
        ['Gentle', () => e.setAtmosphere({ swell: 0.35 }), a.swell < 0.72],
        ['Rolling', () => e.setAtmosphere({ swell: 1 }), a.swell >= 0.72 && a.swell <= 1.34],
        ['Strong', () => e.setAtmosphere({ swell: 1.8 }), a.swell > 1.34],
      ],
    ]);
  }
  if (!isTimedSky(a.sky) && view.environment.sunPath?.daySky) {
    rows.push([
      'Sun path',
      [
        ['Summer', () => e.setAtmosphere({ arc: 'summer' }), a.arc === 'summer'],
        ['Equinox', () => e.setAtmosphere({ arc: 'equinox' }), a.arc === 'equinox'],
        ['Winter', () => e.setAtmosphere({ arc: 'winter' }), a.arc === 'winter'],
        ['Original', () => e.setAtmosphere({ arc: 'authored' }), a.arc === 'authored'],
      ],
    ]);
  }
  if (!rows.length) rows.push(['Animation', motion(e)]);
  return rows;
}

function motion(e: LocusEngine): Action[] {
  const s = e.getState();
  return [[s.motionEnabled ? 'Pause motion' : 'Resume motion', () => e.setMotionEnabled(!s.motionEnabled)]];
}

export function playbackSettings(e: LocusEngine): Setting[] {
  const s = e.getState();
  const volume = (v: number): Action => [
    Math.round(v * 100) + '%',
    () => {
      e.setSoundVolume(v);
      if (!s.soundEnabled) e.setSoundEnabled(true);
    },
    s.soundEnabled && Math.abs(s.soundVolume - v) < 0.01,
  ];
  const music = (v: number): Action => [
    Math.round(v * 100) + '%',
    () => {
      e.setMusicVolume(v);
      if (v && !s.soundEnabled) e.setSoundEnabled(true);
    },
    Math.abs(s.musicVolume - v) < 0.01,
  ];
  const playback: Setting[] = [
    [
      'Sound',
      [
        ['On', () => e.setSoundEnabled(true), s.soundEnabled],
        ['Off', () => e.setSoundEnabled(false), !s.soundEnabled],
      ],
    ],
    ['Ambient sound', [volume(0.25), volume(0.5), volume(0.75), volume(1)]],
  ];
  if (e.music?.hasTrack || e.music?.stored?.size) {
    playback.push(['Room music', [music(0), music(0.25), music(0.55), music(1)]]);
  }
  if (typeof e.getVrPreset === 'function' && typeof e.setVrPreset === 'function') {
    const preset = e.getVrPreset();
    playback.push([
      'VR quality',
      [
        ['Smooth', () => e.setVrPreset('smooth'), preset === 'smooth'],
        ['Balanced', () => e.setVrPreset('balanced'), preset === 'balanced'],
        ['Detail', () => e.setVrPreset('detail'), preset === 'detail'],
      ],
    ]);
  }
  playback.push(['Animation', motion(e)]);
  return playback;
}
