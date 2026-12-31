import { synthesize, voices, type Sound } from './pyroField';

// Keep convolution and envelope synthesis outside the XR render loop.
for(const kind of ['break','lift','fan','glitter'] as Sound[]) {
  const samples=Array.from({length:voices[kind]},(_,variant)=>synthesize(kind,variant));
  self.postMessage({kind,samples},{transfer:samples.map(clip=>clip.buffer)});
}
