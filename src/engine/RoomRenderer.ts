import { poolMirrors } from './PoolMirror';
import type { SkyReflection } from './SkyReflection';
import type { OpenModel } from '../core/ModelTransfers';
import { RoomPoseRig } from './RoomPoseRig';
import { incidentLight, RoomModules } from './RoomModules';
import { RoomField } from './RoomField';
import { bindHearthGloss } from './HearthGloss';
import { burnerBed } from './BurnerBed';
import { tableLight } from './TableLight';
import { surfaceLight } from './SurfaceLight';
import { separateEmitters } from './EmitterMaterials';
import { shadeFirewood } from './Charcoal';
import type { captureInterior } from './MetalProbe';
import type { RoomOcclusion } from './RoomOcclusion';
import * as THREE from 'three';
import type { BakedIndirectSpec, LuminaireGroup, RoomManifest, Vec3 } from '../types/catalog';
import { cdnUrl, disposeObject3D, loadImageElement, loadTexture, sharedGltfLoader } from '../core/assets';
import { kelvinToLinearRGB } from '../core/coordinates';
import { createWaterRegion, type WaterInstance } from './WaterAndFire';
import { createFireEffect, type FireInstance } from './FireSimulation';

interface LoadedLightmapLayer {
  groupId: string;
  width: number;
  height: number;
  linearRgb: Float32Array;
}

interface EmissiveBinding {
  material: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  baseIntensity: number;
  hasEmissiveMap: boolean;
  targetIntensity: number;
  fireEffectId?: string;
}

interface ProxyLightBinding {
  light: THREE.Light;
  baseIntensity: number;
  nearTeleportIDs?: string[];
}

interface LuminaireRuntime {
  group: LuminaireGroup;
  emissives: EmissiveBinding[];
  proxies: ProxyLightBinding[];
}

export interface StagedRoom {
  room: RoomManifest;
  group: THREE.Group;
  sceneRoot: THREE.Object3D;
  field: RoomField;
  modules?: RoomModules;
  poses: RoomPoseRig;
  occlusion?: RoomOcclusion;
  mirrors?: ReturnType<typeof poolMirrors>;
  interior?: ReturnType<typeof captureInterior>;
  mixer: THREE.AnimationMixer | null;
  linkedActions: Map<THREE.AnimationAction, string>;
  instruments: { needle: THREE.Object3D; axis: THREE.Vector3; zero: number; radiansPerKmh: number }[];
  speedKmh: number;
  indicatedKmh: number;
  luminaires: LuminaireRuntime[];
  emissivesByEntity: Map<string, EmissiveBinding[]>;
  bakedSpec: BakedIndirectSpec | null;
  contact: THREE.Texture | null;
  bakedLayers: LoadedLightmapLayer[];
  bakedSingle: LoadedLightmapLayer | null;
  bakedTexture: THREE.DataTexture | null;
  bakedHalfBuffer: Uint16Array | null;
  bakedSumBuffer: Float32Array | null;
  bakedWidth: number;
  bakedHeight: number;
  bakedScaleUniform: { value: number };
  bakedMapUniform: { value: THREE.Texture | null };
  tableLight?: ReturnType<typeof tableLight>;
  surfaceLight?: ReturnType<typeof surfaceLight>;
  lastBakedMaskKey: string | null;
  waterInstances: WaterInstance[];
  fireInstances: Map<string, FireInstance>;
  updateFuel: (() => void)[];
  dispose: () => void;
}

export class RoomRenderer {
  public readonly root = new THREE.Group();
  private active: StagedRoom | null = null;

  constructor() {
    this.root.name = 'LocusRoomRoot';
  }

  /**
   * Loads and prepares a complete Room off-scene into an isolated StagedRoom.
   * Never touches or clears the currently rendered Room — if loading fails or is cancelled,
   * the previous Room stays 100% intact.
   */
  public async prepare(
    room: RoomManifest,
    options: {
      envPano: THREE.Texture | null;
      envYaw: number;
      sunDir: Vec3;
      sunColor: Vec3;
      skyTint: Vec3;
      maxAnisotropy: number;
      renderer?: THREE.WebGLRenderer | null;
      isMobileOrXR?: boolean;
      initialControls?: Record<string,string>;
      openModel?: OpenModel;
      openModules?: OpenModel[];
      isCancelled?: () => boolean;
    },
  ): Promise<StagedRoom> {
    const group = new THREE.Group();
    group.name = `RoomStage_${room.id}`;

    const waterInstances: WaterInstance[] = [];
    const fireInstances = new Map<string, FireInstance>();
    const contact: { value: THREE.Texture | null } = { value:null };
    let bakedTexture: THREE.DataTexture | null = null;
    let sceneRoot: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;

    const modules = room.repeatableModules?.length ? new RoomModules(room) : undefined;
    const cleanupPartial = () => {
      modules?.dispose();
      if (mixer) {
        mixer.stopAllAction();
        mixer = null;
      }
      if (sceneRoot) {
        group.remove(sceneRoot);
        disposeObject3D(sceneRoot);
        sceneRoot = null;
      }
      for (const w of waterInstances) {
        group.remove(w.mesh);
        w.dispose();
      }
      waterInstances.length = 0;
      for (const fire of fireInstances.values()) {
        group.remove(fire.group);
        fire.dispose();
      }
      fireInstances.clear();
      contact.value?.dispose();
      contact.value = null;
      if (bakedTexture) {
        bakedTexture.dispose();
        bakedTexture = null;
      }
    };

    try {
      const gltf = await (options.openModel?.() ?? sharedGltfLoader.loadAsync(cdnUrl(room.sceneUrl)));
      if (options.isCancelled?.()) {
        disposeObject3D(gltf.scene);
        throw new Error('Cancelled');
      }

      sceneRoot = gltf.scene;
      sceneRoot.name = `RoomScene_${room.id}`;
      group.add(sceneRoot);
      group.updateMatrixWorld(true);

      const fuels = new Set<THREE.MeshStandardMaterial>();
      const instruments: StagedRoom['instruments'] = [];
      const objByName = new Map<string, THREE.Object3D[]>();
      sceneRoot.traverse((obj) => {
        const dial = obj.userData.locusSpeedometer;
        if (dial) instruments.push({
          needle:obj, axis:new THREE.Vector3().fromArray(dial.axis).normalize(),
          zero:dial.zero, radiansPerKmh:dial.radiansPerKmh,
        });
        if (!obj.name) return;
        const arr = objByName.get(obj.name) ?? [];
        arr.push(obj);
        objByName.set(obj.name, arr);
      });

      const resolveEntities = (names: string[]): THREE.Object3D[] => {
        const out: THREE.Object3D[] = [];
        for (const n of names) {
          const direct = objByName.get(n);
          if (direct) {
            out.push(...direct);
            continue;
          }
          const meshAlias = objByName.get(`${n}_Mesh`);
          if (meshAlias) out.push(...meshAlias);
        }
        return out;
      };

      const circuits = room.lighting.luminaireGroups.map(group =>
        resolveEntities([...(group.entities ?? []), ...(group.illuminatedEntities ?? [])]));
      const interactiveEmitters = new Set<string>();
      for (const ctrl of room.interactiveStates) {
        for (const state of ctrl.states) {
          for (const em of state.emissives ?? []) interactiveEmitters.add(em.entityName);
        }
      }
      for (const name of interactiveEmitters) circuits.push(resolveEntities([name]));
      separateEmitters(sceneRoot, circuits);

      const bakedSpec = room.lighting.bakedIndirect ?? null;
      const bakedMode = bakedSpec?.mode ?? 'irradiance';
      const bakedScaleUniform = { value: 0.0 };
      const bakedMapUniform: { value: THREE.Texture | null } = { value: null };

      const bakedObjSet = new Set<THREE.Object3D>();
      if (bakedSpec?.entities?.length) {
        for (const rootObj of resolveEntities(bakedSpec.entities)) {
          rootObj.traverse((c) => bakedObjSet.add(c));
        }
      }

      const softenedSet = new Set<THREE.Object3D>();
      for (const rootObj of resolveEntities(room.rendering?.softenedReflectionEntities ?? [])) {
        rootObj.traverse((c) => softenedSet.add(c));
      }

      const patchedMats = new Set<THREE.Material>();
      sceneRoot.traverse((obj) => {
        if (!(obj as THREE.Mesh).isMesh) return;
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const hasUV1 = Boolean(mesh.geometry.attributes.uv1);
        const isBakedObj = bakedObjSet.has(mesh) || Boolean(mesh.userData?.locusBakedIndirect);

        let castsShadow = false;
        for (const mat of mats) {
          if (!mat) continue;
          const std = mat as THREE.MeshStandardMaterial;
          // Culling closed upholstery for the eye must not change which
          // faces block the sun, in particular along piping and hems.
          if (std.userData.locusTwoSidedShadow) std.shadowSide = THREE.DoubleSide;
          // Transparent black carriers with only an emissive map encode
          // light in the air. Blending them as frosted glazing makes a
          // solid grey tube, even while the luminaire is switched off.
          if (std.isMeshStandardMaterial && std.transparent && std.emissiveMap &&
              !std.map && std.color.r+std.color.g+std.color.b < .001) {
            if (!patchedMats.has(std)) {
              patchedMats.add(std);
              std.blending = THREE.AdditiveBlending;
              std.depthWrite = false;
              std.side = THREE.FrontSide;
              std.onBeforeCompile = shader => {
                shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
                  float depthThrough = abs(dot(normal,normalize(vViewPosition)));
                  diffuseColor.a *= .75 * smoothstep(.02,.68,depthThrough);
                  outgoingLight = totalEmissiveRadiance;
                  #include <opaque_fragment>
                `);
              };
            }
            mesh.renderOrder = 2;
            continue;
          }
          if (std.isMeshStandardMaterial && std.userData?.locusCharredFuel) fuels.add(std);
          const isArchGlass = Boolean(std.userData?.locusArchitecturalGlass);
          const isGlass = isArchGlass || std.transparent || std.opacity < 0.96;

          // Clear panes transmit the direct sun. Giving them opaque
          // shadow silhouettes leaves an otherwise sunlit window black.
          if (!isGlass || (isArchGlass && std.roughness >= .16)) castsShadow = true;
          if (isGlass) {
            std.depthWrite = false;
            mesh.renderOrder = 3;
            if (isArchGlass) {
              const rough = std.roughness ?? 0.04;
              if (rough < 0.16) {
                // Physical clear architectural glass: dark neutral body + very low base alpha (~4.5%)
                // so outdoor decks, furniture, and views stay crystal clear instead of milky gray haze.
                std.color.setRGB(0.05, 0.07, 0.09);
                std.opacity = Math.min(std.opacity, 0.048);
                std.roughness = Math.min(rough, 0.04);
                std.metalness = 0.0;
                std.envMapIntensity = softenedSet.has(mesh) ? 0.25 : 0.65;
                std.side = THREE.FrontSide;
              } else {
                // Frosted architectural glass keeps softer translucency
                std.opacity = Math.min(std.opacity, 0.32);
                std.envMapIntensity = softenedSet.has(mesh) ? 0.3 : 0.55;
                std.side = THREE.DoubleSide;
              }
            }
          }

          if (softenedSet.has(mesh) && !isGlass) {
            std.envMapIntensity = 0.45;
          }

          if (std.map) std.map.anisotropy = options.maxAnisotropy;
          if (std.normalMap) std.normalMap.anisotropy = options.maxAnisotropy;
          if (std.roughnessMap) std.roughnessMap.anisotropy = options.maxAnisotropy;

          if (
            bakedSpec &&
            hasUV1 &&
            (isBakedObj || Boolean(std.userData?.locusBakedIndirect)) &&
            !patchedMats.has(std) &&
            std.isMeshStandardMaterial
          ) {
            patchedMats.add(std);
            this.patchBakedIndirectMaterial(std, bakedMode, bakedMapUniform, bakedScaleUniform,
              contact, Boolean(mesh.userData.locusDecal));
          }
        }

        // The exterior is often much more expensive to shade than a wall.
        // Establish Room depth first, regardless of which assets loaded first.
        // Preserve the authored ordering of windows, overlays and controls.
        if (mesh.renderOrder === 0 && mats.every(m => m.depthWrite && !m.transparent)) {
          mesh.renderOrder = -3;
        }
        mesh.castShadow = castsShadow;
        mesh.receiveShadow = castsShadow;
      });

      const illuminateProps = bakedSpec && bakedMode === 'irradiance'
        ? surfaceLight(sceneRoot, patchedMats, bakedScaleUniform) : undefined;
      const luminaires = this.buildLuminaires(room, group, resolveEntities);

      const burners = new Set<THREE.MeshStandardMaterial>();
      const emissivesByEntity = new Map<string, EmissiveBinding[]>();
      for (const ctrl of room.interactiveStates) {
        const linkedFireId =
          ctrl.kind === 'fire'
            ? ctrl.states.find((s) => (s.particleEffects?.length ?? 0) > 0)?.particleEffects?.[0]?.particleEffectID
            : undefined;
        for (const st of ctrl.states) {
          for (const em of st.emissives ?? []) {
            if (!emissivesByEntity.has(em.entityName)) {
              const list = this.collectEmissives(resolveEntities([em.entityName]));
              if (linkedFireId) {
                for (const b of list) {
                  b.fireEffectId = linkedFireId;
                  if (!b.hasEmissiveMap && !b.material.map) burners.add(b.material);
                }
              }
              emissivesByEntity.set(em.entityName, list);
            }
          }
        }
      }

      // Load baked indirect lightmap layers
      let bakedLayers: LoadedLightmapLayer[] = [];
      let bakedSingle: LoadedLightmapLayer | null = null;
      let bakedHalfBuffer: Uint16Array | null = null;
      let bakedSumBuffer: Float32Array | null = null;
      let bakedWidth = 0;
      let bakedHeight = 0;

      if (bakedSpec) {
        const [loaded, visibility] = await Promise.all([
          this.loadBakedIndirectLayers(bakedSpec),
          bakedSpec.contactUrl ? loadTexture(bakedSpec.contactUrl, {
            srgb:false, flipY:false, anisotropy:Math.min(options.maxAnisotropy,4),
          }).catch(() => null) : null,
        ]);
        if (visibility) {
          visibility.format = THREE.RedFormat;
          contact.value = visibility;
        }
        if (options.isCancelled?.()) {
          throw new Error('Cancelled');
        }
        bakedLayers = loaded.layers;
        bakedSingle = loaded.single;
        const ref = bakedLayers[0] ?? bakedSingle;
        if (ref) {
          bakedWidth = ref.width;
          bakedHeight = ref.height;
          bakedHalfBuffer = new Uint16Array(bakedWidth * bakedHeight * 4);
          bakedSumBuffer = new Float32Array(bakedWidth * bakedHeight * 3);
          bakedTexture = new THREE.DataTexture(
            bakedHalfBuffer,
            bakedWidth,
            bakedHeight,
            THREE.RGBAFormat,
            THREE.HalfFloatType,
          );
          bakedTexture.minFilter = THREE.LinearFilter;
          bakedTexture.magFilter = THREE.LinearFilter;
          bakedTexture.wrapS = THREE.ClampToEdgeWrapping;
          bakedTexture.wrapT = THREE.ClampToEdgeWrapping;
          bakedTexture.generateMipmaps = false;
          bakedTexture.flipY = false;
          bakedTexture.needsUpdate = true;
          bakedMapUniform.value = bakedTexture;
        }
      }

      if (modules) {
        await modules.load(options.openModules,options.maxAnisotropy,options.isCancelled);
        group.add(modules.root);
      }
      // Room water regions
      if (room.water?.regions?.length) {
        for (const reg of room.water.regions) {
          const inst = await createWaterRegion(reg, {
            envPano: options.envPano,
            envYaw: -options.envYaw,
            sunDir: options.sunDir,
            sunColor: options.sunColor,
            skyTint: options.skyTint,
            renderOrder: 2,
          });
          if (options.isCancelled?.()) {
            inst.dispose();
            throw new Error('Cancelled');
          }
          group.add(inst.mesh);
          waterInstances.push(inst);
        }
      }

      // One static occupancy survey serves the hearths, navigation,
      // weather and contact shading. Exclude dynamic particle geometry.
      const poses = new RoomPoseRig(sceneRoot,room.interactiveStates);
      poses.apply(options.initialControls ?? {},true);
      const field = new RoomField(room.bounds, sceneRoot,poses.moving);

      // Room particle effects (fireplaces)
      for (const pe of room.particleEffects) {
        if (pe.preset !== 'fire') continue;
        const anchor = room.anchors[pe.anchorEntity];
        let pos: Vec3 = anchor?.position ?? [0, 0.5, 0];
        let quat = anchor?.quaternionXYZW;
        if (!anchor) {
          const matched = resolveEntities([pe.anchorEntity])[0];
          if (matched) {
            const wp = new THREE.Vector3();
            const wq = new THREE.Quaternion();
            matched.getWorldPosition(wp);
            matched.getWorldQuaternion(wq);
            pos = [wp.x, wp.y, wp.z];
            quat = [wq.x, wq.y, wq.z, wq.w];
          }
        }
        const width = Math.max(pe.sizeMeters[0], pe.sizeMeters[2]);
        const fire = createFireEffect(pe, pos, quat, {
          clearAbove: field.clearAbove(pos[0], pos[2], pos[1]+.2, pos[1]+.83, Math.min(.22, width*.45)),
          wood: [...fuels].some(mat => mat.userData.locusCharredFuel === pe.id),
          renderer: options.renderer,
          isMobileOrXR: options.isMobileOrXR,
        });
        group.add(fire.group);
        fireInstances.set(pe.id, fire);
      }

      // Only replace the point-specular term when the points in this
      // room are all fire emitters. Preserve unrelated lamp highlights.
      if (!luminaires.some(lamp => lamp.proxies.length)) {
        bindHearthGloss(sceneRoot, fireInstances.values());
      }
      const updateFuel: StagedRoom['updateFuel'] = [];
      if (burners.size) {
        // Finish the survey and traversal before adding small decorative geometry.
        const trays: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
        sceneRoot.traverse(obj => {
          const mesh = obj as (typeof trays)[number];
          if (mesh.isMesh && burners.has(mesh.material)) trays.push(mesh);
        });
        for (const tray of trays) {
          const link = burnerBed(tray);
          if (link) updateFuel.push(link);
        }
      }
      for (const fuel of fuels) {
        const fire = fireInstances.get(fuel.userData.locusCharredFuel);
        if (!fire) continue;
        const beds = [...emissivesByEntity.values()].flat().filter(b=>b.fireEffectId === fire.id);
        const update = shadeFirewood(fuel,fire);
        updateFuel.push(() => {
          let bed = 0;
          for (const b of beds) bed = Math.max(bed,b.targetIntensity);
          update(bed);
        });
      }

      const linkedActions = new Map<THREE.AnimationAction, string>();
      if (gltf.animations.length > 0) {
        mixer = new THREE.AnimationMixer(sceneRoot);
        for (const clip of gltf.animations) {
          const spec = room.ambientAnimations.find(a => a.id === clip.name);
          if (spec?.isEnabledByDefault === false) continue;
          const action = mixer.clipAction(clip);
          action.timeScale = spec?.defaultSpeed ?? 1;
          if (spec?.luminaireGroupID) linkedActions.set(action,spec.luminaireGroupID);
          action.play();
        }
      }

      const stage: StagedRoom = {
        room,
        group,
        sceneRoot,
        modules,
        field,
        poses,
        mixer,
        linkedActions,
        instruments,
        speedKmh: 0,
        indicatedKmh: NaN,
        luminaires,
        emissivesByEntity,
        bakedSpec,
        contact: contact.value,
        bakedLayers,
        bakedSingle,
        bakedTexture,
        bakedHalfBuffer,
        bakedSumBuffer,
        bakedWidth,
        bakedHeight,
        bakedScaleUniform,
        bakedMapUniform,
        lastBakedMaskKey: null,
        waterInstances,
        fireInstances,
        tableLight: tableLight(sceneRoot),
        surfaceLight: illuminateProps,
        updateFuel,
        dispose: () => {
          stage.mirrors?.dispose();
          stage.interior?.dispose();
          stage.occlusion?.dispose();
          this.root.remove(group);
          cleanupPartial();
        },
      };
      stage.mirrors=poolMirrors(stage,!!options.isMobileOrXR);
      return stage;
    } catch (err) {
      cleanupPartial();
      throw err;
    }
  }

  /**
   * Atomically swaps a fully prepared Room into the scene and disposes the previous Room.
   */
  public commit(stage: StagedRoom): void {
    const prev = this.active;
    this.root.add(stage.group);
    this.active = stage;
    if (prev && prev !== stage) {
      prev.dispose();
    }
  }

  get occlusion() { return this.active?.occlusion; }

  public hasActiveRoom(): boolean {
    return this.active !== null;
  }

  public applyLightingState(options: {
    lightsOn: boolean;
    roomEV: number;
    disabledLuminaires: Set<string>;
    activeSeatId: string;
  }): void {
    const st = this.active;
    if (!st) return;

    for (const [action, groupID] of st.linkedActions) {
      action.paused = !options.lightsOn || options.disabledLuminaires.has(groupID);
    }
    const evMult = Math.pow(2, options.roomEV);

    for (const lum of st.luminaires) {
      const enabled = options.lightsOn && !options.disabledLuminaires.has(lum.group.id);
      for (const em of lum.emissives) {
        if (enabled) {
          em.material.emissive.copy(em.baseEmissive);
          em.material.emissiveIntensity = Math.min(8.0, em.baseIntensity * Math.pow(2, options.roomEV * 0.6));
        } else {
          em.material.emissive.setRGB(0, 0, 0);
          em.material.emissiveIntensity = 0;
        }
      }
      for (const px of lum.proxies) {
        const seatAllowed = !px.nearTeleportIDs || px.nearTeleportIDs.includes(options.activeSeatId);
        px.light.intensity = enabled && seatAllowed ? px.baseIntensity * evMult : 0;
      }
    }

    st.modules?.setLights(options.lightsOn, options.disabledLuminaires, evMult);
    st.tableLight?.(options.lightsOn,options.disabledLuminaires,evMult);
    st.mirrors?.invalidate();
    st.interior?.setLights(options.lightsOn,options.disabledLuminaires,evMult);
    if (!st.bakedTexture || !st.bakedHalfBuffer || !st.bakedWidth || !st.bakedHeight) {
      st.bakedScaleUniform.value = 0;
      return;
    }

    if (!options.lightsOn) {
      st.bakedScaleUniform.value = 0;
      return;
    }

    const activeLayers: LoadedLightmapLayer[] = [];
    let maskKey = '';
    if (st.bakedLayers.length > 0) {
      for (const layer of st.bakedLayers) {
        if (!options.disabledLuminaires.has(layer.groupId) && layer.width === st.bakedWidth && layer.height === st.bakedHeight) {
          activeLayers.push(layer);
          maskKey += `${layer.groupId},`;
        }
      }
    } else if (st.bakedSingle) {
      activeLayers.push(st.bakedSingle);
      maskKey = '__all__';
    }

    if (activeLayers.length === 0) {
      st.bakedScaleUniform.value = 0;
      return;
    }

    // Cache composited HalfFloat lightmap by active luminaire set; EV slider & seat switches update uniform only (<0.05ms)
    if (maskKey !== st.lastBakedMaskKey) {
      const pxCount = st.bakedWidth * st.bakedHeight;
      const sum = st.bakedSumBuffer ?? new Float32Array(pxCount * 3);
      sum.fill(0);
      for (const layer of activeLayers) {
        const src = layer.linearRgb;
        for (let i = 0; i < sum.length; i++) {
          sum[i] += src[i];
        }
      }

      st.surfaceLight?.(sum, st.bakedWidth, st.bakedHeight);
      const halfBuf = st.bakedHalfBuffer;
      const halfOne = THREE.DataUtils.toHalfFloat(1.0);
      for (let i = 0; i < pxCount; i++) {
        const s3 = i * 3;
        const d4 = i * 4;
        halfBuf[d4] = THREE.DataUtils.toHalfFloat(Math.min(64.0, sum[s3]));
        halfBuf[d4 + 1] = THREE.DataUtils.toHalfFloat(Math.min(64.0, sum[s3 + 1]));
        halfBuf[d4 + 2] = THREE.DataUtils.toHalfFloat(Math.min(64.0, sum[s3 + 2]));
        halfBuf[d4 + 3] = halfOne;
      }

      st.bakedTexture.needsUpdate = true;
      st.lastBakedMaskKey = maskKey;
    }

    st.bakedScaleUniform.value = evMult;
  }

  get blockedOpening() { return this.active?.poses.blocked; }

  public updateOpenings(delta: number, eye?: THREE.Vector3): boolean {
    const st = this.active;
    if (!st?.poses.advance(delta,eye)) return false;
    st.field.updateMoving(!st.poses.animating);
    return true;
  }

  public applyInteractiveStates(selectedStates: Record<string, string>, immediate = false): void {
    const st = this.active;
    if (!st) return;
    st.poses.apply(selectedStates,immediate);
    for (const ctrl of st.room.interactiveStates) {
      const stateId = selectedStates[ctrl.id] ?? ctrl.defaultStateID;
      const state = ctrl.states.find((s) => s.id === stateId) ?? ctrl.states[0];
      if (!state) continue;

      for (const em of state.emissives ?? []) {
        const bindings = st.emissivesByEntity.get(em.entityName) ?? [];
        for (const b of bindings) {
          if (em.scale <= 0.001) {
            b.material.emissive.setRGB(0, 0, 0);
            b.material.emissiveIntensity = 0;
            b.targetIntensity = 0;
          } else {
            b.material.emissive.copy(b.baseEmissive);
            // Keep untextured solid ember beds in rich incandescent orange-red under ACESFilmic
            // rather than blowing out to flat pale white-yellow plastic slabs.
            const rawIntensity = b.baseIntensity * em.scale;
            const calibrated =
              b.fireEffectId && !b.hasEmissiveMap
                ? Math.min(1.32, rawIntensity * 0.36)
                : rawIntensity;
            b.targetIntensity = calibrated;
            b.material.emissiveIntensity = calibrated;
          }
        }
      }

      for (const pe of state.particleEffects ?? []) {
        const fire = st.fireInstances.get(pe.particleEffectID);
        if (fire) {
          fire.setIntensity(pe.intensity, immediate);
        }
      }
    }
  }

  public linkWaterSky(sky?: SkyReflection) {
    for (const {material} of this.active?.waterInstances ?? []) {
      if (sky) sky.bind(material);
      else if (material.defines.HAVE_DOME) {
        delete material.defines.HAVE_DOME;
        delete material.uniforms.uReflectedDome;
        delete material.uniforms.uDomeYaw;
        material.uniforms.uMoonLight={value:new THREE.Vector3()};
        material.uniforms.uMoonRay={value:new THREE.Vector3(0,-1,0)};
        material.needsUpdate=true;
      }
    }
  }

  public updateWaterEnvironment(envPano: THREE.Texture | null, envYaw: number, sunDir: Vec3, sunColor: Vec3, skyTint: Vec3, rain = 0): void {
    const st = this.active;
    if (!st) return;
    for (const w of st.waterInstances) {
      w.material.uniforms.uEnvPano.value = envPano;
      w.material.uniforms.uHasEnvPano.value = envPano ? 1.0 : 0.0;
      w.material.uniforms.uRain.value = rain;
      w.material.uniforms.uEnvYaw.value = -envYaw;
      w.material.uniforms.uSunDir.value.set(...sunDir);
      w.material.uniforms.uSunColor.value.set(...sunColor);
      w.material.uniforms.uSkyTint.value.set(...skyTint);
    }
  }

  public updateModuleVisibility(eye:THREE.Vector3, density:number, farClip:number): void {
    this.active?.modules?.updateVisibility(eye,density,farClip);
  }

  public setSpeedKmh(kmh: number): void {
    if (this.active) this.active.speedKmh = kmh;
  }

  public update(
    renderer: THREE.WebGLRenderer,
    elapsed: number,
    delta: number,
    camera: THREE.Camera | null,
    motionEnabled: boolean,
  ): void {
    const st = this.active;
    if (!st) return;
    if (camera) st.mirrors?.update(renderer,camera);
    if (st.instruments.length && st.indicatedKmh!==st.speedKmh) {
      const smooth = motionEnabled && Number.isFinite(st.indicatedKmh);
      st.indicatedKmh=smooth ? THREE.MathUtils.damp(st.indicatedKmh,st.speedKmh,19,delta) : st.speedKmh;
      if (Math.abs(st.indicatedKmh-st.speedKmh)<.03) st.indicatedKmh=st.speedKmh;
      for (const dial of st.instruments)
        dial.needle.quaternion.setFromAxisAngle(dial.axis,dial.zero+dial.radiansPerKmh*st.indicatedKmh);
    }
    if (motionEnabled) {
      if (st.mixer) st.mixer.update(delta);
      for (const w of st.waterInstances) {
        w.material.uniforms.uTime.value = elapsed;
      }
    }
    for (const fire of st.fireInstances.values()) {
      fire.update(renderer, elapsed, delta, camera, motionEnabled);
    }
    if (motionEnabled && st.fireInstances.size > 0) {
      for (const bindings of st.emissivesByEntity.values()) {
        for (const b of bindings) {
          if (!b.fireEffectId || b.targetIntensity <= 0.001) continue;
          const fire = st.fireInstances.get(b.fireEffectId);
          if (fire) {
            b.material.emissiveIntensity = b.targetIntensity * fire.getBreathingFactor();
          }
        }
      }
    }
    for (const update of st.updateFuel) update();
  }

  private patchBakedIndirectMaterial(
    mat: THREE.MeshStandardMaterial,
    mode: 'irradiance' | 'radiance',
    mapUniform: { value: THREE.Texture | null },
    scaleUniform: { value: number },
    contact: { value: THREE.Texture | null },
    print: boolean,
  ): void {
    mat.customProgramCacheKey = () =>
      `locus-baked-${mode}-${print ? 'paper' : contact.value ? 'contact' : 'plain'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLocusBakedMap = mapUniform;
      shader.uniforms.uLocusBakedScale = scaleUniform;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute vec2 uv1;
           varying vec2 vLocusBakedUv;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
           vLocusBakedUv = uv1;`,
        );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D uLocusBakedMap;
         uniform float uLocusBakedScale;
         varying vec2 vLocusBakedUv;`,
      );

      if (contact.value && !print) {
        // The room's coarse occlusion volume misses contact at the scale of
        // a dial foot. Only the lightmapped receivers have enough texels for
        // this extra layer. Preserve some fill in the deepest crevices.
        shader.uniforms.uContact = contact;
        shader.fragmentShader = 'uniform sampler2D uContact;\n' + shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `float visibility = texture2D(uContact, vLocusBakedUv).r;
           outgoingLight *= mix(.32, 1., visibility);
           #include <opaque_fragment>`,
        );
      }

      if (mode === 'irradiance') {
        // The bake includes fixture occlusion. Apply its Lambertian term
        // after the sky's occupancy pass so it does not darken twice.
        // Use incident light colour, independent of the receiving wood or
        // stone, to preserve the warmer shoulder of incandescent sources.
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <aomap_fragment>',
          `#include <aomap_fragment>
           if (uLocusBakedScale > 0.0001) {
             vec3 locusIrr = texture2D(uLocusBakedMap, vLocusBakedUv).rgb * uLocusBakedScale;
             ${incidentLight}
           }`,
        );
      } else {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           if (uLocusBakedScale > 0.0001) {
             vec3 baked = texture2D(uLocusBakedMap,vLocusBakedUv).rgb;
             #ifdef USE_MAP
               // The low-resolution radiance already includes broad colour.
               // Restore the fine ink and grain it averaged out, multiplying
               // by just the detail relative to one lightmap footprint.
               vec2 texels = vec2(textureSize(map,0));
               float litPx = length(fwidth(vLocusBakedUv)*vec2(textureSize(uLocusBakedMap,0)));
               float uvPx = length(fwidth(vMapUv)*texels);
               float relative = uvPx/max(litPx,.0001);
               vec3 low = diffuse * textureLod(map,vMapUv,log2(max(relative,1.))).rgb;
               vec3 Y = vec3(.2126,.7152,.0722);
               float detail = (dot(diffuseColor.rgb,Y)+.005)/(dot(low,Y)+.005);
               baked *= mix(1.,min(1.,detail),smoothstep(.9,2.,relative));
             #endif
             float gain = uLocusBakedScale;
             ${print ? `
               // Let the paper brighten but roll off the extra light on
               // subpixel ink before the filmic curve erases the markings.
               float extra = max(0., gain-1.);
               float shoulder = extra/(1.+1.65*extra);
               gain = min(1.,gain) + shoulder;
               #ifdef USE_MAP
                 gain += (extra-shoulder)*.52*smoothstep(.72,1.,detail);
               #endif
             ` : ''}
             totalEmissiveRadiance += baked * gain;
           }`,
        );
      }
    };
    mat.needsUpdate = true;
  }

  private collectEmissives(objects: THREE.Object3D[]): EmissiveBinding[] {
    const bindings: EmissiveBinding[] = [];
    const seen = new Set<THREE.Material>();
    for (const rootObj of objects) {
      rootObj.traverse((c) => {
        const mesh = c as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (!m || seen.has(m)) continue;
          const std = m as THREE.MeshStandardMaterial;
          if (!std.isMeshStandardMaterial) continue;
          seen.add(std);
          const baseEmissive = std.emissive.clone();
          const hasEmissive = baseEmissive.r + baseEmissive.g + baseEmissive.b > 0.001 || Boolean(std.emissiveMap);
          if (!hasEmissive) {
            baseEmissive.setRGB(1.0, 0.86, 0.65);
          }
          const baseIntensity = Math.max(0.85, std.emissiveIntensity || 1.0);
          bindings.push({
            material: std,
            baseEmissive,
            baseIntensity,
            hasEmissiveMap: Boolean(std.emissiveMap),
            targetIntensity: baseIntensity,
          });
        }
      });
    }
    return bindings;
  }

  private buildLuminaires(
    room: RoomManifest,
    targetGroup: THREE.Group,
    resolveEntities: (names: string[]) => THREE.Object3D[],
  ): LuminaireRuntime[] {
    const out: LuminaireRuntime[] = [];
    let createdDynamicLights = 0;
    const MAX_PROXY_LIGHTS = 6;

    for (const group of room.lighting.luminaireGroups) {
      const entityNames = [...(group.entities ?? []), ...(group.illuminatedEntities ?? [])];
      const emissives = this.collectEmissives(resolveEntities(entityNames));
      const proxies: ProxyLightBinding[] = [];

      const rawProxies = group.proxies ?? (group.proxy ? [group.proxy] : []);
      for (const px of rawProxies) {
        if (createdDynamicLights >= MAX_PROXY_LIGHTS) break;
        const anchorName = px.anchorEntity;
        let pos: Vec3 | null = null;
        if (anchorName && room.anchors[anchorName]) {
          pos = room.anchors[anchorName].position;
        } else if (anchorName) {
          const obj = resolveEntities([anchorName])[0];
          if (obj) {
            const wp = new THREE.Vector3();
            obj.getWorldPosition(wp);
            pos = [wp.x, wp.y, wp.z];
          }
        }
        if (!pos) continue;

        const kelvin = px.colorTemperatureKelvin ?? group.authoredColor?.kelvin ?? 2700;
        const [lr, lg, lb] = kelvinToLinearRGB(kelvin);
        const col = new THREE.Color().setRGB(lr, lg, lb, THREE.LinearSRGBColorSpace);
        const lumens = px.intensityLumens ?? 800;
        const intensity = Math.min(8.0, Math.max(0.5, lumens / 240));
        const dist = Math.min(8.0, Math.max(2.0, px.attenuationRadiusMeters ?? 3.5));

        const light = new THREE.PointLight(col, intensity, dist, 1.8);
        light.position.set(...pos);
        light.castShadow = false;
        targetGroup.add(light);
        proxies.push({ light, baseIntensity: intensity, nearTeleportIDs: group.nearTeleportIDs });
        createdDynamicLights++;
      }

      out.push({ group, emissives, proxies });
    }
    return out;
  }

  private async loadBakedIndirectLayers(
    spec: BakedIndirectSpec,
  ): Promise<{ layers: LoadedLightmapLayer[]; single: LoadedLightmapLayer | null }> {
    const scale = spec.mode === 'irradiance' ? Math.max(0.01, spec.irradianceScale || 1.0) : 1.0;

    const decodeImageToLinear = async (url: string, groupId: string): Promise<LoadedLightmapLayer | null> => {
      try {
        const img = await loadImageElement(url);
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h).data;
        const out = new Float32Array(w * h * 3);

        const lut = new Float32Array(256);
        for (let i = 0; i < 256; i++) {
          const s = i / 255;
          const lin = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          lut[i] = lin * scale;
        }
        for (let y = 0; y < h; y++) {
          const srcRow = y * w * 4;
          // glTF TEXCOORD_1 already uses a top-left image origin. DataTexture.flipY is false.
          const dstRow = y * w * 3;
          for (let x = 0; x < w; x++) {
            out[dstRow + x * 3] = lut[pixels[srcRow + x * 4]];
            out[dstRow + x * 3 + 1] = lut[pixels[srcRow + x * 4 + 1]];
            out[dstRow + x * 3 + 2] = lut[pixels[srcRow + x * 4 + 2]];
          }
        }
        return { groupId, width: w, height: h, linearRgb: out };
      } catch {
        return null;
      }
    };

    const [decodedLayers, decodedSingle] = await Promise.all([
      Promise.all(spec.layers.map((l) => decodeImageToLinear(l.url, l.luminaireGroupID))),
      spec.image ? decodeImageToLinear(spec.image.url, '__all__') : Promise.resolve(null),
    ]);
    return {
      layers: decodedLayers.filter((x): x is LoadedLightmapLayer => x !== null),
      single: decodedSingle,
    };
  }

  public dispose(): void {
    if (this.active) {
      this.active.dispose();
      this.active = null;
    }
  }
}
