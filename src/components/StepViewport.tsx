import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { CameraPreset, ParsedStepModel, ViewerSettings } from '../types/step';
import { extractCadFeatureEdges } from '../utils/cadEdges';

interface StepViewportProps {
  model: ParsedStepModel | null;
  settings: ViewerSettings;
  cameraCommand: { preset: CameraPreset; seq: number } | null;
}

interface CameraAnimation {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startTime: number;
  durationMs: number;
}

const CAD_POST_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Single-pass linear-color + hardware-depth CAD enhancer:
// 1. Multi-scale screen-space Cavity / Deep-Hole Ambient Occlusion (highlights blind holes, counterbores, slots, corners)
// 2. Subtle screen-space depth-jump & normal-crease contour reinforcement (razor-sharp hole rims & ledges)
// 3. Preserves bit-exact hardware gl_FragDepth so 3D CAD feature edges & helpers composite cleanly with zero z-fighting
// 4. Preserves transparent alpha=0 background seamlessly over the studio CSS gradient
const CAD_POST_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uResolution;
uniform float uCameraNear;
uniform float uCameraFar;
uniform mat4 uProjInverse;
uniform float uAoStrength;
uniform float uEdgeOpacity;
uniform float uEnableAO;
uniform float uShowContours;
uniform float uExposure;

const float PI = 3.14159265359;

vec3 getViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInverse * clip;
  return view.xyz / max(view.w, 1e-6);
}

float getLinearDepth(float depth) {
  float z_n = depth * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
         max(uCameraFar + uCameraNear - z_n * (uCameraFar - uCameraNear), 1e-6);
}

// Interleaved gradient noise (smooth, non-blotchy spatial sampling pattern)
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec3 computeNormal(vec2 uv, float cDepth, vec3 cPos, vec2 texel) {
  float l1 = texture(tDepth, uv - vec2(texel.x, 0.0)).r;
  float l2 = texture(tDepth, uv - vec2(2.0 * texel.x, 0.0)).r;
  float r1 = texture(tDepth, uv + vec2(texel.x, 0.0)).r;
  float r2 = texture(tDepth, uv + vec2(2.0 * texel.x, 0.0)).r;

  float b1 = texture(tDepth, uv - vec2(0.0, texel.y)).r;
  float b2 = texture(tDepth, uv - vec2(0.0, 2.0 * texel.y)).r;
  float t1 = texture(tDepth, uv + vec2(0.0, texel.y)).r;
  float t2 = texture(tDepth, uv + vec2(0.0, 2.0 * texel.y)).r;

  float dl = abs((2.0 * l1 - l2) - cDepth);
  float dr = abs((2.0 * r1 - r2) - cDepth);
  float db = abs((2.0 * b1 - b2) - cDepth);
  float dt = abs((2.0 * t1 - t2) - cDepth);

  vec3 dpdx = (dl < dr)
    ? cPos - getViewPos(uv - vec2(texel.x, 0.0), l1)
    : getViewPos(uv + vec2(texel.x, 0.0), r1) - cPos;
  vec3 dpdy = (db < dt)
    ? cPos - getViewPos(uv - vec2(0.0, texel.y), b1)
    : getViewPos(uv + vec2(0.0, texel.y), t1) - cPos;

  vec3 n = cross(dpdx, dpdy);
  float len = length(n);
  return len > 1e-8 ? n / len : vec3(0.0, 0.0, 1.0);
}

// ACES Filmic tone mapping (matches THREE.ACESFilmicToneMapping)
vec3 acesFilm(vec3 x) {
  x *= uExposure * 0.6;
  const mat3 ACESInputMat = mat3(
    0.59719, 0.07600, 0.02840,
    0.35458, 0.90834, 0.13383,
    0.04823, 0.01566, 0.83777
  );
  const mat3 ACESOutputMat = mat3(
    1.60475, -0.10208, -0.00327,
    -0.53108, 1.10813, -0.07276,
    -0.07367, -0.00605, 1.07602
  );
  x = ACESInputMat * x;
  vec3 a = x * (x + 0.0245786) - 0.000090537;
  vec3 b = x * (0.983729 * x + 0.4329510) + 0.238081;
  return clamp(ACESOutputMat * (a / b), 0.0, 1.0);
}

vec3 linearToSRGB(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

void main() {
  float cDepth = texture(tDepth, vUv).r;
  vec4 baseSample = texture(tColor, vUv);

  // Empty background pixel -> preserve transparent radial studio gradient
  if (cDepth >= 0.99999 || baseSample.a < 0.01) {
    gl_FragDepth = 1.0;
    fragColor = vec4(0.0);
    return;
  }

  gl_FragDepth = cDepth;

  vec2 texel = 1.0 / uResolution;
  vec3 viewPos = getViewPos(vUv, cDepth);
  float linZ = -viewPos.z;
  vec3 viewNorm = computeNormal(vUv, cDepth, viewPos, texel);

  // Make normal face camera for double-sided CAD sheets
  if (dot(viewNorm, -viewPos) < 0.0) {
    viewNorm = -viewNorm;
  }

  float ao = 1.0;
  float cavityCrease = 0.0;

  if (uEnableAO > 0.5) {
    // World-space adaptive radii derived from view depth so zooming into a small M5 hole
    // OR inspecting a deep housing pocket both show crisp, realistic depth darkening!
    float rFine = linZ * 0.018;
    float rWide = linZ * 0.072;

    float pxScaleFine = clamp(uResolution.y * 0.020, 6.0, 26.0);
    float pxScaleWide = clamp(uResolution.y * 0.056, 16.0, 68.0);

    float angleJitter = ign(gl_FragCoord.xy) * PI * 2.0;

    float occFine = 0.0;
    float occWide = 0.0;
    float wSumFine = 0.0;
    float wSumWide = 0.0;

    // 10-tap fine spiral (sharp contact corners, fillets, small bolt holes, chamfers)
    const int TAPS_FINE = 10;
    for (int i = 0; i < TAPS_FINE; i++) {
      float fi = float(i);
      float frac = (fi + 0.5) / float(TAPS_FINE);
      float ang = angleJitter + fi * 2.39996323; // golden angle
      vec2 dir = vec2(cos(ang), sin(ang));
      vec2 sampleUv = clamp(vUv + dir * (texel * pxScaleFine * (0.25 + 0.75 * frac)), texel, 1.0 - texel);
      float sDepth = texture(tDepth, sampleUv).r;
      if (sDepth < 0.99999) {
        vec3 sPos = getViewPos(sampleUv, sDepth);
        vec3 diff = sPos - viewPos;
        float dist = length(diff);
        if (dist > 1e-5) {
          float rangeCheck = smoothstep(0.0, 1.0, rFine / max(dist, rFine * 0.35));
          float nDot = max(0.0, dot(viewNorm, diff / dist) - 0.12);
          // Favor nearby closer surfaces (inside holes/corners) strongly
          float closerBoost = diff.z > 0.0 ? 1.0 : 0.35;
          occFine += nDot * rangeCheck * closerBoost;
          wSumFine += 1.0;
        }
      }
    }

    // 10-tap wide spiral (deep blind holes, counterbores, slots, recessed pockets)
    const int TAPS_WIDE = 10;
    for (int i = 0; i < TAPS_WIDE; i++) {
      float fi = float(i);
      float frac = (fi + 0.5) / float(TAPS_WIDE);
      float ang = angleJitter + 0.7 + fi * 2.39996323;
      vec2 dir = vec2(cos(ang), sin(ang));
      vec2 sampleUv = clamp(vUv + dir * (texel * pxScaleWide * (0.28 + 0.72 * frac)), texel, 1.0 - texel);
      float sDepth = texture(tDepth, sampleUv).r;
      if (sDepth < 0.99999) {
        vec3 sPos = getViewPos(sampleUv, sDepth);
        vec3 diff = sPos - viewPos;
        float dist = length(diff);
        if (dist > 1e-5) {
          float rangeCheck = smoothstep(0.0, 1.0, rWide / max(dist, rWide * 0.3));
          float nDot = max(0.0, dot(viewNorm, diff / dist) - 0.10);
          // Deep cavity darkening when surrounded by walls closer to camera
          float wallBoost = smoothstep(0.0, rWide * 0.35, diff.z);
          occWide += nDot * rangeCheck * (0.45 + 0.85 * wallBoost);
          wSumWide += 1.0;
        }
      }
    }

    float fAO = wSumFine > 0.0 ? clamp(occFine / (wSumFine * 0.42), 0.0, 1.0) : 0.0;
    float wAO = wSumWide > 0.0 ? clamp(occWide / (wSumWide * 0.48), 0.0, 1.0) : 0.0;

    float combined = clamp(fAO * 0.56 + wAO * 0.62, 0.0, 1.0);
    // Slight curve boost so hole bottoms darken progressively with depth without muddying flat faces
    ao = 1.0 - smoothstep(0.04, 0.92, combined) * (0.68 * uAoStrength);
    ao = clamp(ao, 0.24, 1.0);

    // Extra subtle internal crevice shadow directly below lip/corner transitions
    cavityCrease = smoothstep(0.28, 0.88, fAO) * 0.22 * uAoStrength;
  }

  float edgeMask = 0.0;
  if (uShowContours > 0.5) {
    // 1-px neighbor depth jump & normal crease detection for crisp hole rims & steps
    vec2 stepUv = texel;
    float dL = texture(tDepth, clamp(vUv - vec2(stepUv.x, 0.0), texel, 1.0 - texel)).r;
    float dR = texture(tDepth, clamp(vUv + vec2(stepUv.x, 0.0), texel, 1.0 - texel)).r;
    float dB = texture(tDepth, clamp(vUv - vec2(0.0, stepUv.y), texel, 1.0 - texel)).r;
    float dT = texture(tDepth, clamp(vUv + vec2(0.0, stepUv.y), texel, 1.0 - texel)).r;

    float zC = getLinearDepth(cDepth);
    float zL = getLinearDepth(dL);
    float zR = getLinearDepth(dR);
    float zB = getLinearDepth(dB);
    float zT = getLinearDepth(dT);

    // Relative depth discontinuity (scale-invariant across close-up & overview zoom)
    float dzX = abs(zR - zL) / max(zC, 1e-4);
    float dzY = abs(zT - zB) / max(zC, 1e-4);
    float lapZ = max(abs(zL + zR - 2.0 * zC), abs(zB + zT - 2.0 * zC)) / max(zC, 1e-4);
    float depthJump = max(max(dzX, dzY) * 0.65, lapZ * 1.15);

    // Only highlight the foreground side of silhouettes / hole rims slightly strongly
    float dEdge = smoothstep(0.018, 0.055, depthJump);

    // Fast 0-extra-fetch normal crease detection using already-sampled neighbor depths
    vec3 pL = getViewPos(clamp(vUv - vec2(stepUv.x, 0.0), texel, 1.0 - texel), dL);
    vec3 pR = getViewPos(clamp(vUv + vec2(stepUv.x, 0.0), texel, 1.0 - texel), dR);
    vec3 pB = getViewPos(clamp(vUv - vec2(0.0, stepUv.y), texel, 1.0 - texel), dB);
    vec3 pT = getViewPos(clamp(vUv + vec2(0.0, stepUv.y), texel, 1.0 - texel), dT);

    vec3 nRT = cross(pR - viewPos, pT - viewPos);
    vec3 nLB = cross(viewPos - pL, viewPos - pB);
    float lenRT = length(nRT);
    float lenLB = length(nLB);
    float nDiff = (lenRT > 1e-8 && lenLB > 1e-8)
      ? 1.0 - abs(dot(nRT / lenRT, nLB / lenLB))
      : 0.0;
    float nEdge = smoothstep(0.14, 0.38, nDiff);

    edgeMask = clamp(max(dEdge * 0.68, nEdge * 0.52), 0.0, 1.0) * uEdgeOpacity;
  }

  // Slight cool blue-slate tint in occluded cavities mimics real indirect sky bounce in metal/CAD parts
  vec3 aoTint = mix(vec3(0.76, 0.83, 0.94), vec3(1.0), ao);
  vec3 shaded = baseSample.rgb * mix(vec3(ao), aoTint * ao, 0.42);
  shaded *= (1.0 - cavityCrease);

  vec3 displayColor = linearToSRGB(acesFilm(shaded));

  // Blend crisp dark navy CAD contour rim
  vec3 contourColor = vec3(0.055, 0.14, 0.28);
  displayColor = mix(displayColor, contourColor, edgeMask);

  fragColor = vec4(displayColor, baseSample.a);
}
`;

export const StepViewport: React.FC<StepViewportProps> = ({
  model,
  settings,
  cameraCommand,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const helpersGroupRef = useRef<THREE.Group | null>(null);
  const bboxHelperRef = useRef<THREE.Box3Helper | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const axesRef = useRef<THREE.AxesHelper | null>(null);
  const headlightRef = useRef<THREE.DirectionalLight | null>(null);

  const meshRef = useRef<THREE.Mesh | null>(null);
  const edgesRef = useRef<THREE.LineSegments | null>(null);
  const animRef = useRef<CameraAnimation | null>(null);
  const boundsRef = useRef<{ center: THREE.Vector3; radius: number; box: THREE.Box3 } | null>(null);
  const edgeTokenRef = useRef(0);
  const settingsRef = useRef<ViewerSettings>(settings);
  settingsRef.current = settings;

  const animateCameraTo = (preset: CameraPreset, instant = false) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const bounds = boundsRef.current;
    if (!camera || !controls) return;

    const center = bounds ? bounds.center.clone() : new THREE.Vector3(0, 0, 0);
    const radius = bounds ? Math.max(bounds.radius, 0.5) : 50;
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const distance = (radius / Math.sin(fovRad / 2)) * 1.15;

    let dir = new THREE.Vector3(1, 0.8, 1).normalize();
    switch (preset) {
      case 'iso':
      case 'fit':
        dir = new THREE.Vector3(1, 0.78, 1).normalize();
        break;
      case 'front':
        dir = new THREE.Vector3(0, 0, 1);
        break;
      case 'back':
        dir = new THREE.Vector3(0, 0, -1);
        break;
      case 'top':
        dir = new THREE.Vector3(0, 1, 0.001).normalize();
        break;
      case 'bottom':
        dir = new THREE.Vector3(0, -1, 0.001).normalize();
        break;
      case 'right':
        dir = new THREE.Vector3(1, 0, 0);
        break;
      case 'left':
        dir = new THREE.Vector3(-1, 0, 0);
        break;
    }

    const endPos = center.clone().addScaledVector(dir, distance);
    camera.near = Math.max(radius * 0.002, 0.05);
    camera.far = Math.max(radius * 80, 5000);
    camera.updateProjectionMatrix();
    controls.maxDistance = radius * 30;
    controls.minDistance = radius * 0.04;

    if (instant) {
      camera.position.copy(endPos);
      controls.target.copy(center);
      controls.update();
      animRef.current = null;
    } else {
      animRef.current = {
        startPos: camera.position.clone(),
        endPos,
        startTarget: controls.target.clone(),
        endTarget: center,
        startTime: performance.now(),
        durationMs: 360,
      };
    }
  };

  // Initialize Three.js scene & single-pass CAD depth/cavity post-processor once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 10000);
    camera.position.set(120, 95, 120);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    const isMobile = window.innerWidth < 768;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.className = 'viewport-canvas';
    container.appendChild(renderer.domElement);

    // Subtle studio environment reflection so metallic/curved fillets and holes show clean form gradients
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.42;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.rotateSpeed = isMobile ? 0.75 : 0.85;
    controls.zoomSpeed = 1.15;
    controls.panSpeed = 0.9;
    controls.touches = {
      ONE: THREE.TOUCH.ROTATE,
      TWO: THREE.TOUCH.DOLLY_PAN,
    };
    controlsRef.current = controls;

    const onControlStart = () => {
      animRef.current = null;
    };
    controls.addEventListener('start', onControlStart);

    // Balanced studio CAD lighting: lower ambient so cavities/holes retain real contrast
    const hemiLight = new THREE.HemisphereLight(0xf8fbff, 0x62748f, 0.52);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(1.2, 1.9, 1.3);
    scene.add(keyLight);

    // Camera-attached soft headlight illuminates the inside walls of whatever hole you orbit toward
    const headlight = new THREE.DirectionalLight(0xf4f8ff, 0.78);
    scene.add(headlight);
    headlightRef.current = headlight;

    const fillLight = new THREE.DirectionalLight(0xa5cbff, 0.52);
    fillLight.position.set(-1.6, 0.6, -1.0);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffe9c7, 0.45);
    rimLight.position.set(0.2, -1.4, -1.2);
    scene.add(rimLight);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);
    modelGroupRef.current = modelGroup;

    const helpersGroup = new THREE.Group();
    scene.add(helpersGroup);
    helpersGroupRef.current = helpersGroup;

    const defaultGrid = new THREE.GridHelper(200, 20, 0x1b8ff5, 0xc2cfe3);
    defaultGrid.visible = settingsRef.current.showGrid;
    helpersGroup.add(defaultGrid);
    gridRef.current = defaultGrid;

    const defaultAxes = new THREE.AxesHelper(40);
    defaultAxes.visible = settingsRef.current.showAxes;
    helpersGroup.add(defaultAxes);
    axesRef.current = defaultAxes;

    // Offscreen Color + Hardware Depth target for single-pass CAD Cavity/Hole AO + Contour
    const rtWidth = Math.max(1, Math.floor(width * pixelRatio));
    const rtHeight = Math.max(1, Math.floor(height * pixelRatio));
    const depthTexture = new THREE.DepthTexture(rtWidth, rtHeight);
    depthTexture.format = THREE.DepthFormat;
    depthTexture.type = THREE.UnsignedIntType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;

    const supportsHalfFloatRT =
      renderer.capabilities.isWebGL2 &&
      (renderer.extensions.has('EXT_color_buffer_float') ||
        renderer.extensions.has('EXT_color_buffer_half_float'));

    const gBuffer = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
      type: supportsHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthTexture,
      depthBuffer: true,
      stencilBuffer: false,
    });

    const postScene = new THREE.Scene();
    const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const postMaterial = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: CAD_POST_VERT,
      fragmentShader: CAD_POST_FRAG,
      uniforms: {
        tColor: { value: gBuffer.texture },
        tDepth: { value: depthTexture },
        uResolution: { value: new THREE.Vector2(rtWidth, rtHeight) },
        uCameraNear: { value: camera.near },
        uCameraFar: { value: camera.far },
        uProjInverse: { value: new THREE.Matrix4() },
        uAoStrength: { value: settingsRef.current.aoStrength },
        uEdgeOpacity: { value: settingsRef.current.edgeOpacity },
        uEnableAO: { value: settingsRef.current.enableCavityAO ? 1.0 : 0.0 },
        uShowContours: { value: settingsRef.current.displayMode === 'shaded-edges' ? 1.0 : 0.0 },
        uExposure: { value: renderer.toneMappingExposure },
      },
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth,
      transparent: false,
    });
    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const postQuad = new THREE.Mesh(quadGeo, postMaterial);
    postQuad.frustumCulled = false;
    postScene.add(postQuad);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        const pr = renderer.getPixelRatio();
        const rw = Math.max(1, Math.floor(w * pr));
        const rh = Math.max(1, Math.floor(h * pr));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        gBuffer.setSize(rw, rh);
        postMaterial.uniforms.uResolution.value.set(rw, rh);
      }
    });
    resizeObserver.observe(container);

    const tempDir = new THREE.Vector3();
    const tempUp = new THREE.Vector3();
    const tempRight = new THREE.Vector3();

    let rafId = 0;
    const renderLoop = (now: number) => {
      rafId = requestAnimationFrame(renderLoop);

      const anim = animRef.current;
      if (anim) {
        const t = Math.min(1, (now - anim.startTime) / anim.durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        camera.position.lerpVectors(anim.startPos, anim.endPos, eased);
        controls.target.lerpVectors(anim.startTarget, anim.endTarget, eased);
        if (t >= 1) animRef.current = null;
      }

      const cur = settingsRef.current;
      controls.autoRotate = cur.autoRotate;
      controls.autoRotateSpeed = 1.8;
      controls.update();

      // Update camera-following soft headlight (slightly up-left of camera view)
      tempDir.subVectors(camera.position, controls.target).normalize();
      tempUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
      tempRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      headlight.position
        .copy(tempDir)
        .addScaledVector(tempUp, 0.38)
        .addScaledVector(tempRight, -0.32)
        .normalize();

      const usePost =
        Boolean(meshRef.current) &&
        (cur.displayMode === 'shaded-edges' || cur.displayMode === 'shaded') &&
        (cur.enableCavityAO || cur.displayMode === 'shaded-edges');

      if (!usePost) {
        renderer.autoClear = true;
        renderer.setRenderTarget(null);
        renderer.setClearColor(0x000000, 0);
        renderer.render(scene, camera);
        return;
      }

      // Pass 1: Render solid mesh ONLY into gBuffer (linear HDR color + exact hardware depth)
      const edgeLines = edgesRef.current;
      const edgeWasVisible = edgeLines?.visible ?? false;
      const helpersWasVisible = helpersGroup.visible;

      if (edgeLines) edgeLines.visible = false;
      helpersGroup.visible = false;

      renderer.autoClear = true;
      renderer.setRenderTarget(gBuffer);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);

      // Pass 2: Full-screen Cavity/Hole AO + Contour + Tone Mapping + bit-exact gl_FragDepth copy
      postMaterial.uniforms.uCameraNear.value = camera.near;
      postMaterial.uniforms.uCameraFar.value = camera.far;
      postMaterial.uniforms.uProjInverse.value.copy(camera.projectionMatrixInverse);
      postMaterial.uniforms.uAoStrength.value = cur.aoStrength;
      postMaterial.uniforms.uEdgeOpacity.value = cur.edgeOpacity;
      postMaterial.uniforms.uEnableAO.value = cur.enableCavityAO ? 1.0 : 0.0;
      postMaterial.uniforms.uShowContours.value = cur.displayMode === 'shaded-edges' ? 1.0 : 0.0;

      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(postScene, postCamera);

      // Pass 3: Render crisp 3D CAD feature edges & helpers directly on top with exact hardware depth testing
      renderer.autoClear = false;
      const mesh = meshRef.current;
      if (mesh) mesh.visible = false;
      if (edgeLines) edgeLines.visible = edgeWasVisible;
      helpersGroup.visible = helpersWasVisible;

      renderer.render(scene, camera);

      if (mesh) mesh.visible = true;
      renderer.autoClear = true;
    };
    rafId = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      envTarget.dispose();
      pmrem.dispose();
      depthTexture.dispose();
      gBuffer.dispose();
      quadGeo.dispose();
      postMaterial.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Helper to compute welded CAD feature edges without blocking initial frame paint
  const rebuildEdgesAsync = (targetModel: ParsedStepModel, creaseAngle: number) => {
    const token = ++edgeTokenRef.current;
    const edgeLines = edgesRef.current;
    if (!edgeLines) return;

    window.setTimeout(() => {
      if (token !== edgeTokenRef.current) return;
      const currentLines = edgesRef.current;
      if (!currentLines) return;

      const segments = extractCadFeatureEdges(
        targetModel.positions,
        targetModel.indices,
        targetModel.metadata.bboxMin,
        targetModel.metadata.bboxMax,
        creaseAngle
      );
      if (token !== edgeTokenRef.current) return;

      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute('position', new THREE.BufferAttribute(segments, 3));
      currentLines.geometry.dispose();
      currentLines.geometry = edgeGeo;
    }, 16);
  };

  // Build / update 3D mesh when model changes
  useEffect(() => {
    const modelGroup = modelGroupRef.current;
    const helpersGroup = helpersGroupRef.current;
    if (!modelGroup || !helpersGroup) return;

    edgeTokenRef.current++;

    // Dispose old model geometries & materials
    while (modelGroup.children.length > 0) {
      const child = modelGroup.children[0];
      modelGroup.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    }
    meshRef.current = null;
    edgesRef.current = null;

    if (bboxHelperRef.current) {
      helpersGroup.remove(bboxHelperRef.current);
      bboxHelperRef.current.dispose();
      bboxHelperRef.current = null;
    }

    if (!model || model.positions.length === 0) {
      boundsRef.current = null;
      return;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
    if (model.normals.length === model.positions.length) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(model.normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    const hasVertexColors =
      model.metadata.hasColors && model.colors.length === model.positions.length;
    if (hasVertexColors) {
      geometry.setAttribute('color', new THREE.BufferAttribute(model.colors, 3));
    }
    geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const useVertexColors = hasVertexColors && settings.useStepColors;
    const material = new THREE.MeshStandardMaterial({
      color: useVertexColors ? new THREE.Color('#ffffff') : new THREE.Color(settings.modelColor),
      vertexColors: useVertexColors,
      metalness: 0.16,
      roughness: 0.44,
      envMapIntensity: 0.72,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 2,
    });

    const mesh = new THREE.Mesh(geometry, material);
    modelGroup.add(mesh);
    meshRef.current = mesh;

    // Placeholder line segments; populated immediately using welded CAD feature edge extractor
    // (works cleanly on BOTH small parts and 2.5M+ triangle assemblies with ZERO facet clutter!)
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x0c2142,
      transparent: true,
      opacity: settings.edgeOpacity,
      depthTest: true,
      depthWrite: false,
    });
    const edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), edgesMat);
    modelGroup.add(edgeLines);
    edgesRef.current = edgeLines;

    // Compute bounds and scale helpers cleanly to match model units (mm / m / in)
    const box = geometry.boundingBox ? geometry.boundingBox.clone() : new THREE.Box3();
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const radius = geometry.boundingSphere ? geometry.boundingSphere.radius : maxDim * 0.7;
    boundsRef.current = { center, radius, box };

    if (gridRef.current) {
      helpersGroup.remove(gridRef.current);
      gridRef.current.geometry.dispose();
      gridRef.current = null;
    }
    if (axesRef.current) {
      helpersGroup.remove(axesRef.current);
      axesRef.current.geometry.dispose();
      axesRef.current = null;
    }

    const gridSize = Math.pow(10, Math.ceil(Math.log10(maxDim * 2.2)));
    const grid = new THREE.GridHelper(gridSize, 20, 0x1b8ff5, 0xc2cfe3);
    grid.position.set(center.x, box.min.y - maxDim * 0.002, center.z);
    grid.visible = settings.showGrid;
    helpersGroup.add(grid);
    gridRef.current = grid;

    const axes = new THREE.AxesHelper(maxDim * 0.65);
    axes.visible = settings.showAxes;
    helpersGroup.add(axes);
    axesRef.current = axes;

    const bboxHelper = new THREE.Box3Helper(box, new THREE.Color(0x38bdf8));
    bboxHelper.visible = settings.showBoundingBox;
    helpersGroup.add(bboxHelper);
    bboxHelperRef.current = bboxHelper;

    applyVisualSettings(mesh, edgeLines, settings);
    animateCameraTo('iso', true);

    // Extract welded CAD feature edges (hole rims, chamfers, pockets, silhouettes)
    rebuildEdgesAsync(model, settings.edgeCreaseAngle);
  }, [model]);

  // Apply display mode / color / edge / helper updates without rebuilding mesh
  useEffect(() => {
    if (meshRef.current && edgesRef.current) {
      applyVisualSettings(meshRef.current, edgesRef.current, settings);
    }
    if (gridRef.current) {
      gridRef.current.visible = settings.showGrid;
    }
    if (axesRef.current) {
      axesRef.current.visible = settings.showAxes;
    }
    if (bboxHelperRef.current) {
      bboxHelperRef.current.visible = settings.showBoundingBox;
    }
  }, [
    settings.displayMode,
    settings.modelColor,
    settings.useStepColors,
    settings.edgeOpacity,
    settings.showGrid,
    settings.showAxes,
    settings.showBoundingBox,
  ]);

  // Rebuild feature edges if crease angle changes
  useEffect(() => {
    if (!model) return;
    rebuildEdgesAsync(model, settings.edgeCreaseAngle);
  }, [model, settings.edgeCreaseAngle]);

  // Handle camera preset button clicks
  useEffect(() => {
    if (!cameraCommand) return;
    animateCameraTo(cameraCommand.preset, false);
  }, [cameraCommand]);

  return <div ref={containerRef} className="viewport-canvas" />;
};

function applyVisualSettings(
  mesh: THREE.Mesh,
  edgeLines: THREE.LineSegments,
  settings: ViewerSettings
) {
  const mat = mesh.material as THREE.MeshStandardMaterial;
  const edgeMat = edgeLines.material as THREE.LineBasicMaterial;

  const hasColorAttr = Boolean(mesh.geometry.getAttribute('color'));
  const useVertexColors = hasColorAttr && settings.useStepColors;
  mat.vertexColors = useVertexColors;
  mat.color.set(useVertexColors ? '#ffffff' : settings.modelColor);

  switch (settings.displayMode) {
    case 'shaded-edges':
      mat.wireframe = false;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      edgeLines.visible = true;
      edgeMat.color.setHex(0x0c2142);
      edgeMat.opacity = settings.edgeOpacity;
      break;
    case 'shaded':
      mat.wireframe = false;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      edgeLines.visible = false;
      break;
    case 'wireframe':
      mat.wireframe = true;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      edgeLines.visible = false;
      break;
    case 'xray':
      mat.wireframe = false;
      mat.transparent = true;
      mat.opacity = 0.28;
      mat.depthWrite = false;
      edgeLines.visible = true;
      edgeMat.color.setHex(0x0b6fd0);
      edgeMat.opacity = Math.max(settings.edgeOpacity, 0.72);
      break;
  }

  mat.needsUpdate = true;
  edgeMat.needsUpdate = true;
}
