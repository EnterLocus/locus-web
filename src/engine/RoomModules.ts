import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { cdnUrl, disposeObject3D, loadTexture, sharedGltfLoader } from '../core/assets';
import type { OpenModel } from '../core/ModelTransfers';
import { castsModuleShadow, mistLimit, mistScale, moduleTransform } from '../core/moduleLayout';
import { RoomField } from './RoomField';
import { bindSunDepth } from './SunShadow';
import { roofSurvey } from './Weather';
import { addContactShading } from './RoomOcclusion';
import { bindWeatherFinish } from './WeatherFinish';
import type { RoomManifest, RoomModule } from '../types/catalog';

type Light = (on:boolean, disabled:Set<string>, gain:number) => void;
type Layer = { texture: THREE.Texture; scale: {value:number} };

// Both the primary building and its extensions receive the same warm
// response. Sample irradiance after the contact pass to avoid double AO.
export const incidentLight = /* glsl */ `
  vec3 lambert = BRDF_Lambert(material.diffuseColor);
  float amber = 1.-smoothstep(.10,.34,locusIrr.b/max(.0005,locusIrr.r));
  vec3 response = mix(vec3(1.84,1.91,1.62),vec3(2.30,2.10,.92),amber);
  reflectedLight.indirectDiffuse += lambert*locusIrr*response;
`;

function shade(material: THREE.MeshStandardMaterial, layers: Layer[], mist: THREE.Vector4 | undefined) {
  // Distant geometry dissolves into the sky already rendered for this eye.
  // This tracks cloud movement, sunlight, eclipses and any replacement View.
  if (mist) {
    material.userData.locusMist = true;
    material.transparent = true;
    material.depthWrite = true;
    material.forceSinglePass = true;
  }
  const planar = material.userData.locusPlanarXZ;
  material.customProgramCacheKey = () => 'module:' + layers.length + ':' + !!mist + ':' + !!planar;
  material.onBeforeCompile = shader => {
    shader.defines!.LOCUS_BAY = 1;
    shader.vertexShader = 'varying vec3 vBayPoint;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvBayPoint=transformed;');
    if (planar) {
      shader.uniforms.bayPlanar = {value:new THREE.Vector4().fromArray(planar)};
      shader.vertexShader = 'uniform vec4 bayPlanar;\n' + shader.vertexShader.replace(
        '#include <uv_vertex>', `
          #include <uv_vertex>
          if (normal.y>.99) {
            vec2 uvRoom = (instanceMatrix * vec4(position,1.)).xz*bayPlanar.xy + bayPlanar.zw;
            #ifdef USE_MAP
              vMapUv=uvRoom;
            #endif
            #ifdef USE_NORMALMAP
              vNormalMapUv=uvRoom;
            #endif
            #ifdef USE_ROUGHNESSMAP
              vRoughnessMapUv=uvRoom;
            #endif
            #ifdef USE_METALNESSMAP
              vMetalnessMapUv=uvRoom;
            #endif
          }`);
    }
    if (layers.length) {
      shader.uniforms.bayGain = {value:material.userData.locusIndirectGain ?? 1};
      shader.vertexShader = 'attribute vec2 uv1; varying vec2 bayUv;\n' +
        shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nbayUv=uv1;');
      let declarations='uniform float bayGain; varying vec2 bayUv;\n', sum='vec3(0.)';
      layers.forEach(({texture,scale}, i) => {
        shader.uniforms['bayMap'+i] = {value:texture};
        shader.uniforms['bayScale'+i] = scale;
        declarations += 'uniform sampler2D bayMap'+i+'; uniform float bayScale'+i+';\n';
        sum += ' + texture2D(bayMap'+i+',bayUv).rgb * bayScale'+i;
      });
      shader.fragmentShader = declarations + shader.fragmentShader.replace(
        '#include <aomap_fragment>', '#include <aomap_fragment>\n' +
        'vec3 locusIrr = bayGain*(' + sum + ');\n' + incidentLight);
    }
    if (mist) {
      shader.uniforms.bayMist = {value: mist};
      shader.fragmentShader = 'uniform vec4 bayMist;\n' + shader.fragmentShader.replace(
        '#include <fog_fragment>', `
        float range = length(vViewPosition);
        float opacity = 1.-bayMist.w*pow(smoothstep(bayMist.x,bayMist.y,range),bayMist.z);
        #if defined(USE_FOG) && defined(FOG_EXP2)
          // Fade through to the actual cloud field before opaque distance
          // fog can replace the end of the colonnade with a flat triangle.
          float path = fogDensity * range;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, .52*(1.-exp(-path*path)));
          opacity *= exp(-.84*path*path);
        #endif
        gl_FragColor.a *= opacity*smoothstep(.016,.05,opacity);`);
    }
  };
}

export class RoomModules {
  readonly root = new THREE.Group();
  private readonly sources: THREE.Group[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly combined: THREE.BufferGeometry[] = [];
  private readonly lights: Light[] = [];
  private readonly tiles: {root:THREE.Group; field:RoomField; fade?:THREE.Vector4}[] = [];
  private readonly volumes: THREE.Data3DTexture[] = [];
  private readonly batches: {meshes:THREE.InstancedMesh[]; spheres:THREE.Sphere[]}[] = [];
  private readonly visibleRange:number;
  private readonly mist?:THREE.Vector4;

  constructor(private room: RoomManifest) {
    this.root.name = 'Room modules';
    const mist=room.atmosphericMist;
    this.visibleRange=mistLimit(mist);
    if (mist) this.mist=new THREE.Vector4(mist.startDistanceMeters, mist.endDistanceMeters,
      mist.curveExponent ?? 1, mist.maxOpacity ?? 1);
  }

  async load(open: OpenModel[] | undefined, anisotropy: number, cancelled?: () => boolean) {
    // Own all successful decodes, including siblings that finish after a
    // rejected request. Disposal belongs to the same transaction as the Room.
    const tasks = (this.room.repeatableModules ?? []).map(async (tier,i) => {
      const gltf = await (open?.[i]?.() ?? sharedGltfLoader.loadAsync(cdnUrl(tier.sceneUrl)));
      const root = gltf.scene;
      this.sources.push(root);
      if (cancelled?.()) throw new Error('Cancelled');
      const layers: Layer[] = [];
      const baked = tier.bakedIndirect;
      if (baked) {
        const maps = baked.layers.length ? baked.layers : baked.image ? [{...baked.image, luminaireGroupID:''}] : [];
        for (const map of maps) {
          const texture = await loadTexture(map.url,{srgb:true,flipY:false});
          this.textures.push(texture);
          if (cancelled?.()) throw new Error('Cancelled');
          const scale = {value:0};
          layers.push({texture,scale});
          this.lights.push((on,disabled,gain) => {
            scale.value = on && !disabled.has(map.luminaireGroupID) ? gain*baked.irradianceScale : 0;
          });
        }
      }
      this.place(tier,root,layers,anisotropy);
    });
    const outcomes = await Promise.allSettled(tasks);
    for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  }

  private place(tier:RoomModule, root:THREE.Group, layers:Layer[], anisotropy:number) {
    // Sample the exported template once, before batching. Surveying the
    // entire kilometre in one grid would erase columns and roof edges.
    const group = new THREE.Group();
    this.root.add(group);
    const cutoff=tier.shadowCutoffMeters ?? 30;
    const center=new THREE.Vector3(...this.room.bounds.min).lerp(new THREE.Vector3(...this.room.bounds.max),.5);
    const fade=cutoff>0 && !tier.poses.some(p=>p.castShadow===true)
      ? new THREE.Vector4(center.x,center.y,center.z,cutoff) : undefined;
    this.tiles.push({root:group, field:new RoomField(tier.bounds,root),fade});
    const poses: THREE.Matrix4[][] = [[],[]];
    for (const pose of tier.poses) {
      poses[castsModuleShadow(this.room,tier,pose) ? 1 : 0].push(moduleTransform(pose));
    }
    const bounds = new THREE.Box3(new THREE.Vector3(...tier.bounds.min),new THREE.Vector3(...tier.bounds.max));
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const clusters = poses.map(transforms => ({
      meshes: [] as THREE.InstancedMesh[], spheres: transforms.map(matrix=>sphere.clone().applyMatrix4(matrix)),
    }));
    this.batches.push(...clusters);
    const bulbs = new Map<THREE.Material,string>();
    for (const binding of tier.luminaireBindings) {
      for (const name of binding.entities) root.getObjectByName(name)?.traverse(node => {
        if (node instanceof THREE.Mesh) bulbs.set(node.material,binding.luminaireGroupID);
      });
    }
    // All copies of one material share the tier's lightmap and transforms.
    // Bake the export hierarchy once, including the USD-to-glTF root basis.
    root.updateMatrixWorld(true);
    const batches = new Map<THREE.MeshStandardMaterial,THREE.BufferGeometry[]>();
    root.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const mat = node.material as THREE.MeshStandardMaterial;
      if (!mat.isMeshStandardMaterial) throw new Error('Expected a static PBR module');
      let parts = batches.get(mat);
      if (!parts) batches.set(mat,parts=[]);
      // Multiple USD nodes may reference the same accessor.
      parts.push(node.geometry.clone().applyMatrix4(node.matrixWorld));
    });
    for (const [mat,parts] of batches) {
      const geo = parts.length===1 ? parts[0] : mergeGeometries(parts);
      if (!geo) throw new Error('Inconsistent module vertex attributes');
      this.combined.push(geo);
      for (const map of [mat.map,mat.roughnessMap,mat.normalMap]) if (map) map.anisotropy = anisotropy;
      const circuit = bulbs.get(mat);
      if (circuit) {
        const power = mat.emissiveIntensity;
        this.lights.push((on,disabled,gain) => {
          mat.emissiveIntensity = on && !disabled.has(circuit) ? Math.min(8,power*gain**.6) : 0;
        });
      }
      const baked = mat.userData.locusBakedIndirect && geo.hasAttribute('uv1');
      shade(mat,baked ? layers : [],this.mist);
      for (const transforms of poses) {
        if (!transforms.length) continue;
        const mesh = new THREE.InstancedMesh(geo,mat,transforms.length);
        transforms.forEach((matrix,i) => mesh.setMatrixAt(i,matrix));
        mesh.castShadow = transforms === poses[1];
        mesh.receiveShadow = mesh.castShadow;
        mesh.name = tier.id + '/' + mat.name;
        mesh.renderOrder = -2;
        mesh.computeBoundingSphere();
        clusters[mesh.castShadow ? 1 : 0].meshes.push(mesh);
        group.add(mesh);
      }
    }
  }

  bindSurfaces(weather:Record<string,THREE.IUniform>, water:THREE.Vector4, level:{value:number},
               bounce:THREE.Vector4, colour:THREE.Vector3, sun:THREE.DirectionalLight) {
    for (const {root,field,fade} of this.tiles) {
      const {texture,bounds} = roofSurvey(field);
      this.textures.push(texture);
      this.volumes.push(addContactShading(root,field,water,level,bounce,colour).volume);
      bindWeatherFinish(root,{...weather,uRoof:{value:texture},uRoofBounds:{value:bounds}});
      bindSunDepth(root,sun,fade);
    }
    this.tiles.length=0;
  }

  updateVisibility(eye:THREE.Vector3, density:number, farClip:number) {
    const mist=this.room.atmosphericMist;
    if (!mist || !this.mist) return;
    const scale=mistScale(mist.endDistanceMeters, farClip);
    this.mist.x=mist.startDistanceMeters*scale;
    this.mist.y=mist.endDistanceMeters*scale;
    const limit=Math.min(this.visibleRange*scale, density>0 ? 2.5/density : Infinity);
    // Trim only a wholly invisible suffix in authored order. No instance
    // buffer rewrites, and flying out restores the distant tiles.
    for (const {meshes,spheres} of this.batches) {
      let count=spheres.length;
      while (count && spheres[count-1].distanceToPoint(eye)>limit) count--;
      for (const mesh of meshes) mesh.count=count;
    }
  }

  setLights(on:boolean, disabled:Set<string>, gain:number) {
    for (const light of this.lights) light(on,disabled,gain);
  }

  dispose() {
    this.root.removeFromParent();
    for (const {meshes} of this.batches) for (const mesh of meshes) mesh.dispose();
    for (const v of this.volumes) v.dispose();
    for (const g of this.combined) g.dispose();
    for (const root of this.sources) disposeObject3D(root);
    for (const t of this.textures) t.dispose();
  }
}
