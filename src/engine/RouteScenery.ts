import { RouteLight, routeGrade, bindBeacon, headlight } from './RouteLight';
import { RouteReflection } from './RouteReflection';
import { dropsGLSL } from './Ocean';
import * as THREE from 'three';
import type { AmbientAnimationSpec, RoomManifest } from '../types/catalog';

// Route plates and horizon are authored SDR. Three's scene fog is calibrated
// to a room, so its visibility ends long before the first offshore landmark.
const routeAir = `
  ${routeGrade}
  ${headlight}
  uniform float uSquall;
  uniform float uSnow;
  vec3 coastAir(vec3 light, float d, float fair) {
    vec3 haze = mix(vec3(.61,.76,.91),mix(vec3(.214,.29,.386),vec3(.36,.42,.49),uSnow),uSquall);
    float shade = dot(light,vec3(.2126,.7152,.0722));
    light = mix(light,vec3(.8,.94,1.08)*shade,.57*uSquall);
    // uCoastGrade already includes direct storm attenuation. A second
    // darkening made the sea and villages collapse to black after dusk.
    float mist = 1.-(1.-fair)*exp(-uSquall*(.0019*d+.0000035*d*d));
    return mix(coastalLight(light),haze*uCoastGrade,mist);
  }
`;

/**
 * A moving subtree carries real landmarks, rather than a scrolling background.
 * Work in its local frame. Cull objects outside the atmospheric horizon even
 * when they fall inside the camera's kilometre-scale sky frustum.
 */
export class RouteScenery {
  private readonly air = new RouteLight();
  private reflection?: RouteReflection;
  private readonly visibleRange: Array<{mesh: THREE.Mesh; center: THREE.Vector3; radiusSq: number}> = [];
  private readonly localEye = new THREE.Vector3();
  private readonly inverse = new THREE.Matrix4();
  private readonly hillHaze = { value: 1 };
  private readonly storm = { value: 0 };
  private readonly snow = { value: 0 };
  private readonly rain = { value: 0 };
  private readonly seaTime = { value: 0 };
  private readonly light = { value: null as THREE.Texture | null };
  private readonly viewYaw = { value: new THREE.Vector2(1,0) };
  setVista(hidden: boolean) { this.air.hidden = hidden; }

  public bindLight(map: THREE.Texture | null, yaw: number, lamp?: RoomManifest['lighting']['headlamp']) {
    this.air.mount(lamp);
    this.light.value = map;
    this.viewYaw.value.set(Math.cos(yaw), Math.sin(yaw));
  }
  public readonly duration: number;
  public readonly meters: number;
  /** The scenery moves in the carriage frame. The drops outside it inherit
   * this velocity even when the room/view pair has been rotated. */
  public readonly velocity = new THREE.Vector3();
  public readonly speedRange: [number,number];

  static from(root: THREE.Object3D, clips: THREE.AnimationClip[], specs: AmbientAnimationSpec[], mobile: boolean) {
    for (const spec of specs) {
      const clip = clips.find(c => c.name === spec.id);
      const node = root.getObjectByName(spec.entityName);
      const track = clip?.tracks.find(t => t.name === spec.entityName+'.position');
      if (!clip || !node || !track || !clip.duration) continue;
      const v = track.values;
      const travel = new THREE.Vector3().fromArray(v,v.length-3).sub(new THREE.Vector3().fromArray(v));
      if (travel.length() > 100) return new RouteScenery(node,clip,travel,mobile,spec);
    }
    return null;
  }

  private constructor(private readonly root: THREE.Object3D, clip: THREE.AnimationClip, private travel: THREE.Vector3, mobile: boolean, spec: AmbientAnimationSpec) {
    this.speedRange = spec.speedRange ?? [.5,1.5];
    this.duration = clip.duration;
    this.meters = travel.length();
    this.hillHaze.value = mobile ? 1.18 : 1;
    const moving = new Set(clip.tracks.map(t=>t.name.slice(0,t.name.lastIndexOf('.'))));
    const inverse = this.inverse.copy(root.matrixWorld).invert();
    const relative = new THREE.Matrix4();
    const region = new THREE.Sphere();
    const mats = new Map<THREE.Material,THREE.Material>();
    const landmarks: Array<{ mesh: THREE.Mesh; animated: boolean }> = [];
    root.traverse(obj => {
      if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
      const g = obj.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      relative.multiplyMatrices(inverse, obj.matrixWorld);
      region.copy(g.boundingSphere!).applyMatrix4(relative);
      let animated = false;
      for (let p: THREE.Object3D | null = obj; p && p !== root; p = p.parent) {
        if (moving.has(p.name)) animated = true;
      }
      if (!animated) {
        const range = Math.min(590, 205+region.radius*14)/this.hillHaze.value;
        this.visibleRange.push({mesh: obj, center: region.center.clone(), radiusSq: (region.radius+range)**2});
      }
      const material = obj.material;
      if (!(material instanceof THREE.MeshStandardMaterial)) return;
      if (material.userData.locusCausticWidth && material.emissiveMap) {
        if (!mats.has(material)) mats.set(material,this.caustics(material));
        obj.material = mats.get(material)!;
      } else if (material.transparent && material.normalMap && region.radius > 80 && material.roughness < .2) {
        if (!mats.has(material)) {
          this.reflection ??= new RouteReflection(region.center.clone(),root.matrixWorld,mobile,this.air);
          this.water(material);
        }
        obj.renderOrder = 1;
        mats.set(material, material);
      } else if (!material.transparent && material.emissiveMap &&
          material.color.r + material.color.g + material.color.b < .01) {
        if (!mats.has(material)) mats.set(material,this.painted(material));
        obj.material = mats.get(material)!;
        landmarks.push({ mesh:obj, animated });
      }
    });
    if (this.reflection) {
      for (const { mesh, animated } of landmarks) {
        relative.multiplyMatrices(inverse,mesh.matrixWorld);
        region.copy(mesh.geometry.boundingSphere!).applyMatrix4(relative);
        this.reflection.add(mesh,relative,animated,region,this.seaTime);
      }
    }
  }

  // The projected light pattern is a finite strip on the seabed. Its
  // pigment is additive, so attenuate by sky light before blending.
  private caustics(source: THREE.MeshStandardMaterial) {
    const m = new THREE.MeshBasicMaterial({
      map:source.emissiveMap, transparent:true, blending:THREE.AdditiveBlending,
      depthWrite:false, side:THREE.DoubleSide, toneMapped:false, fog:false,
    });
    m.forceSinglePass=true;
    m.onBeforeCompile = shader => {
      shader.uniforms.uBand = {value:source.userData.locusCausticWidth};
      shader.uniforms.uCoastGrade = this.air.grade;
      shader.uniforms.uSquall = this.storm;
      shader.vertexShader = 'uniform float uBand; varying float vBank;\n'+shader.vertexShader.replace(
        '#include <project_vertex>', '#include <project_vertex>\nvBank=position.y/uBand;');
      shader.fragmentShader = 'varying float vBank; uniform vec3 uCoastGrade; uniform float uSquall;\n'+
        shader.fragmentShader.replace('#include <opaque_fragment>',`
          float focus = (1.-smoothstep(.32,.99,abs(vBank))) * (1.-uSquall*.8);
          diffuseColor.a = .045 * focus * smoothstep(.02,.96,uCoastGrade.g);
          outgoingLight *= uCoastGrade;
          #include <opaque_fragment>
        `);
    };
    return m;
  }

  private attachLights(shader:THREE.WebGLProgramParametersWithUniforms) {
    shader.uniforms.uLampEye = this.air.eye;
    shader.uniforms.uLampAxis = this.air.axis;
    shader.uniforms.uBeam = this.air.beam;
  }

  /** Preserve painted texels. Re-lighting a prelit plate adds a second set of
   * specular highlights. Put aerial perspective on the geometry, never on the car. */
  private painted(source: THREE.MeshStandardMaterial) {
    // Solid illuminated building meshes (houses, station, hermit, stilts) are closed
    // outward-wound solids whose window panes and mullions sit 2–8 cm in front of walls.
    // Backface-culling them prevents far-distance back-face Z-fighting in stereo XR.
    const solidBuilding = Boolean(source.userData.locusWindowLight) && !source.alphaTest;
    const basic = new THREE.MeshBasicMaterial({
      name: source.name, map: source.emissiveMap, alphaMap: source.alphaTest ? source.map : null,
      alphaTest: source.alphaTest, toneMapped: false, side: solidBuilding ? THREE.FrontSide : source.side, fog: false,
    });
    if (source.userData.locusWindowLight) basic.defines = { WINDOW_LIGHT: 1 };
    if (source.userData.locusLens) {
      basic.userData.locusLens = source.userData.locusLens;
      basic.defines = { ...basic.defines, BEACON: 1 };
    }
    basic.map!.anisotropy = source.map?.anisotropy || 4;
    basic.onBeforeCompile = shader => {
      this.attachLights(shader);
      shader.uniforms.uHaze = this.hillHaze;
      shader.uniforms.uCoastGrade = this.air.grade;
      shader.uniforms.uSquall = this.storm;
      shader.uniforms.uSnow = this.snow;
      shader.vertexShader = 'varying vec3 vRoute;\n'+shader.vertexShader.replace(
        '#include <project_vertex>', '#include <project_vertex>\nvRoute = mvPosition.xyz;');
      shader.fragmentShader = routeAir+'uniform float uHaze; varying vec3 vRoute;\n'+shader.fragmentShader
        .replace('#include <alphamap_fragment>', `
          #ifdef USE_ALPHAMAP
            diffuseColor.a *= texture2D(alphaMap, vAlphaMapUv).a;
          #endif
        `)
        .replace('#include <opaque_fragment>', `
          float d = length(vRoute)*uHaze;
          float air = 1.-exp(-.00029*d-.00000235*d*d);
          vec3 paint = outgoingLight;
          outgoingLight = coastAir(outgoingLight,d,air);
          if(uBeam>.0 && d<85.) {
            vec3 world = cameraPosition+transpose(mat3(viewMatrix))*vRoute;
            float spill = trackLight(world);
            // More of the amber is absorbed before it reaches the bed.
            float bed = 1.-smoothstep(-1.59,-1.54,world.y);
            vec3 lit = mix(paint,vec3(dot(paint,vec3(.22,.69,.09))),.52);
            outgoingLight += spill * vec3(1.,.60,.28)*(.043+1.21*lit)*(1.-.71*bed);
          }
          #include <opaque_fragment>
        `);
      bindBeacon(basic,shader,this.seaTime);
    };
    basic.customProgramCacheKey = () => 'route-painted-1';
    return basic;
  }

  /** Authored moving normal sheet over the geometry. Attenuate at grazing
   * incidence so submerged surfaces merge with the hazy horizon. */
  private water(m: THREE.MeshStandardMaterial) {
    m.depthWrite = false;
    m.fog = false;
    m.forceSinglePass = true;
    m.side = THREE.DoubleSide;
    m.toneMapped = false;
    m.onBeforeCompile = shader => {
      shader.uniforms.uCoastGrade = this.air.grade;
      shader.uniforms.uSquall = this.storm;
      shader.uniforms.uSnow = this.snow;
      this.attachLights(shader);
      shader.uniforms.uSeaTime = this.seaTime;
      shader.uniforms.uRailSun = this.air.sun;
      shader.uniforms.uRailMoon = this.air.moon;
      shader.uniforms.uRailMoonlight = this.air.lunar;
      shader.uniforms.uRailAmber = this.air.amber;
      shader.uniforms.uRain = this.rain;
      shader.uniforms.uRouteLighting = this.light;
      shader.uniforms.uLocalAngle = this.viewYaw;
      shader.uniforms.uMirror = {value:this.reflection!.strip.texture};
      shader.uniforms.uReflect = this.reflection!.enabled;
      shader.uniforms.uReflectProjection = this.reflection!.clip;
      // Track motion and wave motion have independent clocks. Removing
      // the translation here pins rain impacts to the moving sea, not
      // the observation deck.
      shader.vertexShader = 'varying vec3 vWaterWorld; uniform float uSeaTime; varying vec2 vWater;\n'+
        shader.vertexShader.replace('#include <uv_vertex>',`
          #include <uv_vertex>
          vWaterWorld=(modelMatrix*vec4(position,1.)).xyz;
          vWater = (modelMatrix * vec4(position,0.)).xz;
          vNormalMapUv += vec2(.0215,-.0131)*uSeaTime;
        `);
      shader.fragmentShader = routeAir+`
        varying vec2 vWater;
        varying vec3 vWaterWorld;
        uniform sampler2D uMirror;
        uniform vec3 uRailSun, uRailMoon, uRailMoonlight;
        uniform float uRailAmber;
        uniform mat4 uReflectProjection;
        uniform float uReflect;
        uniform float uSeaTime, uRain;
        uniform sampler2D uRouteLighting;
        uniform vec2 uLocalAngle;
        ${dropsGLSL}
      `+shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec3 eye = normalize(vViewPosition);
        float d = length(vViewPosition);
        float grazing = 1.-clamp(dot(nonPerturbedNormal,eye),0.,1.);
        float face = max(.0,dot(nonPerturbedNormal,eye));
        float ripple = (dot(normal,eye)-face) * (1.-smoothstep(12.,85.,d));
        vec2 detail = texture2D(normalMap,vNormalMapUv*vec2(3.,4.)+vec2(-.11,.09)*uSeaTime).rg*2.-1.;
        vec2 hit = rainRipples(vWater,max(fwidth(vWater.x),fwidth(vWater.y)),uSeaTime);
        vec3 ray = transpose(mat3(viewMatrix)) * eye;
        ripple += dot(hit,ray.xz);
        ripple += (detail.y+.25*detail.x)*.31*(1.-smoothstep(8.,32.,d));
        float f = pow(grazing,3.);
        float haze = smoothstep(42.,730.,d);
        // Short, readable ripples in front, long sky streaks at grazing angles.
        vec3 sky = mix(vec3(.23,.35,.51),vec3(.46,.71,.93),f);
        vec3 deep = vec3(.16,.29,.46);
        outgoingLight = mix(deep,sky,clamp(.50+f*.34-ripple*3.,0.,1.));
        outgoingLight += smoothstep(.022,.13,-ripple)*vec3(.165,.175,.17);
        // The environment map is the same soft original used to
        // light the cab. Reflect its cloud banks across moving normals.
        if (textureSize(uRouteLighting,0).x>1) {
          vec3 bent = transpose(mat3(viewMatrix)) * mix(nonPerturbedNormal,normal,.44);
          bent.xz += .028*detail+hit;
          vec3 spec = reflect(-ray,normalize(bent));
          vec2 az = mat2(uLocalAngle.x,uLocalAngle.y,-uLocalAngle.y,uLocalAngle.x)*spec.xz;
          vec2 rd = vec2(.5+atan(az.x,-az.y)/6.283185,.5+asin(clamp(spec.y,.01,1.))/3.141593);
          vec3 tint = texture2D(uRouteLighting,rd).rgb;
          outgoingLight = mix(outgoingLight,tint,(1.-haze)*(.22+.34*f));
        }
        outgoingLight = coastAir(outgoingLight,d,haze);
        // A narrow ribbon in the broken water, rather than a second
        // copy of the disc. Use the same world wave slopes in both eyes.
        vec3 seaNormal = transpose(mat3(viewMatrix)) * mix(nonPerturbedNormal, normal, .46);
        seaNormal.xz += .046*detail + hit;
        vec3 reflected = reflect(-ray, normalize(seaNormal));
        bool solar = uRailSun.y > -.02;
        vec3 source = solar ? uRailSun : uRailMoon;
        float line = max(.0, dot(source,reflected));
        float glints = pow(line,336.)*.76 + pow(line,52.)*.11;
        float visible = smoothstep(-.02,.075,source.y)*(1.-uSquall)*(1.-.7*haze);
        vec3 sun = mix(vec3(1.08,1.,.82),vec3(2.1,.97,.34),uRailAmber);
        outgoingLight += glints*visible*(solar ? sun*uCoastGrade : uRailMoonlight*.72);
        float dusk = max(uRailAmber,.87*smoothstep(.0,.30,uCoastGrade.r-uCoastGrade.b));
        float towards = max(.0,dot(-ray,uRailSun));
        float rim = pow(towards,7.);
        // Sunset lights the cloud bank as well as the narrow solar path.
        float warm = dusk*(.25+.24*towards+.51*rim)*(.47+f-.86*ripple)*(1.-uSquall);
        outgoingLight += max(warm,0.)*vec3(.67,.19,.098)*smoothstep(.01,.52,uCoastGrade.r);
        if (uBeam>.0) {
          float beam = trackLight(vWaterWorld);
          outgoingLight += vec3(.94,.59,.26)*beam*(.022+.48*abs(ripple));
        }
        diffuseColor.a = clamp(.41+f*.27+haze*.24-ripple,.21,.96);
        // The shallow bed has separate near, mid and far charts. Past
        // the shoals the grazing surface should obscure their boundaries.
        // Keep the shallows transparent along the rails as far as the
        // catenary. Project onto the track normal, independent of view yaw.
        float across = abs(dot(vWater,uLocalAngle.yx));
        float cover = smoothstep(24.,82.,d)*smoothstep(7.,23.,across);
        diffuseColor.a = mix(diffuseColor.a,.994,cover);
        if(uReflect>.0) {
          vec4 p=uReflectProjection*vec4(vWaterWorld,1.);
          vec2 uv=p.xy/max(.01,p.w)*.5+.5;
          // Project the world-space slope into the reflection camera's
          // basis. A change in head pitch must not move the ripples.
          vec3 dn=transpose(mat3(viewMatrix))*(normal-nonPerturbedNormal);
          dn.xz+=.21*detail+3.1*hit;
          vec4 bend=uReflectProjection*vec4(dn,0.);
          uv+=vec2(.088*bend.x,.055*bend.w);
          vec2 margin=smoothstep(vec2(0.),vec2(.085),min(uv,1.-uv));
          vec4 mirror=texture2D(uMirror,uv);
          float wet=uReflect*margin.x*margin.y*(.49+.38*f)*(1.-uSquall*.47);
          outgoingLight=outgoingLight*(1.-mirror.a*wet)+mirror.rgb*wet;
          diffuseColor.a=max(diffuseColor.a,.9*mirror.a*wet);
        }
        #include <opaque_fragment>
      `);
    };
    m.customProgramCacheKey = () => 'route-water-2';
    m.needsUpdate = true;
  }

  dispose() {
    this.reflection?.dispose();
  }

  reflect(renderer: THREE.WebGLRenderer, camera: THREE.Camera, eye: THREE.Vector3) {
    this.reflection?.update(renderer,eye,camera,this.root.matrixWorld,this.localEye);
  }

  /** Pre-compile coastal landmark and reflection shaders before WebXR presentation. */
  warm(renderer: THREE.WebGLRenderer): void {
    this.reflection?.warm(renderer);
  }

  /** Temporarily expose all distance-culled landmarks for one shader-compile pass. */
  withAllVisible(fn: () => void): void {
    const saved = this.visibleRange.map((item) => item.mesh.visible);
    try {
      for (const item of this.visibleRange) item.mesh.visible = true;
      fn();
    } finally {
      for (let i = 0; i < this.visibleRange.length; i++) this.visibleRange[i].mesh.visible = saved[i];
    }
  }

  setLight(sky: THREE.ShaderMaterial['uniforms']) {
    this.air.update(sky,this.viewYaw.value);
  }

  update(camera: THREE.Vector3, storm: number, snow: number, seconds: number) {
    this.seaTime.value = seconds;
    this.rain.value = storm * (1-snow);
    this.snow.value = snow;
    this.storm.value = storm;
    this.root.updateWorldMatrix(true,false);
    this.velocity.copy(this.travel);
    if (this.root.parent) this.velocity.transformDirection(this.root.parent.matrixWorld);
    this.velocity.setLength(this.meters/this.duration);
    this.localEye.copy(camera).applyMatrix4(this.inverse.copy(this.root.matrixWorld).invert());
    for (const item of this.visibleRange) item.mesh.visible = this.localEye.distanceToSquared(item.center) <= item.radiusSq;
  }
}
