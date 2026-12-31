import { RouteLight, routeGrade, bindBeacon } from './RouteLight';
import * as THREE from 'three';

interface Patch {
  object: THREE.Mesh;
  model: THREE.Matrix4 | null;
  centre: THREE.Vector3;
  cutoff: number;
  surface: THREE.Mesh;
}

/**
 * Give the reflection its own index for very detailed landmarks. Keep
 * the original vertices and UVs. Omit sub-texel trim in the blurred
 * image only, never decimate the actual facades or the overhead wires.
 * The thresholds correspond to one texel at a station 20 metres away.
 */
export function reflectedGeometry(source: THREE.BufferGeometry, scale: THREE.Vector3, small: boolean) {
  const index = source.index;
  if (!index || index.count < 16_000 * 3 || index.count % 3) return source;
  const position = source.getAttribute('position');
  if (!position) return source;
  const a = new THREE.Vector3(), b = a.clone(), c = a.clone();
  const area = small ? .029 : .012;
  const threshold = 4 * area * area;
  const src = index.array;
  const copy = src.slice();
  let count = 0;
  for (let i = 0; i < src.length; i += 3) {
    a.fromBufferAttribute(position, src[i]);
    b.fromBufferAttribute(position, src[i+1]).sub(a).multiply(scale);
    c.fromBufferAttribute(position, src[i+2]).sub(a).multiply(scale);
    if (b.cross(c).lengthSq() < threshold) continue;
    copy[count++] = src[i];
    copy[count++] = src[i+1];
    copy[count++] = src[i+2];
  }
  // Reject a sparse proxy. In particular, dense, finely divided sheets
  // and foliage cards must not disintegrate or vanish in the reflection.
  if (count < src.length * .16 || count > src.length * .78) return source;
  const simple = new THREE.BufferGeometry();
  simple.setAttribute('position', position);
  if (source.hasAttribute('uv')) simple.setAttribute('uv', source.getAttribute('uv'));
  simple.setIndex(new THREE.BufferAttribute(copy.slice(0, count), 1));
  simple.boundingSphere = source.boundingSphere;
  return simple;
}

/**
 * One shallow strip looking out from below the sea. Share the reflected
 * horizon between the eyes. Each eye projects its own moving water vertices
 * against this strip and computes ripple normals and Fresnel independently.
 * Room geometry, sky, underwater track and the sea itself are never submitted.
 */
export class RouteReflection {
  readonly clip = { value: new THREE.Matrix4() };
  readonly enabled = { value: 0 };
  readonly strip: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly clear = new THREE.Color();
  private readonly patches: Patch[] = [];
  private readonly maps = new Map<THREE.Material, THREE.MeshBasicMaterial>();
  private readonly indices = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly forward = new THREE.Vector3();
  private readonly lastLocal = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly scratch = new THREE.Vector3();
  private readonly reach: number;
  private readonly level: number;
  private lastYaw = NaN;
  private readonly lastRoot = new THREE.Matrix4();

  private readonly lastGrade = new THREE.Vector3(NaN,NaN,NaN);

  constructor(private readonly water: THREE.Vector3, root: THREE.Matrix4,
              private readonly small: boolean, private readonly light: RouteLight) {
    this.level = this.scratch.copy(water).applyMatrix4(root).y;
    this.reach = small ? 82 : 145;
    // Generate mipmaps on the reflection strip to suppress sub-pixel crawl on
    // distant house windows & rooflines, and raise the mirror near plane from
    // 0.07 m to 0.65 m (~9x better 16-bit depth precision against wall/window Z-fighting).
    this.strip = new THREE.WebGLRenderTarget(small ? 384 : 768, small ? 100 : 200, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.strip.texture.name = 'Route reflection';
    const n = .65;
    this.camera.projectionMatrix.makePerspective(-2.22*n, 2.22*n, 1.12*n, -.045*n, n, this.reach);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.matrixAutoUpdate = false;
  }

  add(mesh: THREE.Mesh, relative: THREE.Matrix4, animated: boolean, sphere: THREE.Sphere, time = {value:0}) {
    const source = mesh.material;
    if (!(source instanceof THREE.MeshBasicMaterial) || !source.map) return;
    const geo = mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const box = geo.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    if (box.max.y <= this.level + .012 || box.min.y > this.level + 65) return;
    let m = this.maps.get(source);
    if (!m) {
      m = new THREE.MeshBasicMaterial({
        map:source.map, alphaMap:source.alphaMap, alphaTest:source.alphaTest,
        side:source.side, toneMapped:false, fog:false,
      });
      m.defines = { ...source.defines };
      m.onBeforeCompile = shader => {
        shader.uniforms.uCoastGrade = this.light.grade;
        shader.uniforms.uRange = { value:this.reach };
        shader.vertexShader = 'varying float vHorizon;\n' + shader.vertexShader
          .replace('#include <project_vertex>', '#include <project_vertex>\nvHorizon=length(mvPosition.xyz);');
        shader.fragmentShader = routeGrade+'varying float vHorizon; uniform float uRange;\n' + shader.fragmentShader
          .replace('#include <alphamap_fragment>', `
            #ifdef USE_ALPHAMAP
              diffuseColor.a *= texture2D(alphaMap,vAlphaMapUv).a;
            #endif
          `)
          .replace('#include <opaque_fragment>', `
            float mask=1.-smoothstep(.47*uRange,uRange,vHorizon);
            gl_FragColor=vec4(coastalLight(outgoingLight)*mask,mask);
          `);
        bindBeacon(source,shader,time);
      };
      this.maps.set(source,m);
    }
    let shape = this.indices.get(geo);
    if (!shape) {
      shape = reflectedGeometry(geo,this.scratch.setFromMatrixScale(mesh.matrixWorld),this.small);
      this.indices.set(geo,shape);
    }
    const surface = new THREE.Mesh(shape,m);
    surface.matrixAutoUpdate = false;
    surface.matrixWorldAutoUpdate = false;
    this.scene.add(surface);
    this.patches.push({
      surface, object:mesh, model:animated ? null : relative.clone(),
      centre:sphere.center.clone(), cutoff:(this.reach+sphere.radius)**2,
    });
  }

  update(renderer: THREE.WebGLRenderer, eye: THREE.Vector3, view: THREE.Camera,
         root: THREE.Matrix4, local: THREE.Vector3) {
    const h = this.scratch.copy(this.water).applyMatrix4(root).y;
    const dir = this.forward.setFromMatrixColumn(view.matrixWorld,2).negate().normalize();
    this.enabled.value = THREE.MathUtils.smoothstep(eye.y-h,.015,.09)
      * (1-THREE.MathUtils.smoothstep(dir.y,.61,.92))
      * THREE.MathUtils.smoothstep(dir.y,-.996,-.927);
    if (this.enabled.value === 0) return;
    const cam = this.camera;
    const yaw = Math.atan2(-dir.x,-dir.z);
    // The waves keep moving when the carriage stops. Only the undistorted
    // image is reusable. Pitch is handled per eye during the projection.
    if (this.lastGrade.equals(this.light.grade.value) && this.lastLocal.equals(local) && this.lastYaw === yaw && this.lastRoot.equals(root)
        && cam.position.x === eye.x && cam.position.z === eye.z && cam.position.y === 2*h-eye.y) return;
    this.lastGrade.copy(this.light.grade.value);
    cam.position.set(eye.x,2*h-eye.y,eye.z);
    cam.rotation.y = yaw;
    cam.updateMatrixWorld();
    this.clip.value.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse);
    for (const {object,model,surface,centre,cutoff} of this.patches) {
      if (model) {
        surface.visible = object.visible && centre.distanceToSquared(local) < cutoff;
        if (surface.visible) surface.matrixWorld.multiplyMatrices(root,model);
      } else {
        object.updateWorldMatrix(true,false);
        surface.visible = object.visible;
        surface.matrixWorld.copy(object.matrixWorld);
      }
    }
    const prev = renderer.getRenderTarget(), shadow = renderer.shadowMap.autoUpdate;
    const xr = renderer.xr.enabled, alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    try {
      this.lastYaw = NaN;
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(this.strip);
      renderer.setClearColor(0,0);
      if (!renderer.autoClear) renderer.clear();
      renderer.render(this.scene,cam);
      this.lastRoot.copy(root);
      this.lastLocal.copy(local);
      this.lastYaw = yaw;
    } finally {
      renderer.setClearColor(this.clear,alpha);
      renderer.setRenderTarget(prev);
      renderer.shadowMap.autoUpdate = shadow;
      renderer.xr.enabled = xr;
    }
  }

  /** Pre-compile reflection shader programs before XR presentation to prevent first-head-turn stalls. */
  warm(renderer: THREE.WebGLRenderer): void {
    const saved = this.patches.map((p) => p.surface.visible);
    try {
      for (const p of this.patches) p.surface.visible = true;
      renderer.compile(this.scene, this.camera);
    } catch {
      // Optional warmup; normal rendering still compiles lazily.
    } finally {
      for (let i = 0; i < this.patches.length; i++) this.patches[i].surface.visible = saved[i];
    }
  }

  dispose() {
    for (const [geo,shape] of this.indices) if (geo !== shape) shape.dispose();
    for (const m of this.maps.values()) m.dispose();
    this.strip.dispose();
  }
}
