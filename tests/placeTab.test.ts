import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrivalCover } from '../src/core/scenes';

describe('Places across visits',()=>{
  afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});

  it('does not trust a stale tab or reopen the Seat shortcut as a Places panel',async()=>{
    vi.stubGlobal('localStorage',{getItem:()=> 'seats'});
    const {lastPlaceTab}=await import('../src/core/placeTab');
    expect(lastPlaceTab()).toBe('scenes');
  });

  it('remembers selections in memory when persistent storage is unavailable',async()=>{
    const denied=()=>{throw new Error('Storage disabled');};
    vi.stubGlobal('localStorage',{getItem:denied,setItem:denied});
    const {lastPlaceTab,rememberPlaceTab}=await import('../src/core/placeTab');
    expect(lastPlaceTab()).toBe('scenes');
    rememberPlaceTab('rooms');
    expect(lastPlaceTab()).toBe('rooms');
    rememberPlaceTab('views');
    expect(lastPlaceTab()).toBe('views');
  });

  it('previews a named scene rather than an unrelated time of day on the bare View',()=>{
    const args=['space.horizon-atelier','destination.black-hole-ring'] as const;
    expect(arrivalCover(...args,'?scene=event-horizon')).toBe('./places/event-horizon.webp');
    expect(arrivalCover(...args,'?scene=event-horizon&view='+args[1])).toBeUndefined();
    expect(arrivalCover(...args,'?scene=fireworks')).toBeUndefined();
    expect(arrivalCover('space.hilltop-villa','destination.tropical-shallow-bay','?scene=hilltop-starmine'))
      .toBe('./places/fireworks.webp');
  });
});
