export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type QuatXYZW = [number, number, number, number];

export interface OrbitTables {
  url: string;
  lensWidth: number;
  polar: Vec2;
  noise: Vec2;
  halo: Vec2;
}

export interface BlackHoleSpec {
  yawDegrees: number;
  elevationDegrees: number;
  observerRadius: number;
  discMapMaxAngleDegrees: number;
  drift: { axis: 'up' | 'right' | 'view'; degreesPerSecond: number };
  disc: {
    inner: number; outer: number; spin: number; iscoPeriodSeconds: number;
    profileExponent: number; contrast: number; peakTemperatureKelvin: number;
    regenerationSeconds: number; textureLogSpan: number; exposure: number;
  };
  flares?: {
    intervalSeconds: number; lifeSeconds: number; brightness: number;
    radiusRange: Vec2; width: number; arcLength: number;
  };
  glow: number;
  doppler: number;
  tables: OrbitTables;
  compact: OrbitTables;
}

export interface TransformSpec {
  translationMeters?: Vec3;
  orientationXYZW?: QuatXYZW;
  scale?: Vec3;
}

export interface Bounds3 {
  min: Vec3;
  max: Vec3;
}

export interface SeatPoint {
  /** Optional flat-screen framing. XR pitch always comes from tracking. */
  initialPitchDegrees?: number;
  id: string;
  title: string;
  anchorXZ: Vec2;
  sourceFloorOffset: number;
  eyeHeight: number;
  yawRadians: number;
}

export interface SeatGroup {
  id: string;
  title: string;
  seatIDs: string[];
}

export interface LuminaireProxy {
  type: 'point' | 'spot';
  anchorEntity?: string;
  intensityLumens?: number;
  attenuationRadiusMeters?: number;
  colorTemperatureKelvin?: number;
  innerAngleDegrees?: number;
  outerAngleDegrees?: number;
  direction?: Vec3;
  castsShadow?: boolean;
}

export interface LuminaireGroup {
  id: string;
  displayName: string;
  entities: string[];
  illuminatedEntities?: string[];
  nearTeleportIDs?: string[];
  authoredColor?: {
    mode: 'temperature' | 'srgb';
    kelvin?: number;
    srgb?: Vec3;
  };
  controls?: {
    brightnessEVRange?: [number, number];
    temperatureKelvinRange?: [number, number];
    supportsFullColor?: boolean;
  };
  proxy?: LuminaireProxy;
  proxies?: LuminaireProxy[];
}

export interface BakedIndirectLayer {
  luminaireGroupID: string;
  url: string;
  width: number;
  height: number;
}

export interface BakedIndirectSpec {
  contactUrl?: string;
  entities: string[];
  mode: 'radiance' | 'irradiance';
  irradianceScale: number;
  layers: BakedIndirectLayer[];
  image?: { url: string; width: number; height: number } | null;
}

export interface ParticleEffectSpec {
  id: string;
  displayName: string;
  preset: 'fire' | string;
  anchorEntity: string;
  sizeMeters: Vec3;
}

export interface RoomPoseOffset {
  translationMeters?: Vec3;
  rotation?: { axis: Vec3; angleDegrees: number };
}

export interface RoomPose extends RoomPoseOffset {
  entityName: string;
  durationSeconds?: number;
  delaySeconds?: number;
  timing?: 'linear' | 'easeInOut' | 'easeOut';
  keyframes?: Array<RoomPoseOffset & { at: number; fromStateIDs?: string[] }>;
}

export interface InteractiveStateItem {
  id: string;
  displayName: string;
  emissives?: Array<{ entityName: string; scale: number; durationSeconds?: number }>;
  particleEffects?: Array<{ particleEffectID: string; intensity: number; durationSeconds?: number }>;
  poses?: RoomPose[];
}

export interface InteractiveStateControl {
  id: string;
  displayName: string;
  kind?: string;
  defaultStateID: string;
  targetEntities?: string[];
  states: InteractiveStateItem[];
}

export interface AmbientAnimationSpec {
  luminaireGroupID?: string;
  id: string;
  displayName: string;
  entityName: string;
  animationName: string;
  isEnabledByDefault?: boolean;
  defaultSpeed?: number;
  speedRange?: [number, number];
}

export interface SoundPlacement {
  type: 'ambient' | 'point' | 'points' | 'region';
  frame?: 'view' | 'room';
  rolloff?: number;
  point?: {
    azimuthDegrees?: number;
    elevationDegrees?: number;
    distanceMeters?: number;
    positionMeters?: Vec3;
  };
  points?: Array<{
    azimuthDegrees?: number;
    elevationDegrees?: number;
    distanceMeters?: number;
    positionMeters?: Vec3;
  }>;
  azimuthCenterDegrees?: number;
  azimuthSpanDegrees?: number;
  elevationRangeDegrees?: [number, number];
  distanceRangeMeters?: [number, number];
}

export interface SoundSourceSpec {
  id: string;
  title: string;
  role: 'background' | 'effect' | 'music';
  gain: number;
  clips: string[];
  placement: SoundPlacement;
  playback: {
    type: 'loop' | 'random';
    fadeInSeconds?: number;
    fadeOutSeconds?: number;
    intervalSeconds?: [number, number];
    maxConcurrent?: number;
    avoidImmediateRepeat?: boolean;
  };
}

export interface SoundManifest {
  version: number;
  backgroundPriority: number;
  sources: SoundSourceSpec[];
}

export interface WaterRegionSpec {
  id: string;
  pose?: TransformSpec;
  shape?: 'rectangle' | 'disc';
  sizeMeters: Vec2;
  surface?: {
    motion?: string;
    waveHeightMeters?: number;
    waveLengthMeters?: number;
    waveSpeed?: number;
    directionDegrees?: number;
    flowMetersPerSecond?: Vec2;
    roughness?: number;
  };
  optics?: {
    color?: Vec3;
    absorptionPerMeter?: Vec3;
    reflectionBlur?: number;
    sunGlint?: number;
  };
  bed?: {
    albedoUrl?: string;
    depthMeters?: number;
    reliefMeters?: number;
    tileMeters?: number;
    extentMeters?: [number, number, number, number];
    caustics?: number;
    deepening?: {
      startMeters?: number;
      endMeters?: number;
      depthMeters?: number;
      color?: Vec3;
      shoreSlope?: number;
      rmsSlope?: number;
      waveSlopeScale?: number;
      chopSlope?: number;
    };
  };
  glow?: {
    strength?: number;
    color?: Vec3;
    pulseHz?: number;
    sparkle?: number;
  };
  blend?: {
    panoramaMaskUrl?: string;
    horizonSkirt?: boolean;
    roomKeepOut?: boolean;
  };
  contactCalibration?: {
    sourcePanoramaUrl?: string;
    landMeshUrl?: string;
    waterCoverageUrl?: string;
    reflectionPanoramaUrl?: string;
    referenceYawDegrees?: number;
    landTextureUrl?: string;
    referenceEyeHeightMeters?: number;
    referenceSkyCenterMeters?: Vec3;
  };
}

export interface WaterBlock {
  preset?: string;
  regions: WaterRegionSpec[];
}

export interface SupportSummary {
  supported: string[];
  degraded: string[];
}

export interface ModelFile {
  stats?: { glbByteCount: number };
  gzipParts?: { url: string; bytes: number }[];
}

export interface ModulePose {
  position: Vec3;
  yawDegrees?: number;
  rotationDegrees?: Vec3;
  scale?: Vec3;
  castShadow?: boolean;
}

export interface RoomModule extends ModelFile {
  id: string;
  sceneUrl: string;
  bounds: Bounds3;
  poses: ModulePose[];
  shadowCutoffMeters?: number | null;
  bakedIndirect?: BakedIndirectSpec | null;
  luminaireBindings: {luminaireGroupID:string; entities:string[]}[];
}

export interface RoomManifest extends ModelFile {
  repeatableModules?: RoomModule[];
  underwaterInterior?: {dry: boolean; boxes?: Array<{minMeters:Vec3;maxMeters:Vec3}>} | null;
  id: string;
  internalId: string;
  title: string;
  caption: string;
  license: string;
  downloadVersion: string;
  thumbnailUrl?: string | null;
  sceneUrl: string;
  bounds: Bounds3;
  stats: {
    meshCount: number;
    triangleCount: number;
    materialCount: number;
    animationCount: number;
    glbByteCount: number;
  };
  anchors: Record<string, { position: Vec3; quaternionXYZW: QuatXYZW; scale: Vec3 }>;
  animationNames: string[];
  viewForwardYawRadians?: number | null;
  viewGroundFloorOffsetMeters?: number | null;
  viewGroundKeepOut: boolean;
  viewGroundFootprint?: {
    polygons?: Vec2[][];
    bottomHeightsMeters?: number[];
  } | null;
  previewCamera?: { yawDegrees?: number; pitchDegrees?: number; zoom?: number } | null;
  seats: SeatPoint[];
  seatGroups: SeatGroup[];
  lighting: {
    luminaireGroups: LuminaireGroup[];
    headlamp?: { origin: Vec3; axis: Vec3 };
    bakedIndirect?: BakedIndirectSpec | null;
  };
  rendering?: {
    softenedReflectionEntities?: string[];
    uiFadeEntities?: string[];
  };
  water?: WaterBlock | null;
  particleEffects: ParticleEffectSpec[];
  interactiveStates: InteractiveStateControl[];
  ambientAnimations: AmbientAnimationSpec[];
  atmosphericMist?: {
    startDistanceMeters: number;
    endDistanceMeters: number;
    curveExponent?: number;
    maxOpacity?: number;
  } | null;
  sound?: SoundManifest | null;
  features: string[];
  support: SupportSummary;
  credit: string;
}

export interface SunPathGradeStop {
  elevationDegrees: number;
  color: Vec3;
}

export interface SunPathLightStop {
  elevationDegrees: number;
  color: Vec3;
  ambientEV?: number;
}

export interface SunPathSpec {
  sunFreeSky?: boolean;
  startHour?: number;
  dayDurationSeconds?: number;
  maxElevationDegrees?: number;
  peakIlluminanceLux?: number;
  nightIlluminanceLux?: number;
  daySky?: { haze?: number; exposure?: number };
  disc?: { skyMaskUrl?: string; angularSizeDegrees?: number; intensity?: number };
  panoramaGrade?: { stops: SunPathGradeStop[] };
  light?: { stops: SunPathLightStop[]; midground?: boolean };
  panoramaBlend?: {
    url?: string;
    dayElevationDegrees?: number;
    nightElevationDegrees?: number;
    nightGrade?: Vec3;
  };
}

export interface SkySpec {
  paintedHorizon?: boolean;
  maskUrl?: string;
  skylineUrl?: string;
  defaultMode?: string;
  stars?: {
    seed?: number;
    twinkle?: number;
    brightness?: number;
    milkyWay?: { style?: string; brightness?: number; centerAzimuthDegrees?: number; centerElevationDegrees?: number; tiltDegrees?: number };
  };
  moon?: {
    azimuthDegrees?: number;
    elevationDegrees?: number;
    illumination?: number;
    brightness?: number;
    sizeScale?: number;
    drawnDiameterDegrees?: number;
  };
  aurora?: {
    northAzimuthDegrees?: number;
    arcs?: Array<{ elevationDegrees: number; brightness: number }>;
    palette?: 'classic' | 'storm' | 'low-latitude' | string;
    intensity?: number;
  };
}

export interface CelestialSpec {
  version?: number;
  backgroundPanoramaUrl?: string;
  dayTextureUrl?: string;
  nightTextureUrl?: string;
  cloudTextureUrl?: string;
  yawDegrees?: number;
  elevationDegrees?: number;
  distanceMeters?: number;
  radiusMeters?: number;
  angularDiameterDegrees?: number;
  rotationPeriodSeconds?: number;
  initialRotationDegrees?: number;
  axialTiltDegrees?: number;
  sunAzimuthDegrees?: number;
  sunElevationDegrees?: number;
  nightGain?: number;
  atmosphereStrength?: number;
  atmosphereColor?: Vec3;
  cloudHeightRatio?: number;
  cloudDriftRatio?: number;
  cloudShadowStrength?: number;
  polarRadiusRatio?: number;
}

export interface ViewMidgroundSpec extends ModelFile {
  animationNames?: string[];
  glbUrl?: string;
  transform?: TransformSpec;
  terrainEntities?: string[];
  skyEntities?: string[];
  windSway?: {
    entities: string[];
    amplitudeDegrees: number;
    periodSeconds: number;
    directionDegrees?: number;
    wavelengthMeters?: number;
  };
  textureFlow?: Array<{
    entities: string[];
    uvVelocity: Vec2;
  }>;
  bounds?: Bounds3;
}

type PatchBounds = [number, number, number, number];
export interface VideoPatches {
  maskUrl: string;
  urls: string[];
  regions: {source: number; bounds: PatchBounds; mappingBounds: PatchBounds; sourceRect: PatchBounds}[];
}

export interface UnderwaterSpec {
  surfaceMeters: number;
  extinction: Vec3;
  shafts: number;
  sunDirection: Vec3;
  caustics: number;
  roomInfluence: number;
}

export interface FieldBatches {
  urls: string[];
  byteCounts?: number[];
  gzipParts?: ModelFile['gzipParts'];
  triangles: number;
}

export interface MotionFieldSpec extends FieldBatches {
  compact?: FieldBatches;
  spanMeters: Vec2;
  speed: number;
  underwater?: UnderwaterSpec | null;
}

export interface CloudSea {
  altitudeMeters: number;
  reliefMeters: number;
  windMetersPerSecond: number;
  windTowardDegrees: number;
  shellHeightMeters?: number;
  shellCount?: number;
  macroTileMeters?: number;
  detailTileMeters?: number;
  opacity?: number;
  coverage?: number;
  silverLining?: number;
  selfShadow?: number;
  exposure?: number;
  cloudTint?: Vec3;
}

export interface ViewManifest {
  flexibleMotion?: MotionFieldSpec | null;
  media?: VideoPatches | null;
  id: string;
  internalId: string;
  title: string;
  caption: string;
  license: string;
  downloadVersion: string;
  thumbnailUrl?: string | null;
  panorama: {
    url: string;
    url8k?: string | null;
    width: number;
    height: number;
    sourceWidth?: number;
    sourceHeight?: number;
    initialYawDegrees: number;
  };
  skyRadiusMeters: number;
  environment: {
    iblUrl?: string;
    skyGainEV?: number;
    exposureEV?: number;
    horizonPitchDegrees?: number;
    condition?: 'day' | 'dusk' | 'night' | 'overcast' | string;
    colorGrade?: { contrast?: number; saturation?: number };
    directSun?: {
      enabled?: boolean;
      azimuthDegrees?: number;
      elevationDegrees?: number;
      illuminanceLux?: number;
    };
    sunPath?: SunPathSpec;
  };
  sky?: SkySpec | null;
  clouds?: {
    maskUrl?: string;
    fillUrl?: string;
    windMetersPerSecond?: number;
    windTowardDegrees?: number;
    horizonDegrees?: number;
  } | null;
  celestial?: CelestialSpec | null;
  nearOrbit?: { version?: number; altitudeKilometers?: number; rotationPeriodSeconds?: number } | null;
  blackHole?: BlackHoleSpec | null;
  cloudSea?: CloudSea | null;
  water?: WaterBlock | null;
  shore?: ShoreSpec | null;
  weatherCloudsDefaultVisible?: boolean;
  fireflies: Array<{
    id: string;
    centerMeters: Vec3;
    sizeMeters: Vec3;
    count: number;
    color?: Vec3;
    sizeMillimeters?: number;
    driftMetersPerSecond?: number;
    blink?: { periodSeconds?: number; duty?: number; jitter?: number };
  }>;
  pointLights?: {
    groups: Array<{
      id: string;
      color: Vec3;
      behavior?: { type: 'twinkle' | 'blink'; amplitude?: number; speed?: number; periodSeconds?: number };
      lights: Array<[number, number, number, number]>;
    }>;
  } | null;
  midground?: ViewMidgroundSpec | null;
  ambientAnimations: AmbientAnimationSpec[];
  sound?: SoundManifest | null;
  features: string[];
  support: SupportSummary;
  credit: string;
}

export interface SkyMaps {
  galaxyUrl: string;
  starsUrl: string;
  moonUrl: string;
  elevationUrl?: string;
}

export interface CatalogData {
  sharedSky?: SkyMaps;
  journeys?: Array<{roomId: string; viewId: string}>;
  schemaVersion: number;
  profile: string;
  defaultRoomId: string;
  defaultViewId: string;
  rooms: RoomManifest[];
  views: ViewManifest[];
}

export interface AttributionItem {
  packageID: string;
  kind: 'room' | 'view';
  title: string;
  downloadFileName: string;
  downloadVersion: string;
  appVersion: string;
  differsFromApp: boolean;
  packageSHA256: string;
  distributionLicense: string;
  distributionLicenseName?: string;
  distributionLicenseURL?: string;
  distributionLicenseFullTextURL?: string;
  galleryPageURL?: string | null;
  reviewEvidence: string;
  creatorOrAgency?: string | null;
  requestedCredit?: string | null;
  sourcePageURL?: string | null;
  originalAssetURL?: string | null;
  provenanceLicense?: { identifier?: string; name?: string; url?: string } | null;
  provenanceRights?: { statement?: string; url?: string } | null;
  modificationNotes?: string | null;
  thirdPartyNotices?: Array<{
    label: string;
    noticeURL?: string;
    licenseURL?: string;
    license?: string;
    url?: string;
  }>;
  webModifications: string;
  excludedAudio: string[];
}

export interface AttributionsData {
  sharedSky?: {
    credit: string;
    sources: Array<{url: string; label: string; data: string}>;
    rightsURL: string;
    changes: string;
  };
  schemaVersion: number;
  codeLicense: string;
  notice: string;
  items: AttributionItem[];
}

export interface ShoreSpec {
  version: 1;
  frame?: { translationMeters: Vec3; yawDegrees: number };
  bed?: { url: string; width: number; height: number; sizeMeters: Vec2; centerMeters: Vec2; heightRangeMeters: Vec2 };
  swell: { height: number; period: number; windChop: number; curl: number };
  light: { azimuthDegrees: number; elevationDegrees: number; color: Vec3; night: number; follow?: 'none' | 'sun' | 'moon' };
  sky: { zenith: Vec3; horizon: Vec3 };
  water: { deep: Vec3; shallowScatter: Vec3; crestScatter: Vec3; absorption: Vec3; clarity: number };
  sand: { dry: Vec3; wet: Vec3; wetBand?: boolean };
  foam: number;
  sparkle: number;
  exposure: number;
}
