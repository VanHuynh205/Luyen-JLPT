import type { ResolvedTheme } from "@/hooks/useThemePreference";
import { useFrame, useThree } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { ASSETS_3D } from "./assetManifest";
import { PRE_GATE_STOP_OFFSET_M } from "./cameraRig";
import { EXAM_GATE_INDEX, resolveAtmosphereTarget } from "./corridorMap";
import type { QualityBudget } from "./corridorTypes";
import {
  type SpringSettings,
  type SpringUniforms,
  springWindGLSL,
} from "./springWind";
import { TORII_SCENE_PALETTE } from "./tokens";

export { EXAM_GATE_INDEX, resolveAtmosphereTarget };

export const SPRING_DAYLIGHT_LIGHTING = {
  toneMappingExposure: 0.98,
  sunPositionOffset: [-17, 14.5, 14] as const,
  sunIntensityDay: 2.39,
  sunIntensityNight: 0.78,
  hemiSkyDay: "#7CB4EC",
  hemiGroundDay: "#B4AC9C",
  hemiIntensityDay: 0.85,
  hemiIntensityNight: 0.48,
  shadowFillColorDay: "#BDD8F5",
  shadowFillIntensityDay: 0.46,
  moonRimIntensityNight: 1.15,
  environmentIntensityDay: 0.72,
  environmentIntensityNight: 0.42,
  fogDensityDay: 0.0051,
  fogDensityNight: 0.0092,
} as const;

const BLEND_SPEED_PER_SEC = 1.45;
const BLEND_EPSILON = 0.002;
const MAX_DELTA_SEC = 0.18;
const LANTERN_GLOW_THRESHOLD = 0.15;
const EXAM_APPROACH_NIGHT_DISTANCE_M = 22;

const DAY_FOG_DENSITY = SPRING_DAYLIGHT_LIGHTING.fogDensityDay;
const NIGHT_FOG_DENSITY = SPRING_DAYLIGHT_LIGHTING.fogDensityNight;

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  ${springWindGLSL}
  uniform float uNightBlend;
  uniform vec3 uDayZenith;
  uniform vec3 uDayHorizon;
  uniform vec3 uDaySunTint;
  uniform vec3 uNightZenith;
  uniform vec3 uNightHorizon;
  uniform vec3 uNightMoonTint;

  varying vec3 vWorldDir;

  float hashSky(vec2 p) {
    vec3 a = fract(p.xyx * vec3(.1031,.103,.0973));
    a += dot(a,a.yzx+33.33);
    return fract((a.x+a.y)*a.z);
  }
  float vapor(vec2 p) {
    vec2 i=floor(p), f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hashSky(i),hashSky(i+vec2(1,0)),f.x),
               mix(hashSky(i+vec2(0,1)),hashSky(i+1.),f.x),f.y);
  }
  const mat2 turn = mat2(1.67,1.21,-1.21,1.67);
  vec3 daySky(vec3 dir) {
    float up = max(dir.y,0.);
    vec3 sky = mix(uDayHorizon,uDayZenith,1.-exp(-2.8*up));
    vec3 sunDir = vec3(-.64,.54,.53);
    sky += uDaySunTint*.12*pow(max(dot(dir,sunDir),0.),12.);

    vec2 p = dir.xz*(1.9/(up+.32)) - windDir*(uCloudSpeed*uTime);
    float body = vapor(p);
    // Folding the finer noise at its middle leaves round lobes.
    float lobes = abs(2.*vapor(turn*p+4.)-1.);
    float cloud = .62*body + .25*lobes + .17*vapor(turn*turn*p*1.4)
      + .07*(vapor(turn*turn*turn*p*1.9)-.5);
    float cover = smoothstep(.515,.565,cloud)*smoothstep(.03,.20,dir.y);
    // Compare with the cloud overhead: lit crowns above cool flat bases.
    float lit = smoothstep(-.20,.16,body-vapor(p*.84+sunDir.xz*.12)+.22*(lobes-.4));
    vec3 cloudColor = mix(vec3(.60,.735,.87),vec3(1.,1.,.985),lit);
    return mix(sky,cloudColor,cover*.96);
  }

  vec3 nightSky(vec3 dir) {
    float up = max(dir.y,0.);
    vec3 sky = mix(uNightHorizon,uNightZenith,pow(up,.58));

    vec2 p = dir.xz*(64./(up+.55));
    float seed = hashSky(floor(p));
    vec2 centre = .2+.6*fract(seed*vec2(71.3,313.7));
    float star = step(.90,seed)*(1.-smoothstep(.03,.12,distance(fract(p),centre)));
    star *= mix(.25,1.,fract(seed*997.1))*smoothstep(.05,.30,up);

    float moon = max(dot(dir,vec3(.4229,.5438,-.7250)),0.);
    float halo = .022*pow(moon,14.) + .16*pow(moon,160.);
    sky += uNightMoonTint*(halo + star*(1.-pow(moon,14.)));
    return mix(sky,vec3(.86,.90,.96),smoothstep(.99945,.99962,moon));
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float night = clamp(uNightBlend,0.,1.);
    // Only the dusk blend pays for both skies.
    vec3 sky = night < 1. ? daySky(dir) : vec3(0.);
    if (night > 0.) sky = mix(sky,nightSky(dir),night);
    gl_FragColor = vec4(sky,1.);
    // No tone mapping: scene fog is applied after it, so the horizon and the
    // fogged hills only meet when the sky is display-referred as well.
    #include <colorspace_fragment>
  }
`;

export function computeLanternGlow(nightBlend: number): number {
  if (nightBlend <= LANTERN_GLOW_THRESHOLD) {
    return 0;
  }
  return THREE.MathUtils.smoothstep(nightBlend, LANTERN_GLOW_THRESHOLD, 0.9);
}

type EnvKey = "morning" | "night";
const pendingSkies = new Map<EnvKey, Promise<THREE.DataTexture>>();

/** Starts the sky early. The next loadEnvironment call takes over the request. */
export function preloadEnvironment(key: EnvKey): void {
  if (pendingSkies.has(key)) return;
  const sky = new RGBELoader().loadAsync(ASSETS_3D.env[key]);
  pendingSkies.set(key, sky);
  // A failed request must not be handed to the scene once the network is back.
  sky.catch(() => {
    if (pendingSkies.get(key) === sky) pendingSkies.delete(key);
  });
}

/** The caller owns and disposes the returned texture. */
export function loadEnvironment(key: EnvKey): Promise<THREE.DataTexture> {
  preloadEnvironment(key);
  const sky = pendingSkies.get(key)!;
  pendingSkies.delete(key);
  return sky;
}

const SHADOW_STEP_M = 5;
const LANTERN_SPACING_M = 10;
const snap = (value: number, step: number) => Math.round(value / step) * step;

/** Centre of the sun's shadow map. Steps along with the camera and lands on each gate stop. */
export function shadowFocusZ(eyeZ: number): number {
  return snap(eyeZ - PRE_GATE_STOP_OFFSET_M, SHADOW_STEP_M) - 2;
}

/** The lantern pair ahead of the camera, lit by the two real point lights. */
export function lanternPairZ(eyeZ: number): number {
  return snap(eyeZ - PRE_GATE_STOP_OFFSET_M, LANTERN_SPACING_M) + 1.65;
}

export interface ToriiAtmosphereProps {
  uniforms: SpringUniforms;
  settings: SpringSettings;
  gateIndex: number;
  gateZ: number;
  theme: ResolvedTheme;
  budget: QualityBudget;
  reducedMotion?: boolean;
  nightBlendRef: MutableRefObject<number>;
  lanternGlowRef: MutableRefObject<number>;
  atmosphereBlendingRef: MutableRefObject<boolean>;
  liveCameraZRef?: MutableRefObject<number | null>;
  cameraMovingRef?: MutableRefObject<boolean>;
  onEnvLoaded?: (envKey: "morning" | "night") => void;
  onEnvFailed?: () => void;
}

const DAY_FOG_COLOR = new THREE.Color(TORII_SCENE_PALETTE.morning.fogTint);
const NIGHT_FOG_COLOR = new THREE.Color(TORII_SCENE_PALETTE.night.fogTint);
const DAY_SUN_COLOR = new THREE.Color("#ffefcf");
const NIGHT_MOON_COLOR = new THREE.Color(
  TORII_SCENE_PALETTE.night.moonlightTint,
);
const DAY_HEMI_SKY = new THREE.Color(SPRING_DAYLIGHT_LIGHTING.hemiSkyDay);
const NIGHT_HEMI_SKY = new THREE.Color(TORII_SCENE_PALETTE.night.skyZenith);
const DAY_HEMI_GROUND = new THREE.Color(SPRING_DAYLIGHT_LIGHTING.hemiGroundDay);
const NIGHT_HEMI_GROUND = new THREE.Color("#182038");
const DAY_SHADOW_FILL_COLOR = new THREE.Color(
  SPRING_DAYLIGHT_LIGHTING.shadowFillColorDay,
);

export function ToriiAtmosphere({
  uniforms,
  settings,
  gateIndex,
  gateZ,
  theme,
  budget,
  reducedMotion = false,
  nightBlendRef,
  lanternGlowRef,
  atmosphereBlendingRef,
  liveCameraZRef,
  cameraMovingRef,
  onEnvLoaded,
  onEnvFailed,
}: ToriiAtmosphereProps) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);

  const targetBlend = resolveAtmosphereTarget(gateIndex, theme);
  const targetBlendRef = useRef<0 | 1>(targetBlend);
  targetBlendRef.current = targetBlend;
  const gateIndexRef = useRef(gateIndex);
  gateIndexRef.current = gateIndex;
  const gateZRef = useRef(gateZ);
  gateZRef.current = gateZ;
  const themeRef = useRef<ResolvedTheme>(theme);
  themeRef.current = theme;
  const onEnvLoadedRef = useRef(onEnvLoaded);
  onEnvLoadedRef.current = onEnvLoaded;
  const onEnvFailedRef = useRef(onEnvFailed);
  onEnvFailedRef.current = onEnvFailed;

  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const sunTargetRef = useRef<THREE.Object3D | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const rimLightRef = useRef<THREE.DirectionalLight | null>(null);
  const lanternLightLRef = useRef<THREE.PointLight | null>(null);
  const lanternLightRRef = useRef<THREE.PointLight | null>(null);
  const fogRef = useRef<THREE.FogExp2 | null>(null);
  const bgColorRef = useRef<THREE.Color>(new THREE.Color());
  const pmremCacheRef = useRef<
    Partial<Record<"morning" | "night", THREE.WebGLRenderTarget>>
  >({});

  const skyGeometry = useMemo(() => new THREE.SphereGeometry(240, 28, 18), []);

  const skyMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          ...uniforms,
          uNightBlend: { value: 0 },
          uDayZenith: {
            value: new THREE.Color(TORII_SCENE_PALETTE.morning.skyZenith),
          },
          uDayHorizon: {
            value: new THREE.Color(TORII_SCENE_PALETTE.morning.skyHorizon),
          },
          uDaySunTint: {
            value: new THREE.Color(TORII_SCENE_PALETTE.morning.sunTint),
          },
          uNightZenith: {
            value: new THREE.Color(TORII_SCENE_PALETTE.night.skyZenith),
          },
          uNightHorizon: {
            value: new THREE.Color(TORII_SCENE_PALETTE.night.skyHorizon),
          },
          uNightMoonTint: {
            value: new THREE.Color(TORII_SCENE_PALETTE.night.moonlightTint),
          },
        },
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
      }),
    [uniforms],
  );

  // Initialize refs & fog/background once on mount without flash.
  useEffect(() => {
    const initialBlend = targetBlendRef.current;
    nightBlendRef.current = initialBlend;
    lanternGlowRef.current = computeLanternGlow(initialBlend);
    atmosphereBlendingRef.current = false;

    const fog = new THREE.FogExp2(
      initialBlend > 0.5
        ? TORII_SCENE_PALETTE.night.fogTint
        : TORII_SCENE_PALETTE.morning.fogTint,
      THREE.MathUtils.lerp(DAY_FOG_DENSITY, NIGHT_FOG_DENSITY, initialBlend),
    );
    fogRef.current = fog;
    scene.fog = fog;

    bgColorRef.current.copy(DAY_FOG_COLOR).lerp(NIGHT_FOG_COLOR, initialBlend);
    scene.background = bgColorRef.current;
    skyMaterial.uniforms.uNightBlend.value = initialBlend;

    return () => {
      scene.fog = null;
      scene.background = null;
      fogRef.current = null;
    };
  }, [
    scene,
    skyMaterial,
    nightBlendRef,
    lanternGlowRef,
    atmosphereBlendingRef,
  ]);

  // Single managed local HDRI environment loader with cached morning/night PMREM reuse.
  useEffect(() => {
    let cancelled = false;
    const envKey: "morning" | "night" = targetBlend === 1 ? "night" : "morning";
    const cached = pmremCacheRef.current[envKey];
    if (cached) {
      if (scene.environment !== cached.texture) {
        scene.environment = cached.texture;
        invalidate();
      }
      onEnvLoadedRef.current?.(envKey);
      return () => {
        cancelled = true;
      };
    }

    const pmremGenerator = new THREE.PMREMGenerator(gl);
    pmremGenerator.compileEquirectangularShader();

    loadEnvironment(envKey)
      .then((hdrTexture) => {
        if (cancelled) {
          hdrTexture.dispose();
          return;
        }
        hdrTexture.mapping = THREE.EquirectangularReflectionMapping;
        let nextPmrem: THREE.WebGLRenderTarget;
        try {
          nextPmrem = pmremGenerator.fromEquirectangular(hdrTexture);
        } finally {
          hdrTexture.dispose();
        }

        const existing = pmremCacheRef.current[envKey];
        if (existing) {
          existing.dispose();
        }
        pmremCacheRef.current[envKey] = nextPmrem;
        const activeKey: "morning" | "night" =
          nightBlendRef.current >= 0.25 ? "night" : "morning";
        if (activeKey === envKey || !scene.environment) {
          scene.environment = nextPmrem.texture;
        }

        invalidate();
        onEnvLoadedRef.current?.(envKey);
      })
      .catch(() => {
        // A failed conversion leaves its own buffer bound.
        gl.setRenderTarget(null);
        // Keep existing lighting functional if HDRI fails to decode in headless environments.
        if (!cancelled) onEnvFailedRef.current?.();
      })
      .finally(() => pmremGenerator.dispose());

    return () => {
      cancelled = true;
    };
  }, [gl, scene, targetBlend, invalidate, nightBlendRef]);

  // Dispose cached PMREM targets and procedural sky resources on unmount.
  useEffect(() => {
    return () => {
      scene.environment = null;
      for (const target of Object.values(pmremCacheRef.current)) {
        target?.dispose();
      }
      pmremCacheRef.current = {};
      skyGeometry.dispose();
      skyMaterial.dispose();
    };
  }, [scene, skyGeometry, skyMaterial]);

  // Trigger blend (or instant snap on reducedMotion) when target changes.
  useEffect(() => {
    if (reducedMotion) {
      nightBlendRef.current = targetBlend;
      lanternGlowRef.current = computeLanternGlow(targetBlend);
      atmosphereBlendingRef.current = false;
      skyMaterial.uniforms.uNightBlend.value = targetBlend;
      invalidate();
      return;
    }

    if (Math.abs(nightBlendRef.current - targetBlend) > BLEND_EPSILON) {
      atmosphereBlendingRef.current = true;
      invalidate();
    }
  }, [
    targetBlend,
    reducedMotion,
    skyMaterial,
    nightBlendRef,
    lanternGlowRef,
    atmosphereBlendingRef,
    invalidate,
  ]);

  const shadowZRef = useRef<number | null>(null);

  // Apply shadow budget toggles immediately (JSX prop change already queues the R3F render).
  useEffect(() => {
    const sun = sunLightRef.current;
    if (sun) {
      sun.castShadow = budget.dynamicShadows;
    }
  }, [budget.dynamicShadows]);

  useFrame((_, delta) => {
    const eyeZ =
      liveCameraZRef?.current ?? gateZRef.current + PRE_GATE_STOP_OFFSET_M;
    const sun = sunLightRef.current;
    const sunTarget = sunTargetRef.current;
    const focusZ = shadowFocusZ(eyeZ);
    if (sun && sunTarget && focusZ !== shadowZRef.current) {
      const [sunX, sunY, sunDz] = SPRING_DAYLIGHT_LIGHTING.sunPositionOffset;
      sun.position.set(sunX, sunY, focusZ + sunDz);
      sunTarget.position.set(0, 0, focusZ);
      sunTarget.updateMatrixWorld();
      sun.target = sunTarget;
      shadowZRef.current = focusZ;
      gl.shadowMap.needsUpdate = true;
    }
    const lanternZ = lanternPairZ(eyeZ);
    lanternLightLRef.current?.position.set(-3.1, 1.52, lanternZ);
    lanternLightRRef.current?.position.set(3.1, 1.52, lanternZ);

    let target: number = targetBlendRef.current;
    // In light mode when walking to Exam (Gate 7), hold morning daylight until the final approach
    // so intermediate gates read in daylight and twilight blooms smoothly as we near 試.
    if (
      !reducedMotion &&
      themeRef.current === "light" &&
      gateIndexRef.current === EXAM_GATE_INDEX &&
      cameraMovingRef?.current &&
      liveCameraZRef?.current !== null &&
      liveCameraZRef?.current !== undefined
    ) {
      const examStopZ = gateZRef.current + PRE_GATE_STOP_OFFSET_M;
      const distToExam = Math.abs(liveCameraZRef.current - examStopZ);
      if (distToExam > EXAM_APPROACH_NIGHT_DISTANCE_M) {
        target = 0;
      }
    }

    let current = nightBlendRef.current;
    const diff = target - current;

    if (Math.abs(diff) > BLEND_EPSILON) {
      if (reducedMotion) {
        current = target;
        atmosphereBlendingRef.current = false;
      } else {
        const step = Math.min(delta, MAX_DELTA_SEC) * BLEND_SPEED_PER_SEC;
        current =
          Math.abs(diff) <= step ? target : current + Math.sign(diff) * step;
        atmosphereBlendingRef.current =
          Math.abs(target - current) > BLEND_EPSILON;
      }
      nightBlendRef.current = current;
      lanternGlowRef.current = computeLanternGlow(current);
    } else if (atmosphereBlendingRef.current) {
      current = target;
      nightBlendRef.current = current;
      lanternGlowRef.current = computeLanternGlow(current);
      atmosphereBlendingRef.current = false;
    }

    skyMaterial.uniforms.uNightBlend.value = current;

    if (fogRef.current) {
      fogRef.current.color.copy(DAY_FOG_COLOR).lerp(NIGHT_FOG_COLOR, current);
      fogRef.current.density = THREE.MathUtils.lerp(
        settings.fogDensity,
        NIGHT_FOG_DENSITY,
        current,
      );
    }

    bgColorRef.current.copy(DAY_FOG_COLOR).lerp(NIGHT_FOG_COLOR, current);
    scene.environmentIntensity = THREE.MathUtils.lerp(
      settings.envIntensity,
      SPRING_DAYLIGHT_LIGHTING.environmentIntensityNight,
      current,
    );
    const desiredEnvKey: "morning" | "night" =
      current >= 0.25 ? "night" : "morning";
    const cachedEnv = pmremCacheRef.current[desiredEnvKey];
    if (cachedEnv && scene.environment !== cachedEnv.texture) {
      scene.environment = cachedEnv.texture;
    }

    if (sunLightRef.current) {
      sunLightRef.current.color
        .copy(DAY_SUN_COLOR)
        .lerp(NIGHT_MOON_COLOR, current);
      sunLightRef.current.intensity = THREE.MathUtils.lerp(
        settings.sunIntensity,
        SPRING_DAYLIGHT_LIGHTING.sunIntensityNight,
        current,
      );
    }

    if (hemiLightRef.current) {
      hemiLightRef.current.color
        .copy(DAY_HEMI_SKY)
        .lerp(NIGHT_HEMI_SKY, current);
      hemiLightRef.current.groundColor
        .copy(DAY_HEMI_GROUND)
        .lerp(NIGHT_HEMI_GROUND, current);
      hemiLightRef.current.intensity = THREE.MathUtils.lerp(
        SPRING_DAYLIGHT_LIGHTING.hemiIntensityDay,
        SPRING_DAYLIGHT_LIGHTING.hemiIntensityNight,
        current,
      );
    }

    if (rimLightRef.current) {
      rimLightRef.current.color
        .copy(DAY_SHADOW_FILL_COLOR)
        .lerp(NIGHT_MOON_COLOR, current);
      rimLightRef.current.intensity = THREE.MathUtils.lerp(
        SPRING_DAYLIGHT_LIGHTING.shadowFillIntensityDay,
        SPRING_DAYLIGHT_LIGHTING.moonRimIntensityNight,
        current,
      );
    }

    const lanternPower = lanternGlowRef.current * 9.5;
    // Keep the light count stable. Toggling visibility recompiles every
    // lit material at the first dusk transition, midway through the walk.
    if (lanternLightLRef.current) {
      lanternLightLRef.current.intensity = lanternPower;
    }
    if (lanternLightRRef.current) {
      lanternLightRRef.current.intensity = lanternPower;
    }
  });

  return (
    <group name="torii-atmosphere">
      <mesh
        name="torii-sky-dome"
        position={[0, 0, -55]}
        geometry={skyGeometry}
        material={skyMaterial}
        frustumCulled={false}
        renderOrder={-10}
      />

      <object3D ref={sunTargetRef} />

      <directionalLight
        ref={sunLightRef}
        intensity={
          targetBlend === 1
            ? SPRING_DAYLIGHT_LIGHTING.sunIntensityNight
            : SPRING_DAYLIGHT_LIGHTING.sunIntensityDay
        }
        color={
          targetBlend === 1
            ? TORII_SCENE_PALETTE.night.moonlightTint
            : TORII_SCENE_PALETTE.morning.sunTint
        }
        castShadow={budget.dynamicShadows}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-18}
        shadow-camera-right={18}
        shadow-camera-top={18}
        shadow-camera-bottom={-18}
        shadow-camera-near={1}
        shadow-camera-far={72}
        shadow-bias={-0.0004}
        shadow-normalBias={0.025}
      />

      <hemisphereLight
        ref={hemiLightRef}
        args={[
          SPRING_DAYLIGHT_LIGHTING.hemiSkyDay,
          SPRING_DAYLIGHT_LIGHTING.hemiGroundDay,
          targetBlend === 1
            ? SPRING_DAYLIGHT_LIGHTING.hemiIntensityNight
            : SPRING_DAYLIGHT_LIGHTING.hemiIntensityDay,
        ]}
      />

      <directionalLight
        ref={rimLightRef}
        position={[14, 10.5, -24]}
        intensity={
          targetBlend === 1
            ? SPRING_DAYLIGHT_LIGHTING.moonRimIntensityNight
            : SPRING_DAYLIGHT_LIGHTING.shadowFillIntensityDay
        }
        color={
          targetBlend === 1
            ? TORII_SCENE_PALETTE.night.moonlightTint
            : SPRING_DAYLIGHT_LIGHTING.shadowFillColorDay
        }
      />

      <pointLight
        ref={lanternLightLRef}
        color={TORII_SCENE_PALETTE.night.lanternAmber}
        intensity={targetBlend === 1 ? 9.5 : 0}
        distance={12}
        decay={2}
      />
      <pointLight
        ref={lanternLightRRef}
        color={TORII_SCENE_PALETTE.night.lanternAmber}
        intensity={targetBlend === 1 ? 9.5 : 0}
        distance={12}
        decay={2}
      />
    </group>
  );
}
