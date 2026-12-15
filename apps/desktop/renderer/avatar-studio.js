import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const dialog = document.getElementById('avatar-studio');
const canvas = document.getElementById('studio-canvas');
const model = document.getElementById('studio-character');
const clips = document.getElementById('studio-clip');
const status = document.getElementById('studio-status');
const playback = document.getElementById('studio-play');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const loader = new GLTFLoader();
let renderer, scene, camera, controls, asset, mixer, animation, bounds;
let revision = 0, frame = 0, previous = 0, paused, viewportWidth, viewportHeight;

function dispose(gltf) {
  if (!gltf) return;
  const textures = new Set();
  gltf.scene.traverse((part) => {
    part.skeleton?.dispose();
    part.geometry?.dispose();
    for (const material of [part.material].flat().filter(Boolean)) {
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      material.dispose();
    }
  });
  for (const texture of textures) {
    texture.source.data?.close?.();
    texture.dispose();
  }
}

function render(now) {
  if (!dialog.open) return;
  frame = requestAnimationFrame(render);
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  if (width !== viewportWidth || height !== viewportHeight) {
    viewportWidth = width;
    viewportHeight = height;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  mixer?.update(paused ? 0 : Math.min((now - previous) / 1000 || 0, .05));
  previous = now;
  controls.update();
  renderer.render(scene, camera);
}

function resetView() {
  if (!bounds) return;
  const center = bounds.getCenter(new THREE.Vector3());
  const span = bounds.getSize(new THREE.Vector3()).length();
  camera.position.copy(center).add(new THREE.Vector3(.6, .18, 1.16).multiplyScalar(span));
  controls.target.copy(center);
  controls.update();
}

function playClip() {
  if (!asset) return;
  animation?.stop();
  animation = mixer.clipAction(asset.animations[Number(clips.value)]).reset().play();
  mixer.update(0);
}

async function load() {
  const current = ++revision;
  status.textContent = 'Carregando modelo 3D…';
  clips.disabled = playback.disabled = true;
  try {
    const bytes = await window.tandem.workflow.avatarModel(model.value);
    const gltf = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
    if (current !== revision || !dialog.open) { dispose(gltf); return; }
    if (asset) {
      mixer.stopAllAction();
      scene.remove(asset.scene);
      dispose(asset);
    }
    asset = gltf;
    scene.add(asset.scene);
    asset.scene.updateMatrixWorld(true);
    bounds = new THREE.Box3();
    asset.scene.traverse((part) => {
      if (part.isSkinnedMesh) bounds.expandByObject(part);
      else if (part.isMesh) part.visible = false;
    });
    resetView();
    mixer = new THREE.AnimationMixer(asset.scene);
    clips.replaceChildren(...asset.animations.map(({ name }, index) => new Option(name, String(index))));
    clips.value = String(Math.max(0, asset.animations.findIndex(({ name }) => name === 'Running_A')));
    clips.disabled = playback.disabled = false;
    status.textContent = asset.animations.length + ' clipes originais · Arraste para girar e use a roda para aproximar.';
    playClip();
  } catch {
    if (current === revision) status.textContent = 'Não foi possível carregar o modelo 3D.';
  }
}

function setPaused(value) {
  paused = value;
  playback.textContent = value ? 'Reproduzir' : 'Pausar';
}

function openStudio() {
  if (dialog.open) return;
  dialog.showModal();
  try {
    if (!renderer) {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(38, 1, .01, 100);
      controls = new OrbitControls(camera, canvas);
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(3, 5, 4);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8292b0, 2), light);
    }
    setPaused(reduced.matches);
    previous = performance.now();
    requestAnimationFrame(render);
    void load();
  } catch {
    status.textContent = 'O provador 3D precisa de WebGL disponível neste PC.';
  }
}

document.getElementById('open-avatar-studio').addEventListener('click', openStudio);
document.getElementById('close-avatar-studio').addEventListener('click', () => dialog.close());
document.getElementById('studio-reset').addEventListener('click', resetView);
model.addEventListener('change', load);
clips.addEventListener('change', playClip);
playback.addEventListener('click', () => setPaused(!paused));
dialog.addEventListener('close', () => {
  ++revision;
  cancelAnimationFrame(frame);
  if (asset) {
    mixer.stopAllAction();
    scene.remove(asset.scene);
    dispose(asset);
    asset = mixer = animation = bounds = undefined;
  }
});
