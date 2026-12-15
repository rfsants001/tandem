import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const at = (id) => document.getElementById(id);
const dialog = at('avatar-studio');
const picker = at('avatar-dialog');
const model = at('studio-character');
const clips = at('studio-clip');
const status = at('studio-status');
const playback = at('studio-play');
const save = at('studio-save');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const workflow = window.tandem.workflow;
const loader = new GLTFLoader();
const bases = [...model.options].slice(0, 4);
const selectors = ['arms', 'body', 'head', 'legs'].map((id) => at('part-' + id));
const tints = [0xffffff, 0x81ffdd, 0xffac8c, 0xc2acff, 0xff99cf, 0xffda82];
for (const select of selectors) {
  select.replaceChildren(...bases.map(({ text }, i) => new Option(text, String(i))));
}

// Four two-bit selectors, then a palette index. Zero means an untouched default character.
function code() {
  return 1 + selectors.reduce((bits, control, i) => bits | (control.selectedIndex << (2 * i)),
    at('part-tint').selectedIndex << 8);
}

function choose(value) {
  selectors.forEach((part, i) => { part.selectedIndex = ((value - 1) >> (2 * i)) & 3; });
  at('part-tint').selectedIndex = (value - 1) >> 8;
}

function dispose(gltf) {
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

class Stage {
  constructor(canvas, interactive) {
    this.canvas = canvas;
    this.interactive = interactive;
    this.assets = [];
    this.revision = 0;
    this.resize = new ResizeObserver(() => this.invalidate());
    document.addEventListener('visibilitychange', () => this.invalidate());
  }

  async open() {
    this.close();
    const token = this.revision;
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true });
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(38, 1, .01, 100);
      if (this.interactive) this.controls = new OrbitControls(this.camera, this.canvas);
      this.controls?.addEventListener('change', () => this.invalidate());
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(3, 5, 4);
      this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8292b0, 2), light);
    }
    try {
      await Promise.all(bases.map(async ({ value }, index) => {
        const bytes = await workflow.avatarModel(value);
        const gltf = await loader.parseAsync(new Uint8Array(bytes).buffer, '');
        if (this.revision !== token) { dispose(gltf); return; }
        const pieces = [];
        gltf.scene.traverse((node) => {
          if (!node.isMesh) return;
          node.visible = false;
          if (!node.isSkinnedMesh) return;
          const group = ['_Arm', '_Body', '_Head', '_Leg'].findIndex((part) => node.name.includes(part));
          if (group >= 0) pieces.push({ node, group });
        });
        if (pieces.length !== 6) { dispose(gltf); throw new Error('Modelo incompatível'); }
        this.assets[index] = { gltf, pieces, mixer: new THREE.AnimationMixer(gltf.scene) };
        this.scene.add(gltf.scene);
      }));
    } catch (error) {
      if (token !== this.revision) return false;
      this.close();
      throw error;
    }
    if (token !== this.revision) return false;
    this.active = true;
    this.resize.observe(this.canvas);
    this.previous = performance.now();
    this.reset();
    return true;
  }

  reset() {
    if (!this.camera) return;
    const center = new THREE.Vector3(0, 1.1, 0);
    this.camera.position.set(1.62, 1.62, 3.65);
    this.camera.lookAt(center);
    this.controls?.target.copy(center);
    this.controls?.update();
    this.invalidate();
  }

  dress(value) {
    this.invalidate();
    const bits = value - 1;
    this.assets.forEach(({ pieces, gltf }, index) => {
      gltf.scene.visible = false;
      for (const { node, group } of pieces) {
        node.visible = ((bits >> (group * 2)) & 3) === index;
        if (node.visible) gltf.scene.visible = true;
        node.material.color.setHex(tints[bits >> 8]);
      }
    });
  }

  play(name) {
    this.invalidate();
    for (const { mixer, gltf } of this.assets) {
      mixer.stopAllAction();
      const clip = gltf.animations.find((item) => item.name === name);
      mixer.clipAction(clip).reset().play();
      mixer.update(0);
    }
  }

  invalidate() {
    if (!this.active || this.frame != null || document.hidden) return;
    this.frame = requestAnimationFrame((time) => this.render(time));
  }

  render(now) {
    this.frame = undefined;
    if (!this.active || document.hidden) return;
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height || (!this.interactive && dialog.open)) return;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
    const delta = Math.min((now - this.previous) / 1000 || 0, .05);
    this.previous = now;
    const animate = this.interactive ? !this.paused : !reduced.matches &&
      (at('custom-choice').checked || at('custom-option').matches(':hover, :focus-within'));
    if (animate) for (const { mixer } of this.assets) mixer.update(delta);
    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
    if (animate) this.invalidate();
  }

  close() {
    this.active = false;
    this.revision++;
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.assets.forEach(({ gltf, mixer }) => {
      mixer.stopAllAction();
      this.scene.remove(gltf.scene);
      dispose(gltf);
    });
    this.assets = [];
    this.renderer?.clear();
  }
}

const studio = new Stage(at('studio-canvas'), true);
const card = new Stage(at('custom-preview'), false);
let original, loaded = false;
function refresh() {
  const custom = model.value === 'custom';
  at('studio-custom').hidden = !custom;
  at('studio-create').hidden = custom;
  if (!loaded) return;
  studio.dress(custom ? code() : 1 + model.selectedIndex * 85);
  save.disabled = !custom;
  status.textContent = clips.options.length + ' clipes originais · Arraste para girar e use a roda para aproximar.';
}

function setPaused(value) {
  studio.paused = value;
  studio.invalidate();
  playback.textContent = value ? 'Reproduzir' : 'Pausar';
}

async function openStudio(edit) {
  if (dialog.open) return;
  loaded = false;
  model.value = edit ? 'custom' : 'scout';
  dialog.showModal();
  refresh();
  setPaused(reduced.matches);
  status.textContent = 'Carregando modelos 3D…';
  clips.disabled = playback.disabled = save.disabled = model.disabled = at('studio-create').disabled = true;
  try {
    const [ready, saved] = await Promise.all([studio.open(), workflow.customOutfit()]);
    if (!ready || !dialog.open) return;
    original = saved;
    choose(saved ?? 229);
    const names = studio.assets[0].gltf.animations.map(({ name }) => name);
    clips.replaceChildren(...names.map((name) => new Option(name, name)));
    clips.value = 'Running_A';
    studio.play(clips.value);
    clips.disabled = playback.disabled = model.disabled = at('studio-create').disabled = false;
    loaded = true;
    refresh();
  } catch {
    status.textContent = 'Não foi possível abrir a prévia. Confira a instalação e o suporte a WebGL.';
  }
}

async function preview() {
  const radio = at('custom-choice');
  radio.disabled = true;
  at('custom-option').hidden = true;
  try {
    const saved = await workflow.customOutfit();
    if (!picker.open) return;
    at('edit-outfit').textContent = saved ? 'Editar meu personagem' : 'Criar personagem';
    if (!saved) {
      if (radio.checked) {
        at('avatar-form').querySelector('[value="scout"]').checked = true;
        at('avatar-mode-field').hidden = false;
      }
      return;
    }
    at('custom-option').hidden = radio.disabled = false;
    if (await card.open()) {
      card.dress(saved);
      card.play('Running_A');
    }
  } catch {
    at('avatar-status').textContent = 'A prévia do personagem personalizado está indisponível.';
  }
}

at('open-avatar-studio').addEventListener('click', () => openStudio(false));
at('edit-outfit').addEventListener('click', () => openStudio(true));
reduced.addEventListener('change', () => {
  setPaused(reduced.matches);
  card.invalidate();
});
for (const event of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
  at('custom-option').addEventListener(event, () => card.invalidate());
}
picker.addEventListener('change', () => card.invalidate());
picker.addEventListener('preview-outfit', preview);
picker.addEventListener('close', () => card.close());
at('close-avatar-studio').addEventListener('click', () => dialog.close());
at('studio-reset').addEventListener('click', () => studio.reset());
at('studio-create').addEventListener('click', () => {
  choose(original ?? (1 + model.selectedIndex * 85));
  model.value = 'custom';
  refresh();
  at('part-head').focus();
});
at('studio-shuffle').addEventListener('click', () => {
  choose(1 + Math.floor(Math.random() * 1536));
  refresh();
});
save.addEventListener('click', async () => {
  save.disabled = true;
  try {
    original = await workflow.customOutfit(code());
    if (picker.open) {
      dialog.close();
      await preview();
      at('custom-choice').checked = true;
      at('avatar-mode-field').hidden = true;
      at('custom-choice').focus();
    } else status.textContent = 'Personagem salvo neste PC. Escolha “Meu personagem” ao jogar.';
  } catch {
    status.textContent = 'Não foi possível salvar. Tente novamente.';
  } finally { save.disabled = false; }
});
at('studio-custom').addEventListener('change', refresh);
model.addEventListener('change', refresh);
clips.addEventListener('change', () => studio.play(clips.value));
playback.addEventListener('click', () => setPaused(!studio.paused));
dialog.addEventListener('close', () => {
  loaded = false;
  studio.close();
  card.invalidate();
});
