import { useFrame, useThree } from "@react-three/fiber";
import { EffectComposer, ToneMapping } from "@react-three/postprocessing";
import {
  BlendFunction,
  type EffectComposer as Composer,
  Effect,
  ToneMappingMode,
} from "postprocessing";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { ToriiTelemetryRecorder } from "./toriiTelemetry";

// Four bilinear taps on the original HDR buffer. Merge the small highlight
// halo and ACES into one EffectPass instead of rendering a mip pyramid.
function highlightBloom() {
  return new Effect(
    "SpringBloom",
    /* glsl */ `
    vec3 highlight(vec2 uv) {
      vec3 light = texture2D(inputBuffer,uv).rgb;
      return light * smoothstep(1.24,1.68,dot(light,vec3(.2126,.7152,.0722)));
    }
    void mainImage(const in vec4 color, const in vec2 uv, out vec4 result) {
      vec2 d = 1.5*texelSize;
      vec3 halo = highlight(uv+d) + highlight(uv-d) +
        highlight(uv+vec2(-d.x,d.y)) + highlight(uv+vec2(d.x,-d.y));
      result = vec4(color.rgb+.019*halo,color.a);
    }
  `,
    { blendFunction: BlendFunction.NORMAL },
  );
}

// Only mounted on high desktop. EffectComposer 3.0.4 saves the renderer's
// toneMapping, switches it to NoToneMapping, then restores it on unmount.
export default function SpringPostProcessing({
  telemetry,
}: { telemetry?: ToriiTelemetryRecorder | null }) {
  const bloom = useMemo(highlightBloom, []);
  const composer = useRef<Composer>(null);
  const invalidate = useThree((state) => state.invalidate);
  useLayoutEffect(() => {
    const current = composer.current;
    invalidate();
    return () => {
      current?.dispose();
      bloom.dispose();
    };
  }, [invalidate, bloom]);

  // The main pass renders offscreen. Count every pass, including the final
  // full-screen triangle, after EffectComposer's priority-1 render.
  useFrame(({ gl }) => {
    if (telemetry) gl.info.reset();
  });
  useFrame(({ gl }) => {
    telemetry?.updateRenderStats(
      gl.info.render.calls,
      gl.info.render.triangles,
    );
  }, 2);

  return (
    <EffectComposer ref={composer} multisampling={2}>
      <primitive object={bloom} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
    </EffectComposer>
  );
}
