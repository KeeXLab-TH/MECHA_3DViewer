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

const FS_QUAD_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Pass A: Pure Cavity / Deep-Hole Ambient Occlusion computed strictly from hardware DepthTexture.
// ZERO blurring of the main image, ZERO dark outline smudge halos!
// Flat open surfaces stay 1.0 (100% crisp & bright original PBR), while blind holes, counterbores,
// slots, and internal corners receive progressive multi-scale occlusion darkening.
const AO_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDepth;
uniform vec2 uResolution;
uniform mat4 uProjInverse;
uniform float uAoStrength;

const float PI = 3.14159265359;

vec3 getViewPos(vec2 uv, float depth) {
  vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 view = uProjInverse * clip;
  return view.xyz / max(view.w, 1e-6);
}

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

void main() {
  float cDepth = texture(tDepth, vUv).r;
  if (cDepth >= 0.99999) {
    fragColor = vec4(1.0, 1.0, 1.0, 0.0);
    return;
  }

  vec2 texel = 1.0 / uResolution;
  vec3 viewPos = getViewPos(vUv, cDepth);
  float linZ = -viewPos.z;
  vec3 viewNorm = computeNormal(vUv, cDepth, viewPos, texel);
  if (dot(viewNorm, -viewPos) < 0.0) {
    viewNorm = -viewNorm;
  }

  float rFine = linZ * 0.016;
  float rWide = linZ * 0.068;

  float pxFine = clamp(uResolution.y * 0.018, 5.0, 22.0);
  float pxWide = clamp(uResolution.y * 0.052, 14.0, 62.0);

  float jitter = ign(gl_FragCoord.xy) * PI * 2.0;

  float occFine = 0.0;
  float occWide = 0.0;
  float wFine = 0.0;
  float wWide = 0.0;

  const int TAPS = 10;
  for (int i = 0; i < TAPS; i++) {
    float fi = float(i);
    float frac = (fi + 0.5) / float(TAPS);

    // Fine crevices, chamfers, small tapped holes, contact fillets
    float a1 = jitter + fi * 2.39996323;
    vec2 uv1 = clamp(vUv + vec2(cos(a1), sin(a1)) * (texel * pxFine * (0.28 + 0.72 * frac)), texel, 1.0 - texel);
    float d1 = texture(tDepth, uv1).r;
    if (d1 < 0.99999) {
      vec3 diff = getViewPos(uv1, d1) - viewPos;
      float dist = length(diff);
      if (dist > 1e-5) {
        float rc = smoothstep(0.0, 1.0, rFine / max(dist, rFine * 0.4));
        float nd = max(0.0, dot(viewNorm, diff / dist) - 0.16);
        occFine += nd * rc * (diff.z > 0.0 ? 1.0 : 0.25);
        wFine += 1.0;
      }
    }

    // Wide pockets, deep blind holes, counterbores, interior ribs
    float a2 = jitter + 0.9 + fi * 2.39996323;
    vec2 uv2 = clamp(vUv + vec2(cos(a2), sin(a2)) * (texel * pxWide * (0.3 + 0.7 * frac)), texel, 1.0 - texel);
    float d2 = texture(tDepth, uv2).r;
    if (d2 < 0.99999) {
      vec3 diff = getViewPos(uv2, d2) - viewPos;
      float dist = length(diff);
      if (dist > 1e-5) {
        float rc = smoothstep(0.0, 1.0, rWide / max(dist, rWide * 0.35));
        float nd = max(0.0, dot(viewNorm, diff / dist) - 0.14);
        float wallBoost = smoothstep(0.0, rWide * 0.32, diff.z);
        occWide += nd * rc * (0.35 + 0.9 * wallBoost);
        wWide += 1.0;
      }
    }
  }

  float fAO = wFine > 0.0 ? clamp(occFine / (wFine * 0.42), 0.0, 1.0) : 0.0;
  float wAO = wWide > 0.0 ? clamp(occWide / (wWide * 0.46), 0.0, 1.0) : 0.0;

  float combined = clamp(fAO * 0.52 + wAO * 0.64, 0.0, 1.0);
  // Keep open flat surfaces at pure 1.0; progressively darken inside holes & corners
  float ao = 1.0 - smoothstep(0.08, 0.94, combined) * (0.64 * uAoStrength);
  ao = clamp(ao, 0.26, 1.0);

  fragColor = vec4(ao, ao, ao, 1.0);
}
`;

// Pass B: Edge-preserving bilateral blur for silky-smooth, grain-free AO inside holes
const AO_BLUR_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tAo;
uniform sampler2D tDepth;
uniform vec2 uAoResolution;
uniform float uCameraNear;
uniform float uCameraFar;

float linearDepth(float depth) {
  float zn = depth * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) /
         max(uCameraFar + uCameraNear - zn * (uCameraFar - uCameraNear), 1e-6);
}

void main() {
  float cDepth = texture(tDepth, vUv).r;
  if (cDepth >= 0.99999) {
    fragColor = vec4(1.0, 1.0, 1.0, 0.0);
    return;
  }

  float zC = linearDepth(cDepth);
  float zThreshold = max(zC * 0.015, 0.05);
  vec2 texel = 1.0 / uAoResolution;

  float sum = 0.0;
  float wSum = 0.0;

  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 suv = clamp(vUv + vec2(float(x), float(y)) * texel * 1.35, texel, 1.0 - texel);
      float sd = texture(tDepth, suv).r;
      if (sd >= 0.99999) continue;
      float dz = abs(linearDepth(sd) - zC);
      float w = exp(-(dz * dz) / max(zThreshold * zThreshold, 1e-6));
      if (x == 0 && y == 0) w *= 1.5;
      sum += texture(tAo, suv).r * w;
      wSum += w;
    }
  }

  float ao = wSum > 0.0 ? sum / wSum : texture(tAo, vUv).r;
  fragColor = vec4(ao, ao, ao, 1.0);
}
`;

// Pass C: Multiply AO strictly onto solid geometry pixels on the razor-sharp MSAA framebuffer!
// Transparent background (alpha=0) and non-occluded flat surfaces are left 100% untouched.
const AO_BLEND_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tAo;
uniform sampler2D tDepth;

void main() {
  float cDepth = texture(tDepth, vUv).r;
  if (cDepth >= 0.99999) {
    discard;
  }
  float ao = texture(tAo, vUv).r;
  // Subtle cool-blue indirect tint inside deep shadows matches CAD studio look
  vec3 tint = mix(vec3(0.84, 0.89, 0.97), vec3(1.0), ao);
  vec3 mult = mix(vec3(ao), ao * tint, 0.45);
  fragColor = vec4(mult, 1.0);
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

  // Initialize Three.js scene with NATIVE HARDWARE MSAA + Depth-Only Cavity AO Multiply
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
    const pixelRatio = Math.min(window.devicePixelRatio || 1, isMobile ? 2 : 2.5);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.className = 'viewport-canvas';
    container.appendChild(renderer.domElement);

    // Subtle studio environment reflection so metallic/curved fillets and holes show clean form gradients
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.48;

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

    // Balanced studio CAD lighting: bright crisp faces + dark contrast inside blind holes
    const hemiLight = new THREE.HemisphereLight(0xf8fbff, 0x697c99, 0.56);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.38);
    keyLight.position.set(1.2, 1.9, 1.3);
    scene.add(keyLight);

    // Camera-attached soft headlight illuminates the inside walls of whatever hole you orbit toward
    const headlight = new THREE.DirectionalLight(0xf5f9ff, 0.82);
    scene.add(headlight);
    headlightRef.current = headlight;

    const fillLight = new THREE.DirectionalLight(0xa5cbff, 0.55);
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

    // Lightweight Depth-Only target + 0.75x silky-smooth AO targets (ZERO color-write loss, 100% MSAA main screen!)
    const AO_SCALE = 0.75;
    const calcSizes = (w: number, h: number, pr: number) => {
      const rw = Math.max(1, Math.floor(w * pr));
      const rh = Math.max(1, Math.floor(h * pr));
      const aw = Math.max(1, Math.floor(rw * AO_SCALE));
      const ah = Math.max(1, Math.floor(rh * AO_SCALE));
      return { rw, rh, aw, ah };
    };
    const { aw, ah } = calcSizes(width, height, pixelRatio);

    const depthTexture = new THREE.DepthTexture(aw, ah);
    depthTexture.format = THREE.DepthFormat;
    depthTexture.type = THREE.UnsignedIntType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;

    const depthTarget = new THREE.WebGLRenderTarget(aw, ah, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture,
      depthBuffer: true,
      stencilBuffer: false,
    });

    const aoRawTarget = new THREE.WebGLRenderTarget(aw, ah, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const aoBlurTarget = new THREE.WebGLRenderTarget(aw, ah, {
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const depthOnlyMaterial = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      side: THREE.DoubleSide,
    });

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const fsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const aoScene = new THREE.Scene();
    const aoMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FS_QUAD_VERT,
      fragmentShader: AO_FRAG,
      uniforms: {
        tDepth: { value: depthTexture },
        uResolution: { value: new THREE.Vector2(aw, ah) },
        uProjInverse: { value: new THREE.Matrix4() },
        uAoStrength: { value: settingsRef.current.aoStrength },
      },
      depthTest: false,
      depthWrite: false,
    });
    const aoQuad = new THREE.Mesh(quadGeo, aoMat);
    aoQuad.frustumCulled = false;
    aoScene.add(aoQuad);

    const blurScene = new THREE.Scene();
    const blurMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FS_QUAD_VERT,
      fragmentShader: AO_BLUR_FRAG,
      uniforms: {
        tAo: { value: aoRawTarget.texture },
        tDepth: { value: depthTexture },
        uAoResolution: { value: new THREE.Vector2(aw, ah) },
        uCameraNear: { value: camera.near },
        uCameraFar: { value: camera.far },
      },
      depthTest: false,
      depthWrite: false,
    });
    const blurQuad = new THREE.Mesh(quadGeo, blurMat);
    blurQuad.frustumCulled = false;
    blurScene.add(blurQuad);

    const blendScene = new THREE.Scene();
    const blendMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: FS_QUAD_VERT,
      fragmentShader: AO_BLEND_FRAG,
      uniforms: {
        tAo: { value: aoBlurTarget.texture },
        tDepth: { value: depthTexture },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.ZeroFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const blendQuad = new THREE.Mesh(quadGeo, blendMat);
    blendQuad.frustumCulled = false;
    blendScene.add(blendQuad);

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        const pr = renderer.getPixelRatio();
        const sz = calcSizes(w, h, pr);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        depthTarget.setSize(sz.aw, sz.ah);
        aoRawTarget.setSize(sz.aw, sz.ah);
        aoBlurTarget.setSize(sz.aw, sz.ah);
        aoMat.uniforms.uResolution.value.set(sz.aw, sz.ah);
        blurMat.uniforms.uAoResolution.value.set(sz.aw, sz.ah);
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

      const mesh = meshRef.current;
      const edgeLines = edgesRef.current;
      const useAO =
        Boolean(mesh) &&
        cur.enableCavityAO &&
        (cur.displayMode === 'shaded-edges' || cur.displayMode === 'shaded');

      if (!useAO) {
        renderer.autoClear = true;
        renderer.setRenderTarget(null);
        renderer.setClearColor(0x000000, 0);
        renderer.render(scene, camera);
        return;
      }

      const edgeWasVisible = edgeLines?.visible ?? false;
      const helpersWasVisible = helpersGroup.visible;

      // 1. Fast depth-only pass of solid mesh ONLY (0.75x resolution, zero color writes)
      if (edgeLines) edgeLines.visible = false;
      helpersGroup.visible = false;
      scene.overrideMaterial = depthOnlyMaterial;

      renderer.autoClear = true;
      renderer.setRenderTarget(depthTarget);
      renderer.clearDepth();
      renderer.render(scene, camera);
      scene.overrideMaterial = null;

      // 2. Compute multi-scale hole/cavity AO & depth-aware bilateral blur
      aoMat.uniforms.uProjInverse.value.copy(camera.projectionMatrixInverse);
      aoMat.uniforms.uAoStrength.value = cur.aoStrength;
      renderer.setRenderTarget(aoRawTarget);
      renderer.clearColor();
      renderer.render(aoScene, fsCamera);

      blurMat.uniforms.uCameraNear.value = camera.near;
      blurMat.uniforms.uCameraFar.value = camera.far;
      renderer.setRenderTarget(aoBlurTarget);
      renderer.clearColor();
      renderer.render(blurScene, fsCamera);

      // 3. Render main solid mesh DIRECTLY to razor-sharp native HARDWARE MSAA screen framebuffer!
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = true;
      renderer.render(scene, camera);

      // 4. Multiply clean AO shadow map ONLY over solid geometry (preserves alpha=0 studio background!)
      renderer.autoClear = false;
      renderer.render(blendScene, fsCamera);

      // 5. Render crisp 3D welded CAD feature edges & helpers directly on top with FULL native MSAA
      // (edges are NEVER darkened or smudged by AO!)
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
      depthTarget.dispose();
      aoRawTarget.dispose();
      aoBlurTarget.dispose();
      depthOnlyMaterial.dispose();
      quadGeo.dispose();
      aoMat.dispose();
      blurMat.dispose();
      blendMat.dispose();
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
      roughness: 0.42,
      envMapIntensity: 0.78,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 2,
    });

    const mesh = new THREE.Mesh(geometry, material);
    modelGroup.add(mesh);
    meshRef.current = mesh;

    // Razor-sharp welded 3D CAD feature edges (works on BOTH small parts and 2.5M+ triangle assemblies!)
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x0b1f3d,
      transparent: true,
      opacity: settings.edgeOpacity,
      depthTest: true,
      depthWrite: false,
    });
    const edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), edgesMat);
    modelGroup.add(edgeLines);
    edgesRef.current = edgeLines;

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
      edgeMat.color.setHex(0x0b1f3d);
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
