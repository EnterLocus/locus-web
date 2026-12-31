import * as THREE from 'three';
import type { RoomField } from './RoomField';

/**
 * Small room-space cone trace. The same geometry survey used for walking
 * fills a single R8 volume. Its filtered levels approximate how much of a
 * hemisphere is occupied above each surface. No depth prepass, history,
 * screen edges, or view-dependent noise between left and right eyes.
 */
export function addContactShading(root: THREE.Object3D, field: RoomField, waterLight: THREE.Vector4, waterLevel: {value:number}, bounce: THREE.Vector4, skyColour: THREE.Vector3) {
  const { data, width, height, depth, size } = field.occluders();
  const volume = new THREE.Data3DTexture(data,width,height,depth);
  volume.format = THREE.RedFormat;
  volume.magFilter = THREE.LinearFilter;
  volume.minFilter = THREE.LinearMipmapLinearFilter;
  volume.generateMipmaps = true;
  volume.unpackAlignment = 1;
  volume.needsUpdate = true;

  const voxel = new THREE.Vector4(1 / width, 1 / height, 1 / depth, 1 / size);
  const origin = new THREE.Vector3(...field.bounds.min).addScalar(-2.5*size);
  const patched = new Set<THREE.MeshStandardMaterial>();
  const shade = (obj: THREE.Object3D) => {
    if (!(obj instanceof THREE.Mesh)) return;
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!(mat instanceof THREE.MeshStandardMaterial) || (mat.transparent && !mat.userData.locusMist) || patched.has(mat)) continue;
      patched.add(mat);
      const prior = mat.onBeforeCompile;
      const key = mat.customProgramCacheKey();
      // Authored per-vertex flexibility, shared by both eyes. Leaves
      // transmit a little skylight. Soil, canes and planters do not.
      const foliage = mat.userData.locusFoliage === true && !!obj.geometry.getAttribute('uv2');
      mat.customProgramCacheKey = () => key + (foliage ? '-locus-foliage' : '-locus-contact');
      mat.onBeforeCompile = (shader,renderer) => {
        prior.call(mat,shader,renderer);
        Object.assign(shader.uniforms, {
          uRoomSkyColour:{value:skyColour}, uBounce:{value:bounce}, uWaterLight:{value:waterLight}, uWaterLevel:waterLevel, uRoomOccupancy:{value:volume}, uVoxel:{value:voxel}, uVolumeBase:{value:origin},
        });
        if (foliage) {
          shader.vertexShader = `
            uniform vec4 uWaterLight;
            varying float vBlade;
            #ifndef USE_UV2
              attribute vec2 uv2;
            #endif
          ` + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            // x is peak deflection in metres, y encodes phase. The
            // common wind front leads the smaller tip oscillations.
            vBlade = step(.01,uv2.y);
            float t = uWaterLight.w;
            float phase = uv2.y * 6.2831853;
            float front = dot(position.xz,vec2(1.32,.74));
            float gust = sin(1.37*t+front)+.47*sin(2.6*t+front-.3*phase);
            vec2 flutter = sin(vec2(3.93,4.42)*t + vec2(phase+front,phase-front));
            transformed.xz += uv2.x * (vec2(.61,.24)*gust + .22*flutter);
            transformed.y += uv2.x * (.23*flutter.y-.1*gust);
          `);
          shader.fragmentShader = 'varying float vBlade;\n' + shader.fragmentShader;
        }
        shader.fragmentShader = `
          uniform highp sampler3D uRoomOccupancy;
          uniform vec4 uVoxel, uWaterLight, uBounce;
          uniform float uWaterLevel;
          uniform vec3 uRoomSkyColour, uVolumeBase;
        ` + shader.fragmentShader.replace('#include <lights_fragment_maps>', `
          #include <lights_fragment_maps>
          #if defined( RE_IndirectDiffuse )
            // Correct the sky contribution before adding any per-lamp
            // irradiance. Preserve colour in polished reflections.
            float neutral = dot(iblIrradiance,vec3(.2126,.7152,.0722));
            iblIrradiance = mix(iblIrradiance,vec3(neutral),uBounce.w);
            float facesUp = dot(vec3(viewMatrix[1]),geometryNormal);
            float skyFactor = uBounce.w*smoothstep(.0,1.,facesUp);
            iblIrradiance *= mix(vec3(1.),vec3(.54,.88,1.76),skyFactor);
            iblIrradiance *= uRoomSkyColour;
            radiance *= uRoomSkyColour;
            irradiance += uBounce.rgb*uRoomSkyColour*(1.-.42*facesUp)*mix(vec3(1.),vec3(.63,.91,1.52),skyFactor);
          #endif
        `).replace('#include <aomap_fragment>', `
          #include <aomap_fragment>
          // Reconstruct world space from the current eye. Geometric normals
          // keep a normal-mapped floor from shadowing its own wood grain.
          mat3 eyeToWorld = transpose(mat3(viewMatrix));
          #ifdef LOCUS_BAY
            vec3 voxelCoord = (vBayPoint-uVolumeBase)*uVoxel.w;
          #else
            vec3 voxelCoord = ((cameraPosition-uVolumeBase) - eyeToWorld*vViewPosition) * uVoxel.w;
          #endif
          vec3 voxelNormal = eyeToWorld * nonPerturbedNormal;
          vec3 tc = voxelCoord * uVoxel.xyz, nStep = voxelNormal * uVoxel.xyz;
          float nearAO = textureLod(uRoomOccupancy,tc + nStep * 1.65,1.05).r;
          float midAO = textureLod(uRoomOccupancy,tc + nStep * 3.15,2.14).r;
          float farAO = textureLod(uRoomOccupancy,tc + nStep * 5.85,3.13).r;
          float contact = max(0.,nearAO*.97 + midAO*.96 + farAO*.87 - .082);
          float occupancy = exp(-contact);
          // The same sun entering through the water above a Room also
          // lights it from outside. Only modulate the directional term,
          // leaving shadowed furniture and the Room's lamps alone.
          if(uWaterLight.z>0.0) {
            vec3 P = cameraPosition - eyeToWorld * vViewPosition;
            float influence = uWaterLight.z*(1.-smoothstep(uWaterLevel-.08,uWaterLevel+.08,P.y));
            vec2 sheet = (P.xz-P.y*uWaterLight.xy)*3.1;
            float t=uWaterLight.w;
            vec2 lens=sheet+.48*cos(sheet.yx*1.7+t*.92)
                           +.39*sin(sheet*.73-t*1.16);
            float caustic=sin(lens.x+t*.37)+.75*sin(lens.y*1.3-t*.27)
                           +.58*sin(dot(lens,vec2(.56,1.36))+t*.63);
            float beam=exp(-5.8*abs(caustic));
            vec3 daylight=vec3(.34,.74,.88)+vec3(.46,.85,1.23)*beam;
            reflectedLight.directDiffuse*=mix(vec3(1.),daylight,influence);
            reflectedLight.indirectDiffuse*=mix(vec3(1.),vec3(.73,.93,1.),influence);
          }
          // Veiling luminance from the open sky is most apparent in
          // deep shade and is absent in the dark or with no exterior light.
          float dome=clamp(voxelNormal.y,0.,1.);
          reflectedLight.indirectDiffuse *= 1.-uBounce.w*mix(vec3(.10,.11,.12),vec3(.52,.36,.16),dome);
          reflectedLight.indirectDiffuse += uBounce.w*mix(vec3(.007,.007,.012),vec3(.008,.012,.020),dome)*uRoomSkyColour;
          ${foliage ? `
            occupancy = mix(occupancy, .51 + .49*occupancy, vBlade);
            reflectedLight.indirectDiffuse += vBlade*diffuseColor.rgb*uBounce.rgb*
              uRoomSkyColour*vec3(1.22,.9,.43)*(.84-.34*voxelNormal.y);
          ` : ''}
          reflectedLight.indirectDiffuse *= occupancy;
          // Small secondary scatter in shaded corners. It requires some
          // exterior light and vanishes when looking into a dark hearth.
          reflectedLight.indirectDiffuse += uBounce.w*(1.-occupancy)*vec3(.010,.010,.014);
          reflectedLight.indirectSpecular *= mix(.4,1.,occupancy);
        `);
      };
      mat.needsUpdate = true;
    }
  };
  root.traverse(shade);
  return {volume,voxel,origin,dispose:()=>volume.dispose()};
}

export type RoomOcclusion = ReturnType<typeof addContactShading>;
