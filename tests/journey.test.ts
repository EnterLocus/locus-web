import { describe, it, expect } from 'vitest';
import { availableJourney, journeyTime, readJourney } from '../src/core/journey';
import type { ViewManifest, CatalogData } from '../src/types/catalog';

const view = {
  id:'destination.route', midground:{animationNames:['pass']},
  ambientAnimations:[{id:'pass',speedRange:[.5,1.5],defaultSpeed:1,isEnabledByDefault:false}],
} as ViewManifest;

describe('Authored journeys', () => {
  it('can only board a published pairing with a matching animation', () => {
    const catalog = {
      rooms:[{id:'space.cab'}], views:[view],
      journeys:[{roomId:'withheld',viewId:'destination.route'},{roomId:'space.cab',viewId:'destination.route'}],
    } as CatalogData;
    expect(availableJourney(catalog)).toEqual({room:catalog.rooms[0],view});
    expect(availableJourney({...catalog, rooms:[]})).toBeUndefined();
    expect(availableJourney({...catalog, views:[]})).toBeUndefined();
    expect(availableJourney({...catalog, views:[{...view,midground:null}]})).toBeUndefined();
    expect(readJourney({...view,ambientAnimations:[{...view.ambientAnimations![0],id:'other'}]})).toBeUndefined();
  });
  it('honours author defaults and clamps shared clocks to the supported range', () => {
    const parse=(params:string)=>readJourney(view,new URLSearchParams(params));
    expect(parse('')).toEqual({time:0,speed:1,paused:true});
    expect(parse('at=71.8&speed=.12&hold=0')).toEqual({time:71.8,speed:.5,paused:false});
    expect(parse('speed=4&at=-2&hold=1')).toEqual({time:0,speed:1.5,paused:true});
    expect(parse('speed=Infinity&at=invalid')).toEqual({time:0,speed:1,paused:true});
    expect(journeyTime(239.99)).toBe('3:59');
    expect(journeyTime(240)).toBe('4:00');
  });
});
