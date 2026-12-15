import { useRef, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import type { Drive } from './Scene'

/**
 * The reactor.
 *
 * Modelled on Tony Stark's palladium arc reactor from the first film: a
 * white-hot core behind a lens, a machined collar, ten copper-wound coils set
 * radially with the core's light leaking through the gaps between them, and a
 * bolted outer housing. The coil ring turns slowly inside the fixed housing.
 *
 * It is drawn as a single camera-facing plane with a polar fragment shader
 * rather than as geometry. Everything here is a function of radius and angle,
 * which is exactly what a shader is good at, and it means the eroded edge is
 * real per-pixel turbulence instead of a displaced mesh pretending to be a
 * ring — which is how the old build ended up with a lumpy sphere.
 */

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const fragment = /* glsl */ `
  uniform vec3  uColor;
  uniform vec3  uHot;
  uniform float uLevel;
  uniform float uPhase;
  uniform float uOpen;
  uniform float uZoom;
  uniform float uIntensity;
  uniform float uStyle;

  varying vec2 vUv;

  // -- value noise + fbm ----------------------------------------------------
  vec2 hash(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(dot(hash(i + vec2(0.0, 0.0)), f - vec2(0.0, 0.0)),
          dot(hash(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0)), u.x),
      mix(dot(hash(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0)),
          dot(hash(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0)), u.x),
      u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p *= 2.02;
      a *= 0.5;
    }
    return v;
  }

  // A soft complete circle at radius r0, w wide.
  float band(float r, float r0, float w) {
    // d*d rather than pow(d, 2.0): GLSL leaves pow undefined for a negative
    // base, which is every point inside the peak.
    float d = (r - r0) / w;
    return exp(-(d * d));
  }

  #define TAU 6.28318530718
  #define SEG 10.0
  #define BOLTS 10.0

  void main() {
    // The field is scaled so the housing's outer rim sits at 0.74, which is the
    // radius the framing in Core() is computed against.
    vec2 p = (vUv * 2.0 - 1.0) * uZoom;
    float r = length(p);
    float a = atan(p.y, p.x);

    // -- style ---------------------------------------------------------------
    // Weights on the terms that already exist. Every k is exactly 1.0 and the
    // body fill exactly 0.0 at uStyle 0, so 'ring' is the authored look.
    // 'sphere' fills the interior and softens the hardware; 'wire' keeps only
    // the things that are genuinely lines.
    float wSphere = clamp(1.0 - abs(uStyle - 1.0), 0.0, 1.0);
    float wWire   = clamp(1.0 - abs(uStyle - 2.0), 0.0, 1.0);

    float kOutline = mix(1.0, 0.45, wSphere) * mix(1.0, 1.20, wWire);
    float kLines   = mix(1.0, 0.35, wSphere) * mix(1.0, 2.40, wWire);
    float kMesh    = mix(1.0, 0.60, wSphere) * mix(1.0, 0.00, wWire);
    float kWash    = mix(1.0, 1.60, wSphere) * mix(1.0, 0.00, wWire);
    float kGlow    = mix(1.0, 2.00, wSphere) * mix(1.0, 0.30, wWire);

    // -- 1. the core ---------------------------------------------------------
    // A white-hot disc with a faint living shimmer, blown out by bloom.
    float shimmer = fbm(p * 9.0 + vec2(uPhase * 0.7, -uPhase * 0.5));
    float coreR   = 0.165 + uLevel * 0.012;
    // Edges in ascending order: smoothstep is undefined when they are not.
    // Wire mode is a lattice, so the filled disc goes; the hot centre stays.
    float coreDisc = (1.0 - smoothstep(coreR - 0.022, coreR, r)) * (1.0 - wWire);
    float coreHot  = exp(-pow(r / (coreR * 0.55), 2.0));
    float core = coreDisc * (0.55 + shimmer * 0.25 + uLevel * 0.5)
               + coreHot * (0.6 + uLevel * 0.6);

    // -- 2. the collar -------------------------------------------------------
    // The lens rim hugging the core and the two machined rings between it and
    // the coils.
    float lens = band(r, coreR + 0.012, 0.006) * 0.9
               + band(r, 0.235, 0.004) * 0.45
               + band(r, 0.292, 0.007) * 0.60;
    float collar = smoothstep(0.20, 0.215, r) * (1.0 - smoothstep(0.30, 0.315, r))
                 * (0.05 + uLevel * 0.06);

    // -- 3. the coils --------------------------------------------------------
    // Ten copper-wound blocks set radially round the core, with the core's
    // light leaking through the gaps between them. The coil ring turns slowly
    // against the static housing, so the spin multiplier still reads as effort.
    float sa   = a - uPhase * 0.10;
    float cell = fract(sa / TAU * SEG);
    // Arc length from the nearest gap's centre line, so the gaps stay the same
    // width all the way out instead of fanning open like pie slices.
    float arc  = (0.5 - abs(cell - 0.5)) * TAU / SEG * r;
    float gap  = 0.016;
    float inSeg = smoothstep(gap, gap + 0.005, arc);

    float rIn = 0.325, rOut = 0.575;
    float span = smoothstep(rIn - 0.004, rIn + 0.004, r)
               * (1.0 - smoothstep(rOut - 0.004, rOut + 0.004, r));
    float coil = inSeg * span;
    float t = clamp((r - rIn) / (rOut - rIn), 0.0, 1.0);

    // The windings: fine wires running inner to outer, side by side.
    float wire = pow(sin(cell * TAU * 14.0) * 0.5 + 0.5, 3.0);
    float coilBody = coil * (0.08 + 0.20 * (1.0 - t)) * (0.6 + uLevel * 0.6);
    float coilWire = coil * wire * (0.08 + 0.22 * (1.0 - t)) * (0.7 + uLevel * 0.5);
    // Each block's edges catch the light coming through the gaps.
    float segRim = span * band(arc, gap + 0.006, 0.004) * 0.65
                 + coil * band(r, rIn + 0.006, 0.005) * 0.80
                 + coil * band(r, rOut - 0.005, 0.004) * 0.40;
    float leak = span * (1.0 - inSeg) * (0.35 + 0.40 * (1.0 - t)) * (0.6 + uLevel * 0.8);

    // -- 4. the housing ------------------------------------------------------
    // A machined outer casing with a bright inner lip, two grooves and a ring
    // of bolt heads. It does not turn.
    float hIn = 0.605, hOut = 0.74;
    float housing = smoothstep(hIn, hIn + 0.006, r) * (1.0 - smoothstep(hOut - 0.006, hOut, r));
    float hBody   = housing * 0.05 * (1.0 + 0.5 * sin(a * 2.0 + 1.0));
    float grooves = band(r, 0.640, 0.0025) * 0.40 + band(r, 0.708, 0.0025) * 0.35;
    float lip     = band(r, hIn, 0.006) * (0.8 + uLevel * 0.5);
    float rim     = band(r, hOut, 0.005) * 0.75;
    float channel = band(r, 0.590, 0.012) * (0.30 + uLevel * 0.40);

    float bk = floor(a / TAU * BOLTS + 0.5);
    float ba = bk * TAU / BOLTS;
    float bd = length(p - 0.674 * vec2(cos(ba), sin(ba)));
    float bolt = band(bd, 0.013, 0.0035) * 0.8 + (1.0 - smoothstep(0.0, 0.006, bd)) * 0.3;

    // -- sweep ---------------------------------------------------------------
    // A light travelling round the hardware with a fading wake, so there is
    // always one moving thing for the eye to follow.
    float sweepA = mod(uPhase * 0.55, TAU);
    float dA = mod(a - sweepA + TAU + 3.14159, TAU) - 3.14159;
    float wake = smoothstep(-2.6, -0.15, dA) * (1.0 - smoothstep(0.0, 0.22, dA));
    float radar = wake * ((coil * 0.30 + leak * 0.50 + housing * 0.20) * (1.0 - wWire) + lip * 0.4)
                * (0.5 + uLevel * 0.5);

    // A slow pulse rippling out from the core, the reactor's heartbeat.
    float pulse = band(r, fract(uPhase * 0.08) * 0.74, 0.020) * 0.18;

    // -- glow ----------------------------------------------------------------
    float bloom = exp(-r * 4.0) * (0.25 + uLevel * 0.40);
    float halo  = band(r, 0.77, 0.035) * (0.06 + uLevel * 0.08);

    float bodyFill = wSphere * (1.0 - smoothstep(0.40, 0.76, r)) * (0.10 + uLevel * 0.10);

    float v = (lip + rim + segRim + lens) * kOutline
            + (grooves + bolt + coilWire) * kLines
            + coilBody * kMesh
            + (leak + channel + hBody + collar) * kWash
            + (core + bloom + halo) * kGlow
            + radar + pulse
            + bodyFill;

    // The core and the light leaking from it run hot; the hardware keeps its hue.
    vec3 col = mix(uColor, uHot,
      clamp(core * 0.9 + lip * 0.4 + leak * 0.3 + segRim * 0.3 + radar * 0.6, 0.0, 1.0));

    // Radial reveal on power-up: the ring assembles from the centre outward.
    v *= smoothstep(0.0, 0.35, uOpen - r * 0.45);

    // Brightness authority for the whole orb, applied last so it scales the
    // finished image rather than any one term. 1.0 is the authored look.
    v *= uIntensity;

    gl_FragColor = vec4(col * v, v);
  }
`

/** The plane's half-width in world units. */
const HALF = 2.7
/** Radius, in the shader's own field units, at which the ring is drawn. */
const RING_R = 0.74
/**
 * Ring diameter as a fraction of the SHORTER viewport dimension.
 *
 * Framing has to be driven by the viewport rather than by a constant, because
 * the plane is a fixed size in world units while the frame is not: the same
 * scale that leaves a comfortable margin on a 16:9 monitor runs the ring off
 * both edges of a portrait window.
 */
const FIT = 0.60

export function Core({ drive }: { drive: Drive }) {
  const mat = useRef<THREE.ShaderMaterial>(null)
  const mesh = useRef<THREE.Mesh>(null)
  const viewport = useThree((s) => s.viewport)

  const uniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color('#19c4c4') },
      // Not white — a tinted highlight keeps the hue readable once bloom
      // stacks on top, instead of washing the ring out to a grey band.
      uHot: { value: new THREE.Color('#c9fdff') },
      uLevel: { value: 0 },
      uPhase: { value: 0 },
      uOpen: { value: 0 },
      // Field scale, recomputed every frame from the viewport — see below.
      uZoom: { value: 1.2 },
      // Both of these are deliberately identities at their defaults: the ring
      // renders byte for byte as it did before they existed.
      uIntensity: { value: 1 },
      uStyle: { value: 0 },
    }),
    [],
  )

  useFrame((_, dt) => {
    if (!mat.current || !mesh.current) return
    const u = mat.current.uniforms
    const r = drive.reactor

    mesh.current.visible = r.visible
    // Scaling the mesh rather than the shader's field. The ring sits at a fixed
    // radius inside a fixed quad with dark margin around it, so zooming the
    // field out would push the ring past the quad's own edge and cut it off in
    // a square; moving the quad takes the margin along with it.
    mesh.current.scale.setScalar(r.scale)

    const fit = Math.min(viewport.width, viewport.height)
    u.uZoom.value = (RING_R * HALF) / (FIT * 0.5 * fit)
    u.uLevel.value += (drive.level - u.uLevel.value) * Math.min(1, dt * 8)
    // Accumulated, not derived from elapsed time scaled by level — scaling the
    // clock would rewrite all the turbulence that has already happened, and the
    // edge would boil harder the longer the tab had been open. The spin
    // multiplier rides on the same accumulator for the same reason.
    u.uPhase.value += dt * (0.5 + u.uLevel.value * 0.7) * r.spin
    u.uOpen.value += (drive.open - u.uOpen.value) * Math.min(1, dt * 1.6)
    u.uIntensity.value = r.intensity
    u.uStyle.value = r.style
    ;(u.uColor.value as THREE.Color).lerp(r.color, Math.min(1, dt * 2.5))
  })

  return (
    <mesh ref={mesh} frustumCulled={false}>
      {/* One quad. The ring lives entirely in the fragment shader, so there is
          no geometry to tessellate and nothing to displace. */}
      <planeGeometry args={[5.4, 5.4]} />
      <shaderMaterial
        ref={mat}
        uniforms={uniforms}
        vertexShader={vertex}
        fragmentShader={fragment}
        transparent
        blending={THREE.AdditiveBlending}
        depthWrite={false}
      />
    </mesh>
  )
}
