import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraPreset, ParsedStepModel, ViewerSettings } from '../types/step';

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

  const meshRef = useRef<THREE.Mesh | null>(null);
  const edgesRef = useRef<THREE.LineSegments | null>(null);
  const animRef = useRef<CameraAnimation | null>(null);
  const boundsRef = useRef<{ center: THREE.Vector3; radius: number; box: THREE.Box3 } | null>(null);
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
    camera.near = Math.max(radius * 0.001, 0.01);
    camera.far = Math.max(radius * 200, 10000);
    camera.updateProjectionMatrix();
    controls.maxDistance = radius * 30;
    controls.minDistance = radius * 0.05;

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

  // Initialize Three.js scene once
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 600;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100000);
    camera.position.set(120, 95, 120);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    const isMobile = window.innerWidth < 768;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.75 : 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.domElement.className = 'viewport-canvas';
    container.appendChild(renderer.domElement);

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

    // Cancel smooth camera transition if user manually grabs the view
    const onControlStart = () => {
      animRef.current = null;
    };
    controls.addEventListener('start', onControlStart);

    // Studio CAD 3-point lighting
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
    keyLight.position.set(1.2, 1.8, 1.4);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.6);
    fillLight.position.set(-1.5, 0.7, -1.0);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xfef3c7, 0.4);
    rimLight.position.set(0.3, -1.4, -1.2);
    scene.add(rimLight);

    const modelGroup = new THREE.Group();
    scene.add(modelGroup);
    modelGroupRef.current = modelGroup;

    const helpersGroup = new THREE.Group();
    scene.add(helpersGroup);
    helpersGroupRef.current = helpersGroup;

    const defaultGrid = new THREE.GridHelper(200, 20, 0x3b82f6, 0x263244);
    defaultGrid.visible = settingsRef.current.showGrid;
    helpersGroup.add(defaultGrid);
    gridRef.current = defaultGrid;

    const defaultAxes = new THREE.AxesHelper(40);
    defaultAxes.visible = settingsRef.current.showAxes;
    helpersGroup.add(defaultAxes);
    axesRef.current = defaultAxes;

    // ResizeObserver for crisp layout transitions
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(1, Math.floor(entry.contentRect.width));
        const h = Math.max(1, Math.floor(entry.contentRect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    let rafId = 0;
    const renderLoop = (now: number) => {
      rafId = requestAnimationFrame(renderLoop);

      const anim = animRef.current;
      if (anim) {
        const t = Math.min(1, (now - anim.startTime) / anim.durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        camera.position.lerpVectors(anim.startPos, anim.endPos, eased);
        controls.target.lerpVectors(anim.startTarget, anim.endTarget, eased);
        if (t >= 1) {
          animRef.current = null;
        }
      }

      controls.autoRotate = settingsRef.current.autoRotate;
      controls.autoRotateSpeed = 1.8;
      controls.update();
      renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Build / update 3D mesh when model changes
  useEffect(() => {
    const modelGroup = modelGroupRef.current;
    const helpersGroup = helpersGroupRef.current;
    if (!modelGroup || !helpersGroup) return;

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
      metalness: 0.25,
      roughness: 0.42,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    modelGroup.add(mesh);
    meshRef.current = mesh;

    // Sharp feature edge lines for CAD clarity (skip expensive EdgesGeometry on large >300k tri assemblies so viewport renders instantly)
    const edgesGeo =
      model.metadata.triangleCount <= 300_000
        ? new THREE.EdgesGeometry(geometry, settings.edgeCreaseAngle)
        : new THREE.BufferGeometry();
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.72,
    });
    const edgeLines = new THREE.LineSegments(edgesGeo, edgesMat);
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

    // Replace grid & axes sized proportionally to model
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
    const grid = new THREE.GridHelper(gridSize, 20, 0x3b82f6, 0x263244);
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
  }, [model]);

  // Apply display mode / color / helper visibility updates without rebuilding mesh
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
    settings.showGrid,
    settings.showAxes,
    settings.showBoundingBox,
  ]);

  // Rebuild feature edges if crease angle changes
  useEffect(() => {
    const mesh = meshRef.current;
    const edgeLines = edgesRef.current;
    if (!mesh || !edgeLines) return;
    edgeLines.geometry.dispose();
    edgeLines.geometry = new THREE.EdgesGeometry(mesh.geometry, settings.edgeCreaseAngle);
  }, [settings.edgeCreaseAngle]);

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
      edgeMat.color.setHex(0x0f172a);
      edgeMat.opacity = 0.78;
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
      mat.opacity = 0.32;
      mat.depthWrite = false;
      edgeLines.visible = true;
      edgeMat.color.setHex(0x7dd3fc);
      edgeMat.opacity = 0.75;
      break;
  }

  mat.needsUpdate = true;
  edgeMat.needsUpdate = true;
}
