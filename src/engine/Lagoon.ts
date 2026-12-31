// The depth adjustment follows the refracted albedo sample. It changes
// the length of the light path as well as the colour of the sea floor.
export const lagoonGLSL = /* glsl */ `
  #ifdef CONTACT_SHORE
    vec4 lagoonBed(vec2 bedUv, vec2 localXZ, float deepT, out float relief) {
      relief=0.;
      if (uBedTile<=0.) return texture2D(uBedTex,bedUv);
      // Estimate the anisotropic footprint before perturbing the ray.
      // Pure screen derivatives of the disturbed lookup pulse between
      // mip levels on a stationary bed when a capillary wave passes.
      vec2 base = localXZ / uBedTile;
      vec2 footprintUV = mix(base,bedUv,.48);
      vec2 du=dFdx(footprintUV), dv=dFdy(footprintUV);
      vec4 bedSample = textureGrad(uBedTex,bedUv,du,dv);

      // Mix two independent orientations of the same authored bed on
      // broad sand channels. The noise and the current stay in metres.
      mat2 fan=mat2(.241,.711,-.711,.241);
      vec4 reef = textureGrad(uBedTex,fan*bedUv+.38,fan*du,fan*dv);
      float sediment = fieldNoise(bedUv*1.56+vec2(4.73,11.2));
      float run=smoothstep(3.4,10.4,length(localXZ));
      float seam=smoothstep(.27,.68,sediment+.43*(bedSample.g-reef.g)-(1.-run)*.38);
      bedSample=mix(bedSample,reef,seam);
      vec2 bay = bedUv*uBedTile;
      float grain = fieldNoise(bay*.96+vec2(1.7,4.5));
      float porous = fieldNoise(bay*2.71)-.5;
      float shoal=fieldNoise(bay*.074-vec2(3.54,5.7));
      float variety=fieldNoise(bay*.33+sediment*1.26);
      float m=shoal+.52*(variety-.5)+.33*(grain-.5)+.16*porous;
      float sand=smoothstep(.44,.69,m);
      float rubble=(1.-smoothstep(.19,.47,m));
      float pool = .38+.62*run;
      // Sediment can cover bright sand. Keep the exposed faces of
      // darker rocks above it so they retain their shadows at mid range.
      float wash=pool*(.11+.89*sand)*mix(.067,1.,smoothstep(.12,.57,bedSample.g));
      wash*=.31+.69*smoothstep(.12,.49,deepT);
      float cover=pool*rubble*.77;
      bedSample.rgb=mix(bedSample.rgb,vec3(.713,.685,.644),wash*.60);
      bedSample.rgb*=1.-cover*(.37+.35*variety-.17*porous);
      bedSample.rgb=mix(bedSample.rgb,bedSample.rgb*reef.rgb*1.65,cover*.44);
      bedSample.rgb*=mix(vec3(1.),vec3(.76,1.07,1.135),wash);
      bedSample.g+=.035*(grain-.5);
      relief=wash*.47-cover*.21;
      return bedSample;
    }
  #endif
`;
