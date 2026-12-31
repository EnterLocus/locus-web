import { describe,expect,it } from 'vitest';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bindWeatherFinish } from '../src/engine/WeatherFinish';
import { roofCorners } from '../src/engine/Weather';
import { scalarField, flameField } from '../src/engine/ScalarField';
import { bindSunDepth, useDepthComparison } from '../src/engine/SunShadow';

describe('Surface light and shelter',()=>{
  it('measures opposite glazing edges on both sides of a corner sharing one glass material',()=>{
    const root = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({ transparent:true, opacity:.048 });
    glass.userData.locusArchitecturalGlass = true;
    const front = new THREE.Mesh(new THREE.BoxGeometry(1,1.35,.006), glass);
    const side = new THREE.Mesh(new THREE.BoxGeometry(.01,1.35,2), glass);
    const curved = new THREE.Mesh(new THREE.BoxGeometry(.01,1.35,1), glass.clone());
    curved.material.userData.locusRainPath = true;
    root.add(front, side, curved);
    root.rotation.y = Math.PI / 5;
    root.scale.set(2,2,1.5);
    root.updateMatrixWorld(true);
    bindWeatherFinish(root,{});
    for (const [mesh, width] of [[front,2],[side,3]] as const) {
      const d = mesh.geometry.getAttribute('frameDistance');
      expect(d.itemSize).toBe(4);
      for(let i=0;i<d.count;i++){
        expect(d.getX(i)+d.getY(i)).toBeCloseTo(width,5);
        expect(d.getZ(i)+d.getW(i)).toBeCloseTo(2.7,5);
        expect(Math.min(d.getX(i),d.getY(i))).toBeCloseTo(0);
      }
    }
    expect(curved.geometry.hasAttribute('frameDistance')).toBe(false);
  });

  it.each([true,false])('locates clear edges in a combined corner railing, indexed %s', indexed => {
    const root = new THREE.Group();
    const glass = new THREE.MeshStandardMaterial({transparent:true,opacity:.048});
    glass.userData.locusArchitecturalGlass = true;
    // Each box splits the edge vertices across the cut, front and back faces.
    const parts = [new THREE.BoxGeometry(.5,1.03,.012), new THREE.BoxGeometry(.012,1,2).translate(4,3,-3)];
    const geometry = mergeGeometries(indexed ? parts : parts.map(g => g.toNonIndexed()));
    root.add(new THREE.Mesh(geometry,glass));
    bindWeatherFinish(root,{});
    const d = geometry.getAttribute('frameDistance');
    for (let i=0;i<d.count;i++) {
      const first=i<d.count/2;
      expect(d.getX(i)+d.getY(i)).toBeCloseTo(first ? .5 : 2,5);
      expect(d.getZ(i)+d.getW(i)).toBeCloseTo(first ? 1.03 : 1,5);
    }
  });

  it('keeps each roof height and open side separate until the visibility comparison',()=>{
    const width=3,depth=2,roof=new Float32Array([1,2,-1000,4,5,6]);
    const data=roofCorners({width,depth,roof});
    const at=(x:number,y:number)=> x<0||x>=width||y<0||y>=depth ? -1000 : roof[x+width*y];
    for (let y=0;y<=depth;y++) {
      for(let x=0;x<=width;x++){
        const offset=(y*(width+1)+x)*4;
        expect(Array.from(data.subarray(offset,offset+4))).toEqual([
          at(x-1,y-1),at(x,y-1),at(x-1,y),at(x,y),
        ]);
      }
    }
    expect(roofCorners({width:1,depth:1,roof:new Float32Array([0])}).filter(x=>x===0)).toHaveLength(4);
  });

  it('shares immutable samples but keeps texture disposal local to each surface',()=>{
    for (const make of [scalarField,flameField]) {
      const a=make(),b=make();
      expect(a===b).toBe(false);
      expect(a.image.data).toBe(b.image.data);
      expect(a.wrapS).toBe(THREE.RepeatWrapping);
      expect(a.minFilter).toBe(THREE.LinearFilter);
      expect(a.generateMipmaps).toBe(false);
      a.dispose();
      b.dispose();
    }
  });

  it('uses the real directional depth attachment while retaining the packed colour target',()=>{
    const light=new THREE.DirectionalLight();
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
    mesh.receiveShadow=true;
    const before=mesh.material.customProgramCacheKey();
    bindSunDepth(mesh,light);
    expect(mesh.material.customProgramCacheKey()).toBe(before);
    light.shadow.mapSize.set(1024,1024);
    useDepthComparison(light.shadow);
    bindSunDepth(mesh,light);
    const rt=light.shadow.map!;
    expect(rt.texture).toBeInstanceOf(THREE.Texture);
    expect(rt.depthTexture?.compareFunction).toBe(THREE.LessEqualCompare);
    expect(rt.depthTexture?.image.width).toBe(1024);
    const shader={uniforms:{},fragmentShader:THREE.ShaderLib.standard.fragmentShader} as Parameters<typeof mesh.material.onBeforeCompile>[0];
    mesh.material.onBeforeCompile(shader,{} as THREE.WebGLRenderer);
    expect(shader.uniforms.uSunDepth.value).toBe(rt.depthTexture);
    expect(shader.fragmentShader).toContain('sunShadow( directionalLightShadow.shadowMapSize');
    expect(shader.fragmentShader).not.toContain('getShadow( directionalShadowMap[ i ]');
    light.shadow.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  });
});
