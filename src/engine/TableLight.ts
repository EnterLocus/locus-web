import * as THREE from 'three';

type LampGroup = { points: [number, number, number][]; circuit: string };
type Shade = { points: LampGroup['points']; height: number };

/** Some small, glossy pieces are too fine to have a useful lightmap
 * footprint. Give just these pieces a local source from their own table.
 * Binding in mesh space keeps the highlight fixed as the eye moves. */
export function tableLight(root: THREE.Object3D) {
  const circuits = new Map<string, {value: number}>();
  root.traverse(obj => {
    const shade = obj.userData.locusSilk as Shade | undefined;
    const group = obj.userData.locusLocalLamps as LampGroup | undefined;
    const lamps = group ?? shade;
    if (!lamps || !(obj instanceof THREE.Mesh) || !(obj.material instanceof THREE.MeshStandardMaterial)) return;
    const material = obj.material;
    const count = lamps.points.length;
    const points = lamps.points.map(p => new THREE.Vector3(...p));
    if (group && !circuits.has(group.circuit)) circuits.set(group.circuit, {value:0});
    material.customProgramCacheKey = () => `table-${shade ? 'silk' : 'glaze'}-${count}`;
    material.onBeforeCompile = shader => {
      shader.uniforms.uNearby = {value:points};
      shader.vertexShader = `
        uniform vec3 uNearby[${count}];
        varying vec3 vFilament;
      ` + shader.vertexShader.replace('#include <project_vertex>',`
        #include <project_vertex>
        vec3 nearest = uNearby[0]-position;
        for (int i=1; i<${count}; i++) {
          vec3 toLamp = uNearby[i]-position;
          if (dot(toLamp,toLamp)<dot(nearest,nearest)) nearest=toLamp;
        }
        vFilament = ${shade ? 'nearest' : 'mat3(modelViewMatrix)*nearest'};
      `);
      shader.fragmentShader = 'varying vec3 vFilament;\n' + shader.fragmentShader;
      if (shade) {
        shader.uniforms.uShadeHeight = {value:shade.height};
        shader.fragmentShader = 'uniform float uShadeHeight;\n' + shader.fragmentShader.replace(
          '#include <emissivemap_fragment>', silk);
      } else if (group) {
        shader.uniforms.uTable = circuits.get(group.circuit)!;
        shader.fragmentShader = 'uniform float uTable;\n' + shader.fragmentShader.replace(
          '#include <lights_fragment_end>', porcelain);
      }
    };
  });
  if (!circuits.size) return;
  return (on:boolean, off:ReadonlySet<string>, gain:number) => {
    for (const [name, power] of circuits) power.value = on && !off.has(name) ? gain : 0;
  };
}

// A paper diffuser, its pleats and the two thicker hems around its hoops.
// Integrate over the pixel footprint as the pleats become subpixel.
const silk = /* glsl */ `
  #include <emissivemap_fragment>
  float h = vFilament.z / uShadeHeight;
  float hem = 1.-smoothstep(.446,.496,abs(h));
  float a = 36.*atan(vFilament.y,vFilament.x);
  float f = fwidth(a);
  float flutes = (1.-smoothstep(1.,3.14,f))*(.10*cos(a)+.038*sin(a*2.));
  float edge = abs(dot(normalize(vViewPosition),normalize(vNormal)));
  float shade = (.41+.59*hem)*(.79+.21*edge);
  float center = exp(-8.*(h-.026)*(h-.026));
  diffuseColor.rgb *= shade*(.72+flutes);
  totalEmissiveRadiance *= shade*(.36+.83*center+flutes)*vec3(1.,.83,.57);
`;

// Diffuse light wraps around the ceramic. The angular size of the shade
// and the surface roughness both broaden the specular lobe. The short
// cutoff excludes other objects merged in the same material batches.
const porcelain = /* glsl */ `
  #include <lights_fragment_end>
  float d2 = dot(vFilament,vFilament);
  if (uTable>0. && d2<.58) {
    vec3 L = vFilament*inversesqrt(max(.00001,d2));
    float NdotL = dot(normal,L);
    float falloff = (1.-smoothstep(.22,.58,d2))/(.055+d2);
    vec3 flux = vec3(1.,.596,.308)*(.16*uTable*falloff);
    reflectedLight.directDiffuse += material.diffuseColor*flux*(.16+.84*max(0.,NdotL));
    vec3 H = normalize(L+normalize(vViewPosition));
    float exponent = 2./(.012+roughnessFactor*roughnessFactor*.53+.0022/(.013+d2));
    float highlight = pow(max(0.,dot(normal,H)),exponent);
    reflectedLight.directSpecular += flux*(highlight*max(0.,NdotL)*exponent*.009);
  }
`;
