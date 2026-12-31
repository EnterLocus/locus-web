import type { GlideSettings } from '../core/Glide';

// Keep desktop, touch and the headset panel in sync without putting
// comfort preferences into a shared Scene.
export const glideGroups = [
  { key: 'motion', title: 'Travel', options: [['smooth','Continuous'], ['steps','In steps']] },
  { key: 'course', title: 'Steering', options: [['stepped','15° steps'], ['locked','Locked']] },
  { key: 'speed', title: 'Speed', options: [['slow','Slow'], ['medium','Medium'], ['fast','Fast']] },
] as const;

export const glideSwitches = [
  {key:'vignette', title:'Comfort vignette', attribute:'vignette'},
  {key:'autoSteps', title:'Follow stairs', attribute:'auto-steps'},
] as const;

export const steeringHint = (s:GlideSettings) => s.course === 'locked'
  ? 'Look around freely. Release and move again to change direction.'
  : 'Looking around keeps your course. Hold a new direction to steer.';

export const paceTitle = (s:GlideSettings) => s.motion === 'steps' ? 'Step size' : 'Speed';
export const paceValue = (s:GlideSettings, value:string, label:string) => s.motion !== 'steps'
  ? label : value === 'fast' ? '110 cm' : value === 'medium' ? '65 cm' : '35 cm';
