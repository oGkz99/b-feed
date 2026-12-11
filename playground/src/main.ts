import * as THREE from 'three';
import { Pane } from 'tweakpane';
import { addFeed, api, getRandom, jsonPost, listEntries, listFeeds, refreshFeed, refreshFeeds, setFeedCategory, setFeedDisabled, updateEntry, type Channel, type EntryPage, type EntryStatus, type FeedItem, type FeedSubscription, type MediaKind } from './api';
import './style.css';
import { GalaxyView, type GalaxyLayout, type GalaxyPosition, type PlanetarySystem } from './galaxy';
import { setupGalaxyEditor } from './galaxy-editor';

type Settings = {
  count: number; orbitCount: number; radius: number; spread: number; speed: number;
  float: number; tilt: number; cardSize: number; seed: number; orbitColor: string;
  mouseTilt: number; shaderStrength: number; cameraDistance: number; background: string;
  fpsCap: 10 | 15 | 30 | 60; renderScale: number;
};
type Orbiter = FeedItem & { color: string; phase: number; orbit: number; height: number; drift: number; spin: number };
export type Harness = { settings: Settings; getItems: () => Orbiter[]; setCount: (count: number) => Promise<void>; openMedia: (index: number) => void; closeMedia: (id: string) => void; getWindowIds: () => string[]; getSelectedIds: () => string[]; getSelectionFlag: (index: number) => number; getViewMode: () => 'orbit' | 'list'; getCardWorldQuaternion: (index: number) => number[] | null; getItemBounds: (index: number) => { left: number; right: number; top: number; bottom: number } | null; getDrawCalls: () => number; getFrameCount: () => number; getFrameStats: () => { samples: number; medianMs: number; p95Ms: number }; getRendererMemory: () => { geometries: number; textures: number }; getOrbitState: () => { x: number; y: number; cameraX: number; cameraY: number; cameraZ: number }; getGalaxyStats: () => ReturnType<GalaxyView['getRenderStats']>; getItemScreenPoint: (index: number) => { x: number; y: number } | null };

declare global { interface Window { __BFEED__?: Harness } }

const defaults: Settings = { count: 100, orbitCount: 5, radius: 5.4, spread: 1.9, speed: .22, float: .36, tilt: .22, cardSize: .78, seed: 7319, orbitColor: '#a0b4ff', mouseTilt: .18, shaderStrength: .45, cameraDistance: 24.2, background: '#080d20', fpsCap: 30, renderScale: .75 };
const demoMode = import.meta.env.MODE === 'demo';
const perfMode = import.meta.env.MODE === 'perf';
const settings = { ...defaults };
const colors = ['#f7a75b', '#a5d6cb', '#db89ae', '#8aa6ff', '#dfd170', '#c2a5ec', '#ef785f', '#75b9e1', '#c8d277', '#edc9a8'];
const atlasGrid = 24;
const atlasCell = 32;
const atlasLimit = atlasGrid * atlasGrid;
const host = document.querySelector<HTMLDivElement>('#scene')!;
const focusCard = document.querySelector<HTMLButtonElement>('#focus-card')!;
const scene = new THREE.Scene();
const galaxy = new GalaxyView(document.querySelector<HTMLDivElement>('#galaxy-labels')!);
const galaxyToggle = document.querySelector<HTMLButtonElement>('#galaxy-toggle')!;
const galaxyDestination = document.querySelector<HTMLSelectElement>('#galaxy-destination')!;
const galaxyManage = document.querySelector<HTMLButtonElement>('#manage-galaxy')!;
const galaxyLocation = document.querySelector<HTMLElement>('#galaxy-location')!;
let galaxyMap = false;
let approaching: PlanetarySystem | undefined;
const classicSystem: PlanetarySystem = { id: 'classic', name: '従来の惑星系', x: 0, y: 0, color: '#edff72', feedIds: [], orbitCount: 5 };
const unclassifiedSystem: PlanetarySystem = { id: 'unclassified', name: '未分類', x: -12, y: -10, color: '#8f9eca', feedIds: [], orbitCount: 4 };
let galaxyLayout: GalaxyLayout = { revision: 0, systems: [classicSystem, unclassifiedSystem] };
let activeSystemId: string | undefined;
const timeFilter = document.querySelector<HTMLSelectElement>('#explore-time')!;
const yearFilter = document.querySelector<HTMLInputElement>('#explore-year')!;
function getPeriod() {
  const now = Math.floor(Date.now() / 1000);
  if (timeFilter.value === 'recent') return { after: now - 7 * 86400 };
  if (timeFilter.value === 'older') return { before: now - 365 * 86400 };
  if (timeFilter.value === 'year' && yearFilter.value && yearFilter.validity.valid) {
    const year = yearFilter.valueAsNumber;
    return { after: Date.UTC(year, 0, 1) / 1000, before: Date.UTC(year + 1, 0, 1) / 1000 };
  }
}
timeFilter.addEventListener('change', () => {
  yearFilter.hidden = timeFilter.value !== 'year';
  if (!yearFilter.hidden && !yearFilter.value) yearFilter.value = String(new Date().getFullYear());
  void loadEntries(true);
});
yearFilter.addEventListener('change', () => { if (yearFilter.validity.valid) void loadEntries(true); });
let currentSystem = classicSystem;
type Observation = { systemId: string | null; map: GalaxyPosition; zoom: number; angle: number; pan?: [number, number, number]; search: string; status: EntryStatus; period?: string; year?: string; media?: typeof activeMediaKind; feedId?: number | null; category?: number | null };
const history: Observation[] = [];
let historyIndex = -1;
let showMinimap = localStorage.getItem('bfeed-galaxy-minimap') !== 'off';
let showRoutes = localStorage.getItem('bfeed-galaxy-routes') !== 'off';
const metrics = new Map<string, { total: number; unread: number; fresh: number }>();
let galaxyCounters: { reads: Record<string, number>; unreads: Record<string, number> } = { reads: {}, unreads: {} };
const minimap = document.querySelector<HTMLElement>('#galaxy-minimap')!;
const back = document.querySelector<HTMLButtonElement>('#galaxy-back')!;
const forward = document.querySelector<HTMLButtonElement>('#galaxy-forward')!;
const pointList = document.querySelector<HTMLSelectElement>('#galaxy-points')!;
const camera = new THREE.PerspectiveCamera(42, 1, .1, 320);
camera.position.set(0, 10, 22); camera.lookAt(0, 0, 0);
const orbitPan = new THREE.Vector3();
const orbitPanTarget = new THREE.Vector3();
const orbitCameraDirection = new THREE.Vector3(0, .41, .91);
const wheelBasis = new THREE.Vector3();
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' });
renderer.setPixelRatio(Math.min(devicePixelRatio, .85)); renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.domElement.setAttribute('aria-label', 'Animated orbital thumbnails');
host.append(renderer.domElement);

const orbitGroup = new THREE.Group(); scene.add(orbitGroup);
const clock = new THREE.Clock(); const object = new THREE.Object3D();
const atlasCanvas = document.createElement('canvas'); atlasCanvas.width = atlasGrid * atlasCell; atlasCanvas.height = atlasGrid * atlasCell;
const atlasContext = atlasCanvas.getContext('2d')!;
const atlas = new THREE.CanvasTexture(atlasCanvas); atlas.colorSpace = THREE.SRGBColorSpace; atlas.generateMipmaps = false; atlas.minFilter = THREE.LinearFilter;
let mesh!: THREE.InstancedMesh; let items: Orbiter[] = []; let rings: THREE.LineLoop[] = []; let channels: Channel[] = [];
type Thumbnail = CanvasImageSource & { width: number; height: number; close?: () => void };
type ThumbnailCacheEntry = { promise: Promise<Thumbnail | null>; image: Thumbnail | null; users: number; evicted: boolean; disposed: boolean };
const thumbnailImages = new Map<string, ThumbnailCacheEntry>();
const thumbnailControllers = new Set<AbortController>();
const abortedThumbnailUrls = new Set<string>();
const visibilityWaiters: (() => void)[] = [];
const selectedIds = new Set<string>();
const itemIndices = new Map<string, number>();
const detailWindows = new Map<string, HTMLElement>();
const closeTimers = new Map<string, number>();
let nextWindowZ = 30;
let hovered = -1; let focusIndex = -1; let mouseX = 0; let targetX = 0; let fpsCount = 0; let fpsTime = performance.now();
let thumbnailLoadJobs = 0;
let offset = 0; let hasMore = false; let totalItems = 0; let loading = false; let dragAngle = 0; let dragVelocity = 0; let pointerX = 0; let pointerTime = 0; let dragMoved = false; let dragging = false;
let pendingEntryReset = false;
let rafId = 0; let pendingHover = false; let pointerOverScene = false; let hoverX = 0; let hoverY = 0; let lastHoverTime = 0; let lastRenderTime = 0; let framesRendered = 0;
let cameraDistance = settings.cameraDistance; let zoomSaveTimer = 0;
let orbitScale = 1;
let cameraFit = 1;
const frameIntervalSamples = new Float32Array(120); let frameIntervalCount = 0; let frameIntervalCursor = 0;
let activeCategory: number | null = null; let currentSearch = ''; let tileRequestId = 0; let lastLoadMore = -Infinity;
const storedFeedId = Number(localStorage.getItem('bfeed-feed-id'));
let activeFeedId: number | null = Number.isInteger(storedFeedId) && storedFeedId > 0 ? storedFeedId : null;
const storedEntryStatus = localStorage.getItem('bfeed-entry-status');
let activeEntryStatus: EntryStatus = storedEntryStatus && ['all', 'unread', 'read', 'starred'].includes(storedEntryStatus) ? storedEntryStatus as EntryStatus : 'unread';
const storedMediaKind = localStorage.getItem('bfeed-media-kind');
let activeMediaKind: 'ALL' | MediaKind = storedMediaKind && ['ALL', 'VIDEO', 'AUDIO', 'IMAGE', 'ARTICLE'].includes(storedMediaKind) ? storedMediaKind as 'ALL' | MediaKind : 'ALL';
let viewMode: 'orbit' | 'list' = localStorage.getItem('bfeed-view-mode') === 'list' ? 'list' : 'orbit';
let canvasBounds = new DOMRect(0, 0, 0, 0);

function randomGenerator(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) | 0; let value = Math.imul(state ^ (state >>> 15), 1 | state); value ^= value + Math.imul(value ^ (value >>> 7), 61 | value); return ((value ^ (value >>> 14)) >>> 0) / 4294967296; };
}

function makePlaceholder(index: number, title = '') {
  const x = index % atlasGrid * atlasCell; const y = Math.floor(index / atlasGrid) * atlasCell;
  const color = colors[index % colors.length]; const random = randomGenerator(settings.seed + index * 73);
  const gradient = atlasContext.createLinearGradient(x, y, x + atlasCell, y + atlasCell);
  gradient.addColorStop(0, color); gradient.addColorStop(1, '#10172d');
  atlasContext.fillStyle = gradient; atlasContext.fillRect(x, y, atlasCell, atlasCell);
  atlasContext.globalAlpha = .55;
  for (let j = 0; j < 5; j++) {
    atlasContext.fillStyle = colors[Math.floor(random() * colors.length)];
    atlasContext.beginPath(); atlasContext.moveTo(x + random() * atlasCell, y + random() * atlasCell);
    atlasContext.lineTo(x + random() * atlasCell, y + random() * atlasCell); atlasContext.lineTo(x + random() * atlasCell, y + random() * atlasCell);
    atlasContext.closePath(); atlasContext.fill();
  }
  atlasContext.globalAlpha = 1;
  if (title) { atlasContext.fillStyle = '#11182bcc'; atlasContext.fillRect(x + 2, y + 21, atlasCell - 4, 9); atlasContext.fillStyle = '#fff'; atlasContext.font = 'bold 5px monospace'; atlasContext.fillText(title.slice(0, 10), x + 3, y + 28); }
}

function resetAtlas(list: Orbiter[], startIndex = 0) {
  for (let offset = 0; offset < Math.min(list.length, atlasLimit - startIndex); offset++) makePlaceholder(startIndex + offset, list[offset].title);
  atlas.needsUpdate = true;
}

function setTileImage(image: Thumbnail, index: number) {
  const x = index % atlasGrid * atlasCell; const y = Math.floor(index / atlasGrid) * atlasCell;
  const ratio = Math.max(atlasCell / image.width, atlasCell / image.height);
  const width = image.width * ratio; const height = image.height * ratio;
  atlasContext.save(); atlasContext.beginPath(); atlasContext.rect(x, y, atlasCell, atlasCell); atlasContext.clip();
  atlasContext.drawImage(image, x + (atlasCell - width) / 2, y + (atlasCell - height) / 2, width, height);
  atlasContext.restore(); atlasContext.strokeStyle = '#ffffff55'; atlasContext.lineWidth = 1; atlasContext.strokeRect(x + .5, y + .5, atlasCell - 1, atlasCell - 1);
}

async function loadTileImages(startIndex = 0) {
  if (galaxyMap) return;
  const requestId = ++tileRequestId;
  const visible = items.slice(startIndex, Math.min(settings.count, atlasLimit));
  const pending = visible.map((_, index) => index); let completed = 0;
  const updateEvery = Math.max(64, Math.ceil(visible.length / 4));
  thumbnailLoadJobs++;
  try {
  await Promise.all(Array.from({ length: Math.min(3, visible.length) }, async () => {
    while (pending.length) {
      if (document.hidden) await new Promise<void>((resolve) => visibilityWaiters.push(resolve));
      if (requestId !== tileRequestId) return;
      const visibleIndex = pending.shift()!; const index = startIndex + visibleIndex; const item = visible[visibleIndex];
      if (!item.thumbnail) continue;
      const loaded = loadThumbnail(item.thumbnail);
      try {
        const image = await loaded.promise;
        if (abortedThumbnailUrls.delete(item.thumbnail)) { thumbnailImages.delete(item.thumbnail); pending.push(visibleIndex); continue; }
        if (!image && document.hidden) { thumbnailImages.delete(item.thumbnail); pending.push(visibleIndex); continue; }
        if (image && requestId === tileRequestId && items[index]?.id === item.id) setTileImage(image, index);
        if (requestId === tileRequestId && ++completed % updateEvery === 0) atlas.needsUpdate = true;
      } finally { loaded.release(); }
    }
  }));
  if (requestId === tileRequestId) atlas.needsUpdate = true;
  } finally { thumbnailLoadJobs--; }
}

function disposeThumbnailEntry(entry: ThumbnailCacheEntry) {
  if (entry.evicted && entry.users === 0 && entry.image && !entry.disposed) { entry.image.close?.(); entry.disposed = true; }
}

function loadThumbnail(url: string) {
  let entry = thumbnailImages.get(url);
  if (entry) { thumbnailImages.delete(url); thumbnailImages.set(url, entry); }
  else {
    const controller = new AbortController(); thumbnailControllers.add(controller);
    const promise = fetch(url, { credentials: 'same-origin', signal: controller.signal })
      .then(async (response): Promise<Thumbnail | null> => {
        if (!response.ok || !(response.headers.get('content-type') || '').toLowerCase().startsWith('image/')) return null;
        const blob = await response.blob();
        if (!blob.size || blob.size > 3_000_000) return null;
        if (typeof createImageBitmap === 'function') return await createImageBitmap(blob, { resizeWidth: atlasCell, resizeHeight: atlasCell, resizeQuality: 'low' });
        const image = new Image(); image.decoding = 'async'; image.src = URL.createObjectURL(blob);
        await image.decode(); URL.revokeObjectURL(image.src); return image;
      })
      .catch(() => { if (controller.signal.aborted) abortedThumbnailUrls.add(url); return null; })
      .finally(() => thumbnailControllers.delete(controller));
    entry = { promise, image: null, users: 0, evicted: false, disposed: false };
    void promise.then((image) => { entry!.image = image; disposeThumbnailEntry(entry!); });
    thumbnailImages.set(url, entry);
  }
  entry.users++;
  const current = entry;
  while (thumbnailImages.size > 256) {
    const oldest = thumbnailImages.keys().next().value!;
    const evicted = thumbnailImages.get(oldest)!; thumbnailImages.delete(oldest);
    evicted.evicted = true; disposeThumbnailEntry(evicted);
  }
  return { promise: current.promise, release: () => { current.users--; disposeThumbnailEntry(current); } };
}

function disposeMaterial(material: THREE.Material | THREE.Material[]) {
  if (Array.isArray(material)) material.forEach((entry) => entry.dispose()); else material.dispose();
}

function createMesh() {
  if (mesh) { scene.remove(mesh); mesh.geometry.dispose(); disposeMaterial(mesh.material); mesh.dispose(); }
  const visible = items.slice(0, settings.count); const geometry = new THREE.PlaneGeometry(1, 1);
  itemIndices.clear(); visible.forEach((item, index) => itemIndices.set(item.id, index));
  const offsets = new Float32Array(visible.length * 2); const kinds = new Float32Array(visible.length);
  const phases = new Float32Array(visible.length); const orbits = new Float32Array(visible.length);
  const heights = new Float32Array(visible.length); const drifts = new Float32Array(visible.length);
  const spins = new Float32Array(visible.length); const hoverFlags = new Float32Array(visible.length); const selectedFlags = new Float32Array(visible.length);
  visible.forEach((item, index) => {
    offsets[index * 2] = index % atlasGrid / atlasGrid;
    // CanvasTexture flips the canvas vertically on upload, so map row 0 to the
    // atlas's top row instead of sampling the initially empty bottom row.
    offsets[index * 2 + 1] = (atlasGrid - Math.floor(index / atlasGrid) - 1) / atlasGrid;
    kinds[index] = kindCode(item.kind);
    phases[index] = item.phase; orbits[index] = item.orbit; heights[index] = item.height;
    drifts[index] = item.drift; spins[index] = item.spin; hoverFlags[index] = index === hovered ? 1 : 0;
    selectedFlags[index] = selectedIds.has(item.id) ? 1 : 0;
  });
  geometry.setAttribute('tileOffset', new THREE.InstancedBufferAttribute(offsets, 2));
  geometry.setAttribute('mediaKind', new THREE.InstancedBufferAttribute(kinds, 1));
  geometry.setAttribute('itemPhase', new THREE.InstancedBufferAttribute(phases, 1));
  geometry.setAttribute('itemOrbit', new THREE.InstancedBufferAttribute(orbits, 1));
  geometry.setAttribute('itemHeight', new THREE.InstancedBufferAttribute(heights, 1));
  geometry.setAttribute('itemDrift', new THREE.InstancedBufferAttribute(drifts, 1));
  geometry.setAttribute('itemSpin', new THREE.InstancedBufferAttribute(spins, 1));
  geometry.setAttribute('itemHovered', new THREE.InstancedBufferAttribute(hoverFlags, 1));
  geometry.setAttribute('itemSelected', new THREE.InstancedBufferAttribute(selectedFlags, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      atlas: { value: atlas }, uGlow: { value: settings.shaderStrength }, uTime: { value: 0 },
      uSpeed: { value: settings.speed }, uFloat: { value: settings.float }, uTilt: { value: settings.tilt },
      uRadius: { value: settings.radius }, uSpread: { value: settings.spread }, uCardSize: { value: settings.cardSize }, uOrbitRotation: { value: 0 }, uMediaFilter: { value: 0 },
    },
    vertexShader: [
      'attribute vec2 tileOffset;attribute float mediaKind;attribute float itemPhase;attribute float itemOrbit;attribute float itemHeight;attribute float itemDrift;attribute float itemSpin;attribute float itemHovered;attribute float itemSelected;',
      'uniform float uTime;uniform float uSpeed;uniform float uFloat;uniform float uTilt;uniform float uRadius;uniform float uSpread;uniform float uCardSize;uniform float uOrbitRotation;',
      'varying vec2 vUv;varying vec2 vLocal;varying float vKind;varying float vHovered;varying float vSelected;',
      `void main(){vUv=tileOffset+uv/${atlasGrid}.0;vLocal=uv;vKind=mediaKind;vHovered=itemHovered;vSelected=itemSelected;`,
      'float angle=itemPhase+uTime*uSpeed*(0.35+itemOrbit*0.12);float radius=uRadius+itemOrbit*uSpread;',
      'vec3 center=vec3(cos(angle)*radius,itemHeight+sin(uTime*itemDrift+itemPhase)*uFloat+sin(angle)*sin(uTilt+itemOrbit*0.08),sin(angle)*radius);',
      'float orbitC=cos(uOrbitRotation);float orbitS=sin(uOrbitRotation);center.xz=mat2(orbitC,-orbitS,orbitS,orbitC)*center.xz;',
      'float spinAngle=itemSpin+sin(uTime*abs(uSpeed)*3.2+itemPhase)*0.14;float c=cos(spinAngle);float s=sin(spinAngle);',
      'vec2 local=mat2(c,s,-s,c)*position.xy;float scale=uCardSize*(itemHovered>0.5?1.2:1.0);',
      'if(mediaKind<1.5)local*=vec2(1.25,0.76)*scale;else if(mediaKind<3.5)local*=vec2(mediaKind<2.5?1.0:1.1,mediaKind<2.5?1.0:0.82)*scale;else local*=vec2(0.8,1.0)*scale;',
      'vec3 card=mat3(instanceMatrix)*vec3(local,0.0);gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(center+card,1.0);}',
    ].join(String.fromCharCode(10)),
    fragmentShader: [
      'uniform sampler2D atlas;uniform float uGlow;uniform float uMediaFilter;varying vec2 vUv;varying vec2 vLocal;varying float vKind;varying float vHovered;varying float vSelected;',
      'void main(){if(uMediaFilter>0.5&&abs(vKind-uMediaFilter)>0.5)discard;vec2 p=vLocal-0.5;vec2 sampleUv=vUv;vec3 trim=vec3(0.12,0.16,0.25);vec4 color;',
      'if(vKind<1.5){if(abs(p.x)>0.49||abs(p.y)>0.47)discard;float edge=step(vLocal.x,0.13)+step(0.87,vLocal.x);float hole=step(0.64,fract(vLocal.y*11.0));if(edge>0.5&&hole>0.5)discard;color=texture2D(atlas,vUv);if(edge>0.5)color.rgb=mix(color.rgb,trim,0.68);}',
      'else if(vKind<2.5){float r=length(p);if(r>0.49)discard;color=texture2D(atlas,vUv);float groove=1.0-smoothstep(0.006,0.016,abs(fract(r*19.0)-0.5));color.rgb*=1.0-groove*0.17;float label=smoothstep(0.14,0.125,r);if(label>0.5)color.rgb=mix(color.rgb,vec3(0.92,0.76,0.31),0.8);}',
      'else if(vKind<3.5){if(abs(p.x)>0.46||p.y<-0.49||p.y>0.40)discard;sampleUv=vUv+vec2(0.0,0.10/32.0);color=vec4(vec3(0.91,0.86,0.65),1.0);if(abs(p.x)<0.39&&p.y>-0.38&&p.y<0.32)color=texture2D(atlas,sampleUv);if(abs(p.x)<0.025&&p.y<0.32&&p.y>-0.38)color.rgb*=0.86;}',
      'else{if(vLocal.x<0.06||vLocal.x>0.94||vLocal.y<0.06||vLocal.y>0.94)discard;color=vec4(vec3(0.94,0.9,0.75),1.0);if(vLocal.x>0.12&&vLocal.x<0.88&&vLocal.y>0.16&&vLocal.y<0.86){vec2 photoUv=(vLocal-vec2(0.12,0.16))/vec2(0.76,0.70);sampleUv=vUv+(photoUv-vLocal)/32.0;color=texture2D(atlas,sampleUv);}}',
      'float edgeDistance;if(vKind<1.5)edgeDistance=min(0.49-abs(p.x),0.47-abs(p.y));else if(vKind<2.5)edgeDistance=0.49-length(p);else if(vKind<3.5)edgeDistance=min(0.46-abs(p.x),min(p.y+0.49,0.40-p.y));else edgeDistance=min(min(vLocal.x-0.06,0.94-vLocal.x),min(vLocal.y-0.06,0.94-vLocal.y));',
      'float outline=1.0-smoothstep(0.005,0.045,edgeDistance);if(vSelected>0.5)color.rgb=mix(color.rgb,vec3(0.38,0.95,1.0),outline*0.95);else if(vHovered>0.5)color.rgb=mix(color.rgb,vec3(1.0,0.95,0.46),0.22);',
      'color.rgb*=0.88+uGlow*0.24;gl_FragColor=color;',
      '#include <tonemapping_fragment>',
      '#include <colorspace_fragment>',
      '}',
    ].join(String.fromCharCode(10)),
  });
  mesh = new THREE.InstancedMesh(geometry, material, visible.length); mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage); scene.add(mesh); updateBillboards();
}

function kindCode(kind: MediaKind) { return kind === 'VIDEO' ? 1 : kind === 'AUDIO' ? 2 : kind === 'ARTICLE' ? 3 : 4; }

function orbitCount() {
  return currentSystem.id === 'classic' ? settings.orbitCount : currentSystem.orbitCount;
}

function buildRings() {
  rings.forEach((ring) => { orbitGroup.remove(ring); ring.geometry.dispose(); disposeMaterial(ring.material); }); rings = [];
  for (let index = 0; index < orbitCount(); index++) {
    const radius = (settings.radius + index * settings.spread) * orbitScale;
    const points = Array.from({ length: 181 }, (_, step) => { const angle = step / 180 * Math.PI * 2; return new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * Math.sin(settings.tilt + index * .08), Math.sin(angle) * radius); });
    const color = currentSystem.id === 'classic' ? settings.orbitColor : currentSystem.color;
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, transparent: true, opacity: .2 }));
    orbitGroup.add(ring); rings.push(ring);
  }
}

function assignOrbits() {
  const random = randomGenerator(settings.seed);
  items = items.map((item, index) => ({ ...item, color: colors[index % colors.length], phase: random() * Math.PI * 2, orbit: Math.floor(random() * orbitCount()), height: (random() - .5) * .6, drift: random() * 6 + 1, spin: (random() - .5) * .8 }));
}

function rebuild(options: { data?: boolean; positions?: boolean; rings?: boolean; camera?: boolean; tilesFrom?: number } = { data: true, positions: true, rings: true, camera: true }) {
  if (options.positions) assignOrbits();
  if (options.camera) updateCamera();
  if (options.rings) buildRings();
  if (options.data && hovered >= 0) setHovered(-1);
  const visibleCount = Math.min(settings.count, items.length);
  if (!mesh || mesh.count !== visibleCount || options.data || options.positions) createMesh();
  if (options.data) { resetAtlas(items); void loadTileImages(); }
  else if (options.tilesFrom !== undefined) { resetAtlas(items.slice(options.tilesFrom), options.tilesFrom); void loadTileImages(options.tilesFrom); }
  document.querySelector('#object-count')!.textContent = `OBJECTS · ${Math.min(settings.count, items.length)} / ${totalItems || items.length}`;
  if (options.data) { hovered = -1; focusIndex = -1; setFocus(items.length ? 0 : -1); }
  wakeRenderer();
}

function updateCamera() {
  cameraDistance = settings.cameraDistance;
  placeCamera();
}

function placeCamera() {
  const distance = cameraDistance * cameraFit;
  camera.position.copy(orbitPan).addScaledVector(orbitCameraDirection, distance);
  camera.lookAt(orbitPan); camera.updateMatrixWorld(true);
}

function updateBillboards() {
  if (!mesh) return;
  object.position.set(0, 0, 0); object.quaternion.copy(camera.quaternion); object.scale.set(1, 1, 1); object.updateMatrix();
  for (let index = 0; index < mesh.count; index++) mesh.setMatrixAt(index, object.matrix);
  mesh.instanceMatrix.needsUpdate = true;
}

function resize() {
  // Keep the selected article centered over the orbit viewport, while leaving
  // the bottom status bar outside the scene.
  host.style.top = '0px';
  const width = host.clientWidth || innerWidth; const height = host.clientHeight || innerHeight;
  focusCard.style.top = `${height / 2}px`;
  const aspect = width / height;
  const scale = THREE.MathUtils.clamp(aspect, .65, 1);
  if (scale !== orbitScale) {
    orbitScale = scale;
    buildRings();
  }
  const outerRadius = (settings.radius + (orbitCount() - 1) * settings.spread) * orbitScale;
  const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const padding = settings.cardSize + settings.float + .5;
  const distance = Math.max((outerRadius * 1.12 + padding) / (halfFov * aspect),
    outerRadius * .75 + (outerRadius * .55 + padding) / halfFov);
  cameraFit = THREE.MathUtils.clamp(distance / defaults.cameraDistance, .4, 3);
  renderer.setPixelRatio(Math.min(devicePixelRatio, settings.renderScale));
  camera.aspect = width / height; camera.updateProjectionMatrix(); renderer.setSize(width, height, false);
  renderer.domElement.getBoundingClientRect && (canvasBounds = renderer.domElement.getBoundingClientRect());
  galaxy.resize(aspect, canvasBounds);
  placeCamera();
}

function update(time: number, delta: number) {
  mouseX += (targetX - mouseX) * .035;
  if (!dragging && Math.abs(dragVelocity) > 0.00002) { dragAngle += dragVelocity * delta; dragVelocity *= Math.exp(-4.2 * delta); }
  const zoomDelta = settings.cameraDistance - cameraDistance;
  const panDistance = orbitPan.distanceToSquared(orbitPanTarget);
  if (zoomDelta !== 0 || panDistance > 0) {
    const fraction = Math.abs(zoomDelta) > .015 || panDistance > .000225 ? 1 - Math.exp(-8 * delta) : 1;
    cameraDistance += zoomDelta * fraction;
    orbitPan.lerp(orbitPanTarget, fraction);
    placeCamera();
  }
  if (mesh?.material instanceof THREE.ShaderMaterial) {
    const uniforms = mesh.material.uniforms;
    uniforms.uTime.value = time; uniforms.uGlow.value = settings.shaderStrength;
    uniforms.uSpeed.value = settings.speed; uniforms.uFloat.value = settings.float;
    uniforms.uTilt.value = settings.tilt; uniforms.uRadius.value = settings.radius * orbitScale;
    uniforms.uSpread.value = settings.spread * orbitScale; uniforms.uCardSize.value = settings.cardSize;
    uniforms.uOrbitRotation.value = dragAngle + mouseX * settings.mouseTilt;
    uniforms.uMediaFilter.value = activeMediaKind === 'ALL' ? 0 : kindCode(activeMediaKind);
  }
  orbitGroup.rotation.y = dragAngle + mouseX * settings.mouseTilt;
  orbitGroup.rotation.x = 0;
  if (pendingHover && !dragging && (time - lastHoverTime > .08 || !hovered)) {
    pendingHover = false; lastHoverTime = time; hitTest(hoverX, hoverY);
  } else if (pointerOverScene && !dragging && hovered >= 0 && time - lastHoverTime > .12) {
    lastHoverTime = time; hitTest(hoverX, hoverY);
  }
}

function animate(now = performance.now()) {
  rafId = 0;
  if (document.hidden || !document.hasFocus() || viewMode === 'list') return;
  const configuredCap = document.hasFocus() ? settings.fpsCap : Math.min(settings.fpsCap, 15);
  const cap = thumbnailLoadJobs > 0 || settings.count > 200 ? Math.min(configuredCap, 15) : configuredCap;
  if (lastRenderTime && now - lastRenderTime < 1000 / cap - 1) { rafId = requestAnimationFrame(animate); return; }
  const elapsed = lastRenderTime ? Math.min((now - lastRenderTime) / 1000, .1) : 1 / cap;
  if (galaxyMap) {
    lastRenderTime = now;
    const moving = galaxy.step(elapsed);
    renderer.render(galaxy.scene, galaxy.camera);
    framesRendered++;
    if (moving) rafId = requestAnimationFrame(animate);
    else if (approaching) enterSystem(approaching);
    else if (galaxy.hasIdleAnimation) rafId = requestAnimationFrame(animate);
    return;
  }
  if (lastRenderTime) {
    const interval = now - lastRenderTime;
    if (interval < 1000) { frameIntervalSamples[frameIntervalCursor] = interval; frameIntervalCursor = (frameIntervalCursor + 1) % frameIntervalSamples.length; frameIntervalCount = Math.min(frameIntervalCount + 1, frameIntervalSamples.length); }
  }
  lastRenderTime = now; clock.getDelta(); update(clock.elapsedTime, elapsed); renderer.render(scene, camera); fpsCount++; framesRendered++;
  const frameTime = performance.now(); if (frameTime - fpsTime > 600) { document.querySelector('#perf')!.textContent = `FPS ${Math.round(fpsCount * 1000 / (frameTime - fpsTime))} · WEBGL`; fpsCount = 0; fpsTime = frameTime; }
  if (Math.abs(settings.speed) > .0001 || settings.float > .0001 || Math.abs(settings.cameraDistance - cameraDistance) > .015 || orbitPan.distanceToSquared(orbitPanTarget) > .000225 || Math.abs(dragVelocity) > .00002 || pendingHover ||
      (pointerOverScene && hovered >= 0) || (settings.mouseTilt > .0001 && Math.abs(targetX - mouseX) > .002)) {
    rafId = requestAnimationFrame(animate);
  }
}

function wakeRenderer() {
  if (!document.hidden && document.hasFocus() && viewMode === 'orbit' && !rafId) rafId = requestAnimationFrame(animate);
}

type ScreenCard = { centerX: number; centerY: number; left: number; right: number; top: number; bottom: number; depth: number };
const centerScratch = new THREE.Vector3(); const centerNdcScratch = new THREE.Vector3(); const rightScratch = new THREE.Vector3(); const upScratch = new THREE.Vector3();
const cornerScratch = new THREE.Vector3(); const cameraScratch = new THREE.Vector3();
const cornerX = [-1, 1, 1, -1]; const cornerY = [-1, -1, 1, 1];
const projectedCardScratch: ScreenCard = { centerX: 0, centerY: 0, left: 0, right: 0, top: 0, bottom: 0, depth: 0 };

function projectItem(index: number, time = clock.elapsedTime): ScreenCard | null {
  const item = items[index]; if (!item) return null;
  const radius = (settings.radius + item.orbit * settings.spread) * orbitScale;
  const angle = item.phase + time * settings.speed * (.35 + item.orbit * .12);
  centerScratch.set(
    Math.cos(angle) * radius,
    item.height + Math.sin(time * item.drift + item.phase) * settings.float + Math.sin(angle) * Math.sin(settings.tilt + item.orbit * .08),
    Math.sin(angle) * radius,
  );
  const orbitRotation = dragAngle + mouseX * settings.mouseTilt; const orbitC = Math.cos(orbitRotation); const orbitS = Math.sin(orbitRotation);
  const orbitX = centerScratch.x; const orbitZ = centerScratch.z;
  centerScratch.x = orbitC * orbitX + orbitS * orbitZ; centerScratch.z = -orbitS * orbitX + orbitC * orbitZ;
  const spin = item.spin + Math.sin(time * .7 + item.phase) * .14;
  const width = item.kind === 'VIDEO' ? 1.25 : item.kind === 'ARTICLE' ? 1.1 : item.kind === 'IMAGE' ? .8 : 1;
  const height = item.kind === 'VIDEO' ? .76 : item.kind === 'ARTICLE' ? .82 : item.kind === 'IMAGE' ? 1 : 1;
  const scale = settings.cardSize * (index === hovered ? 1.2 : 1);
  const c = Math.cos(spin); const s = Math.sin(spin);
  const halfWidth = scale * width / 2; const halfHeight = scale * height / 2;
  rightScratch.set(c * halfWidth, s * halfWidth, 0).applyQuaternion(camera.quaternion);
  upScratch.set(-s * halfHeight, c * halfHeight, 0).applyQuaternion(camera.quaternion);
  const rect = canvasBounds; let left = Infinity; let rightEdge = -Infinity; let top = Infinity; let bottom = -Infinity;
  for (let corner = 0; corner < 4; corner++) {
    cornerScratch.copy(centerScratch).addScaledVector(rightScratch, cornerX[corner]).addScaledVector(upScratch, cornerY[corner]).project(camera);
    const x = rect.left + (cornerScratch.x + 1) * rect.width / 2; const y = rect.top + (1 - cornerScratch.y) * rect.height / 2;
    left = Math.min(left, x); rightEdge = Math.max(rightEdge, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  centerNdcScratch.copy(centerScratch).project(camera);
  const centerX = rect.left + (centerNdcScratch.x + 1) * rect.width / 2; const centerY = rect.top + (1 - centerNdcScratch.y) * rect.height / 2;
  cameraScratch.copy(centerScratch).applyMatrix4(camera.matrixWorldInverse);
  return Object.assign(projectedCardScratch, { centerX, centerY, left: Math.min(left, centerX), right: Math.max(rightEdge, centerX), top: Math.min(top, centerY), bottom: Math.max(bottom, centerY), depth: -cameraScratch.z });
}

function setHovered(index: number) {
  if (hovered === index) return;
  const attribute = mesh.geometry.getAttribute('itemHovered') as THREE.InstancedBufferAttribute;
  if (hovered >= 0 && hovered < attribute.count) attribute.setX(hovered, 0);
  hovered = index;
  if (hovered >= 0 && hovered < attribute.count) attribute.setX(hovered, 1);
  attribute.needsUpdate = true;
  wakeRenderer();
}

function setSelectionAttribute(index: number, selected: boolean) {
  if (!mesh) return;
  const attribute = mesh.geometry.getAttribute('itemSelected') as THREE.InstancedBufferAttribute;
  if (index < 0 || index >= attribute.count) return;
  attribute.setX(index, selected ? 1 : 0);
  attribute.needsUpdate = true;
}

function hitTest(x: number, y: number) {
  let nearest = -1; let nearestDepth = Infinity;
  for (let index = 0; index < Math.min(items.length, mesh.count); index++) {
    if (activeMediaKind !== 'ALL' && items[index].kind !== activeMediaKind) continue;
    const screen = projectItem(index);
    if (!screen) continue;
    const width = Math.max(44, screen.right - screen.left + 12); const height = Math.max(44, screen.bottom - screen.top + 12);
    const centerX = (screen.left + screen.right) / 2; const centerY = (screen.top + screen.bottom) / 2;
    if (screen.depth > camera.near && screen.depth < nearestDepth && Math.abs(x - centerX) <= width / 2 && Math.abs(y - centerY) <= height / 2) {
      nearest = index; nearestDepth = screen.depth;
    }
  }
  setHovered(nearest); renderer.domElement.style.cursor = hovered >= 0 ? 'pointer' : dragging ? 'grabbing' : 'grab';
  if (!dragging && hovered >= 0) setFocus(hovered);
  return hovered;
}

function placeholderUrl(color: string, title: string) {
  const safe = title.replace(/[&<>"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="100%" height="100%" fill="#10172d"/><circle cx="320" cy="210" r="132" fill="${color}" opacity=".7"/><path d="M0 365 Q320 80 640 365" fill="none" stroke="#edff72" stroke-width="5"/><text x="28" y="445" fill="#fff" font-family="monospace" font-size="22">${safe}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function setFocus(index: number) {
  const item = items[index]; if (!item || focusIndex === index) return; focusIndex = index;
  const image = document.querySelector<HTMLImageElement>('#focus-image')!;
  image.onerror = () => { image.onerror = null; image.src = placeholderUrl(item.color, item.title); };
  image.src = item.thumbnail || placeholderUrl(item.color, item.title);
  document.querySelector('#focus-title')!.textContent = item.title;
  document.querySelector('#focus-kind')!.textContent = `${item.kind} · ${item.feedTitle || item.channelTitle}`;
}

function safeExternalUrl(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function safeMediaUrl(value: string) {
  const safe = safeExternalUrl(value);
  if (!safe) return null;
  const hostname = new URL(safe).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) return null;
  if (hostname.includes(':')) {
    if (hostname === '::' || hostname === '::1' || /^(?:fc|fd|fe[89ab]|ff)/.test(hostname)) return null;
    const mapped = hostname.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped && isPrivateIpv4(mapped[1])) return null;
    return safe;
  }
  if (/^\d+(?:\.\d+){0,3}$/.test(hostname) && isPrivateIpv4(hostname)) return null;
  return safe;
}

function isPrivateIpv4(hostname: string) {
  const octets = hostname.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [first, second] = octets;
  return first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && (second === 168 || second === 0)) || (first === 100 && second >= 64 && second <= 127) ||
    (first === 198 && (second === 18 || second === 19 || second === 51)) || (first === 203 && second === 0 && octets[2] === 113);
}

function safeAudioUrl(value: string) {
  if (demoMode && /^data:audio\/(?:wav|mpeg|ogg);base64,/i.test(value)) return value;
  return safeMediaUrl(value);
}

function layoutDetailWindows() {
  const panels = [...detailWindows.values()]; if (!panels.length) return;
  const top = Math.max(80, (document.querySelector('.masthead')?.getBoundingClientRect().bottom || 72) + 8);
  const columns = innerWidth >= 980 ? Math.min(2, panels.length) : 1;
  const rows = Math.ceil(panels.length / columns); const gap = 12;
  const cellWidth = Math.max(1, (innerWidth - 20 - (columns - 1) * gap) / columns);
  const cellHeight = Math.max(1, (innerHeight - top - 10 - (rows - 1) * gap) / rows);
  const width = Math.min(840, cellWidth); const height = Math.min(680, cellHeight);
  panels.forEach((panel, index) => {
    const column = index % columns; const row = Math.floor(index / columns);
    panel.style.width = `${width}px`; panel.style.height = `${height}px`;
    panel.style.left = `${10 + column * (cellWidth + gap)}px`; panel.style.top = `${top + row * (cellHeight + gap)}px`;
  });
}

function raiseDetailWindow(id: string) {
  const panel = detailWindows.get(id); if (panel) panel.style.zIndex = String(++nextWindowZ);
}

function attachWindowDrag(panel: HTMLElement, handle: HTMLElement, id: string) {
  let drag: { x: number; y: number; left: number; top: number } | null = null;
  panel.addEventListener('pointerdown', () => raiseDetailWindow(id));
  for (const eventName of ['pointerdown', 'pointerup', 'click', 'wheel']) panel.addEventListener(eventName, (event) => event.stopPropagation());
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    event.preventDefault(); raiseDetailWindow(id); handle.setPointerCapture(event.pointerId);
    const rect = panel.getBoundingClientRect(); drag = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
  });
  handle.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const rect = panel.getBoundingClientRect();
    const left = Math.max(8, Math.min(Math.max(8, innerWidth - rect.width - 8), drag.left + event.clientX - drag.x));
    const top = Math.max(8, Math.min(Math.max(8, innerHeight - rect.height - 8), drag.top + event.clientY - drag.y));
    panel.style.left = `${left}px`; panel.style.top = `${top}px`;
  });
  const stop = () => { drag = null; };
  handle.addEventListener('pointerup', stop); handle.addEventListener('pointercancel', stop);
}

function openMedia(index: number) {
  const item = items[index]; if (!item) return;
  const id = item.id;
  const existing = detailWindows.get(id);
  if (existing) {
    const timer = closeTimers.get(id); if (timer) window.clearTimeout(timer); closeTimers.delete(id);
    existing.classList.remove('player-closing'); existing.dataset.closing = 'false'; raiseDetailWindow(id); return;
  }
  const panel = document.createElement('aside'); panel.className = 'player player-opening'; panel.dataset.entryId = id; panel.dataset.closing = 'false';
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', item.title); panel.tabIndex = -1;
  const handle = document.createElement('div'); handle.className = 'player-drag-handle'; handle.setAttribute('aria-label', 'ドラッグしてウィンドウを移動');
  const heading = document.createElement('div'); heading.className = 'player-heading';
  const kind = document.createElement('span'); kind.className = 'player-kind'; kind.textContent = item.kind;
  const title = document.createElement('h2'); title.className = 'player-title'; title.textContent = item.title;
  const source = document.createElement('small'); source.className = 'player-source'; source.textContent = `${item.feedTitle || item.channelTitle} · ${new Date(item.publishedAt).toLocaleDateString('ja-JP')}`;
  heading.append(kind, title, source); handle.append(heading);
  const close = document.createElement('button'); close.className = 'close-button'; close.setAttribute('aria-label', `${item.title}を閉じる`); close.textContent = '×';
  close.addEventListener('click', () => closeMedia(id));
  const actions = document.createElement('div'); actions.className = 'player-actions';
  const star = document.createElement('button'); star.type = 'button'; star.className = `player-star${item.starred ? ' entry-starred' : ''}`; star.textContent = item.starred ? '★' : '☆';
  star.setAttribute('aria-label', item.starred ? 'お気に入りを外す' : 'お気に入りにする');
  star.addEventListener('click', () => persistEntryState(item, { starred: !item.starred })); actions.append(star);
  const content = document.createElement('div'); content.className = 'player-content';
  panel.append(handle, actions, close, content);
  panel.style.zIndex = String(++nextWindowZ);
  document.querySelector('#detail-windows')!.append(panel); detailWindows.set(id, panel);
  layoutDetailWindows();
  selectedIds.add(id); setSelectionAttribute(index, true); renderEntriesList(); attachWindowDrag(panel, handle, id); wakeRenderer();
  requestAnimationFrame(() => panel.classList.add('player-open'));
  panel.addEventListener('animationend', () => panel.classList.remove('player-opening', 'player-open'), { once: true });
  panel.focus({ preventScroll: true });
  const external = document.createElement('a'); const externalUrl = safeExternalUrl(item.url);
  if (externalUrl) { external.href = externalUrl; external.target = '_blank'; external.rel = 'noopener noreferrer'; }
  else external.setAttribute('aria-disabled', 'true');
  external.textContent = demoMode ? '公開デモの合成サンプル' : '記事を元サイトで開く ↗'; external.className = 'external-link';
  if (demoMode) { external.removeAttribute('target'); external.removeAttribute('href'); }
  const enclosure = item.enclosures.find((media) => media.mime_type.startsWith('audio/') || media.mime_type.startsWith('video/'));
  if (item.kind === 'IMAGE') {
    const image = new Image(); image.alt = item.title; image.decoding = 'async'; image.src = item.thumbnail || placeholderUrl(item.color, item.title); image.onerror = () => { image.onerror = null; image.src = placeholderUrl(item.color, item.title); }; content.append(image);
  } else if (item.kind === 'AUDIO' && enclosure) {
    const audioUrl = safeAudioUrl(enclosure.url); if (audioUrl) { const audio = document.createElement('audio'); audio.controls = true; audio.autoplay = true; audio.src = audioUrl; content.append(audio); }
  } else if (item.kind === 'VIDEO') {
    const videoId = youtubeId(item.url);
    const videoUrl = enclosure?.mime_type.startsWith('video/') ? safeMediaUrl(enclosure.url) : null;
    if (videoUrl) { const video = document.createElement('video'); video.controls = true; video.autoplay = true; video.src = videoUrl; content.append(video); }
    else if (videoId) { const frame = document.createElement('iframe'); frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1`; frame.title = item.title; frame.allow = 'autoplay; encrypted-media; picture-in-picture'; frame.allowFullscreen = true; content.append(frame); }
    else { const image = new Image(); image.alt = item.title; image.decoding = 'async'; image.src = item.thumbnail || placeholderUrl(item.color, item.title); content.append(image); }
  } else {
    const article = document.createElement('div'); article.className = 'article-preview'; article.textContent = item.summary || '本文プレビューはありません。元サイトを開いてください。'; content.append(article);
  }
  content.append(external);
  if (showRoutes) appendRelated(content, item);
  if (item.status !== 'read') persistEntryState(item, { status: 'read' });
}

function appendRelated(content: HTMLElement, item: FeedItem) {
  const tokens = new Set(item.title.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const related = items.filter(({ id }) => id !== item.id).map((candidate) => ({
    candidate,
    score: candidate.tags.filter((tag) => item.tags.includes(tag)).length * 3
      + Number(candidate.feedId !== null && candidate.feedId === item.feedId) * 3
      + (candidate.title.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((term) => tokens.has(term)).length * 2
      + Number(candidate.kind === item.kind),
  })).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 4);
  const systems = galaxyLayout.systems.filter((system) => item.feedId !== null && system.feedIds.includes(item.feedId));
  if (!related.length && !systems.length) return;
  const routes = document.createElement('details');
  routes.className = 'player-routes';
  const title = document.createElement('summary');
  title.textContent = '関連する作品と惑星系';
  routes.append(title);
  for (const { candidate } of related) {
    const button = document.createElement('button');
    button.className = 'action-button';
    button.textContent = candidate.title;
    button.addEventListener('click', () => {
      const index = items.findIndex(({ id }) => id === candidate.id);
      if (index >= 0) openMedia(index);
    });
    routes.append(button);
  }
  for (const system of systems) {
    const button = document.createElement('button');
    button.className = 'action-button';
    button.textContent = `惑星系へ移動 · ${system.name}`;
    button.addEventListener('click', () => { showGalaxy(true); approachSystem(system); });
    routes.append(button);
  }
  content.append(routes);
}

function youtubeId(value: string) {
  try {
    const url = new URL(value);
    if (url.hostname === 'youtu.be') return url.pathname.slice(1).split('/')[0];
    if (url.hostname === 'youtube.com' || url.hostname.endsWith('.youtube.com')) return url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).at(-1) || null;
  } catch { /* invalid external URL */ }
  return null;
}

function closeMedia(id: string) {
  const panel = detailWindows.get(id); if (!panel || panel.dataset.closing === 'true') return;
  panel.dataset.closing = 'true'; panel.classList.add('player-closing');
  const timer = window.setTimeout(() => {
    panel.querySelectorAll<HTMLMediaElement>('audio,video').forEach((media) => { media.pause(); media.removeAttribute('src'); media.querySelectorAll('source').forEach((source) => source.removeAttribute('src')); media.load(); });
    panel.querySelectorAll<HTMLIFrameElement>('iframe').forEach((frame) => { frame.src = 'about:blank'; });
    panel.remove(); detailWindows.delete(id); closeTimers.delete(id); selectedIds.delete(id); setSelectionAttribute(itemIndices.get(id) ?? -1, false); layoutDetailWindows(); wakeRenderer();
  }, 86);
  closeTimers.set(id, timer);
}

function notify(message: string) { const element = document.querySelector('#toast')!; element.textContent = message; element.classList.add('visible'); setTimeout(() => element.classList.remove('visible'), 2800); }
function saveSettings() { localStorage.setItem('bfeed-playground-settings', JSON.stringify(settings)); notify('演出設定を保存しました'); }

function importSettings(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('設定を読み取れません');
  const candidate = value as Partial<Settings>;
  for (const key of Object.keys(defaults) as (keyof Settings)[]) {
    if (candidate[key] === undefined) continue;
    if (typeof defaults[key] === 'number' && (typeof candidate[key] !== 'number' || !Number.isFinite(candidate[key]))) throw new Error('設定値が不正です');
    if (typeof defaults[key] === 'string' && typeof candidate[key] !== 'string') throw new Error('設定値が不正です');
  }
  Object.assign(settings, defaults, candidate); settings.count = Math.max(20, Math.min(500, Math.round(settings.count))); settings.orbitCount = Math.max(2, Math.min(10, Math.round(settings.orbitCount)));
  settings.cameraDistance = Math.max(6, Math.min(80, settings.cameraDistance));
  settings.fpsCap = ([10, 15, 30, 60].includes(settings.fpsCap) ? settings.fpsCap : 30) as Settings['fpsCap'];
  settings.renderScale = Math.max(.35, Math.min(1, settings.renderScale));
  applyBackground(); rebuild({ data: false, positions: true, rings: true, camera: true, tilesFrom: 0 }); pane.refresh(); saveSettings();
}

function exportSettings() {
  const link = document.createElement('a'); const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
  link.href = URL.createObjectURL(blob); link.download = 'b-feed-orbit-preset.json'; link.click(); URL.revokeObjectURL(link.href);
}

function applyBackground() { document.documentElement.style.setProperty('--space-color', settings.background); }

const pane = new Pane({ title: 'ORBIT CONTROLS', container: document.querySelector<HTMLDivElement>('#controls')! });
const compactControls = matchMedia('(max-width: 620px)');
pane.expanded = !compactControls.matches;
compactControls.addEventListener('change', ({ matches }) => { pane.expanded = !matches; });
pane.addBinding(settings, 'count', { min: 20, max: 500, step: 10, label: '表示数' }).on('change', async ({ value }) => { const previousCount = mesh?.count || 0; await ensureCount(value); rebuild({ data: false, positions: false, rings: false, camera: false, tilesFrom: Math.min(previousCount, value) }); });
pane.addBinding(settings, 'orbitCount', { min: 2, max: 10, step: 1, label: '軌道数' }).on('change', () => rebuild({ data: false, positions: true, rings: true, camera: false }));
pane.addBinding(settings, 'radius', { min: 2, max: 10, step: .1, label: '軌道半径' }).on('change', () => buildRings());
pane.addBinding(settings, 'spread', { min: .4, max: 4, step: .1, label: '軌道間隔' }).on('change', () => buildRings());
pane.addBinding(settings, 'speed', { min: -1, max: 1, step: .01, label: '周回速度' });
pane.addBinding(settings, 'float', { min: 0, max: 1.5, step: .01, label: '浮遊量' });
pane.addBinding(settings, 'tilt', { min: 0, max: .8, step: .01, label: '軌道傾き' }).on('change', () => buildRings());
pane.addBinding(settings, 'cardSize', { min: .35, max: 1.5, step: .01, label: 'カードサイズ' });
pane.addBinding(settings, 'cameraDistance', { min: 6, max: 80, step: .1, label: 'カメラ距離' }).on('change', updateCamera);
pane.addBinding(settings, 'mouseTilt', { min: 0, max: .6, step: .01, label: 'マウス反応' });
pane.addBinding(settings, 'orbitColor', { view: 'color', label: '軌道色' }).on('change', buildRings);
pane.addBinding(settings, 'background', { view: 'color', label: '背景色' }).on('change', applyBackground);
pane.addBinding(settings, 'shaderStrength', { min: 0, max: 1, step: .01, label: 'GLSL発光' });
pane.addBinding(settings, 'fpsCap', { options: { '10 FPS': 10, '15 FPS': 15, '30 FPS': 30, '60 FPS': 60 }, label: '描画上限' });
pane.addBinding(settings, 'renderScale', { min: .35, max: 1, step: .05, label: '描画解像度' }).on('change', resize);
pane.addButton({ title: '設定を保存 / JSONを書き出す' }).on('click', () => { saveSettings(); exportSettings(); });
pane.addButton({ title: 'JSONを読み込む' }).on('click', () => document.querySelector<HTMLInputElement>('#preset-file')!.click());
pane.addButton({ title: '低負荷モード（10 FPS / 35%解像度）' }).on('click', () => { settings.fpsCap = 10; settings.renderScale = .35; resize(); pane.refresh(); saveSettings(); wakeRenderer(); });
pane.addButton({ title: '初期値に戻す' }).on('click', () => { Object.assign(settings, defaults); applyBackground(); resize(); rebuild({ data: false, positions: true, rings: true, camera: true, tilesFrom: 0 }); pane.refresh(); saveSettings(); });

const fileInput = document.querySelector<HTMLInputElement>('#preset-file')!;
fileInput.addEventListener('change', async () => { if (!fileInput.files?.[0]) return; try { importSettings(JSON.parse(await fileInput.files[0].text())); } catch { notify('設定ファイルを読み込めませんでした'); } fileInput.value = ''; });

function toOrbiter(item: FeedItem, index: number): Orbiter {
  return { ...item, color: colors[index % colors.length], phase: 0, orbit: 0, height: 0, drift: 1, spin: 0 };
}

async function ensureCount(target: number) {
  if (loading) return;
  loading = true;
  try {
    while (items.length < target && hasMore) {
      const page = await listEntries(activeCategory, currentSearch, offset, Math.min(200, target - items.length), activeEntryStatus, activeFeedId, activeSystemId, getPeriod());
      appendPage(page);
      if (!page.items.length) break;
    }
  } catch (error) { notify((error as Error).message); }
  finally { finishEntryLoad(); }
}

function appendPage(page: EntryPage) {
  const existing = new Set(items.map((item) => item.id));
  items.push(...page.items.filter((item) => !existing.has(item.id)).map(toOrbiter).map((item) => ({ ...item, phase: 0, orbit: 0, height: 0, drift: 1, spin: 0 })));
  offset = page.offset + page.items.length; totalItems = page.total; hasMore = page.hasMore;
}

async function loadEntries(reset = false) {
  if (loading) { pendingEntryReset ||= reset; return; }
  loading = true; document.querySelector('#scene-loading')!.textContent = '軌道を組み替えています…';
  try {
    if (reset) { items = []; offset = 0; totalItems = 0; hasMore = true; }
    const target = reset ? settings.count : Math.min(items.length + 100, settings.count + 100);
    do {
      const page = await listEntries(activeCategory, currentSearch, offset, Math.min(200, Math.max(1, target - items.length)), activeEntryStatus, activeFeedId, activeSystemId, getPeriod());
      appendPage(page);
      if (!page.items.length || items.length >= target) break;
    } while (hasMore);
    rebuild({ data: true, positions: true, rings: true }); renderEntriesList(); document.querySelector<HTMLElement>('#scene-loading')!.hidden = items.length > 0;
    if (!items.length) { document.querySelector('#scene-loading')!.textContent = '記事がありません。購読先を発掘して追加してください。'; notify('記事がありません。購読先を追加してください。'); }
  } catch (error) {
    document.querySelector<HTMLElement>('#scene-loading')!.hidden = false; document.querySelector<HTMLElement>('#scene-loading')!.textContent = 'Minifluxに接続できません。ComposeとAPIキーを確認してください。'; notify((error as Error).message);
  } finally { finishEntryLoad(); }
}

function finishEntryLoad() {
  loading = false;
  if (pendingEntryReset) {
    pendingEntryReset = false;
    void loadEntries(true);
  }
}

async function loadMore() {
  if (loading || !hasMore || performance.now() - lastLoadMore < 500) return;
  lastLoadMore = performance.now(); loading = true;
  try {
    const previousLength = items.length;
    const page = await listEntries(activeCategory, currentSearch, offset, 100, activeEntryStatus, activeFeedId, activeSystemId, getPeriod()); appendPage(page);
    const nextCount = Math.min(500, settings.count + 100);
    if (items.length > nextCount) items = items.slice(-nextCount);
    settings.count = Math.min(nextCount, items.length);
    rebuild({ data: false, positions: true, rings: false, camera: false, tilesFrom: previousLength }); renderEntriesList(); pane.refresh(); notify(`${items.length} / ${totalItems} 件を表示中`);
  } catch (error) { notify((error as Error).message); }
  finally { finishEntryLoad(); }
}

async function selectRandom(acrossGalaxy = galaxyMap) {
  if (loading) return; loading = true;
  try {
    const period = getPeriod();
    const category = acrossGalaxy ? null : activeCategory;
    const feed = acrossGalaxy ? null : activeFeedId;
    const system = acrossGalaxy ? undefined : activeSystemId;
    let item: FeedItem | undefined;
    if (system || period) {
      const first = await listEntries(category, currentSearch, 0, 1, activeEntryStatus, feed, system, period);
      if (first.total) {
        const index = Math.floor(Math.random() * first.total);
        item = index ? (await listEntries(category, currentSearch, index, 1, activeEntryStatus, feed, system, period)).items[0] : first.items[0];
      }
    } else {
      item = await getRandom(category, currentSearch, activeEntryStatus, feed);
    }
    if (!item) { notify('この条件の記事はありません'); return; }
    if (acrossGalaxy) {
      currentSystem = classicSystem;
      activeSystemId = undefined;
      activeCategory = null;
      if (galaxyMap) showGalaxy(false);
    }
    items = [toOrbiter(item, 0), ...items.filter((candidate) => candidate.id !== item.id)];
    focusIndex = -1; rebuild(); renderEntriesList(); notify('蓄積記事全体からランダムに選びました');
  } catch (error) { notify((error as Error).message); }
  finally { finishEntryLoad(); }
}

function drawChannels() {
  const nav = document.querySelector<HTMLElement>('#channels')!; nav.replaceChildren();
  const all = [{ id: -1, title: 'すべて', count: 0 }, ...channels];
  for (const channel of all) {
    const button = document.createElement('button'); button.textContent = channel.title; button.className = activeCategory === (channel.id < 0 ? null : channel.id) ? 'channel active' : 'channel';
    button.addEventListener('click', () => { activeCategory = channel.id < 0 ? null : channel.id; drawChannels(); void loadEntries(true); }); nav.append(button);
  }
}

function renderEntriesList() {
  if (viewMode !== 'list') return;
  const list = document.querySelector<HTMLElement>('#entries-list')!; list.replaceChildren();
  const entries = items.slice(0, settings.count).filter((item) => {
    if (activeMediaKind !== 'ALL' && item.kind !== activeMediaKind) return false;
    if (activeEntryStatus === 'unread' && item.status !== 'unread') return false;
    if (activeEntryStatus === 'read' && item.status !== 'read') return false;
    if (activeEntryStatus === 'starred' && !item.starred) return false;
    return true;
  });
  for (const item of entries) {
    const row = document.createElement('article'); row.className = 'entry-list-row'; row.dataset.entryId = item.id;
    const open = document.createElement('button'); open.type = 'button'; open.className = 'entry-open';
    const title = document.createElement('strong'); title.textContent = item.title;
    const metadata = document.createElement('small'); metadata.textContent = `${item.kind} · ${item.feedTitle || item.channelTitle} · ${new Date(item.publishedAt).toLocaleDateString('ja-JP')}`;
    open.append(title, metadata); open.addEventListener('click', () => openMedia(items.indexOf(item)));
    const star = document.createElement('button'); star.type = 'button'; star.className = item.starred ? 'entry-starred' : '';
    star.textContent = item.starred ? '★' : '☆'; star.setAttribute('aria-label', `${item.starred ? 'お気に入りを外す' : 'お気に入りにする'}: ${item.title}`);
    star.addEventListener('click', () => persistEntryState(item, { starred: !item.starred }));
    const read = document.createElement('button'); read.type = 'button'; read.className = 'entry-read-toggle'; read.textContent = item.status === 'read' ? '既読' : '未読';
    read.setAttribute('aria-label', `${item.status === 'read' ? '未読' : '既読'}にする: ${item.title}`);
    read.addEventListener('click', () => persistEntryState(item, { status: item.status === 'read' ? 'unread' : 'read' }));
    row.append(open, star, read); list.append(row);
  }
  if (!entries.length) { const empty = document.createElement('p'); empty.textContent = 'この条件の記事は、現在読み込まれていません。条件を変えるか再読み込みしてください。'; list.append(empty); }
}

function persistEntryState(item: Orbiter, values: { status?: 'read' | 'unread'; starred?: boolean }) {
  const previous = { status: item.status, starred: item.starred }; Object.assign(item, values); renderEntriesList();
  const panel = detailWindows.get(item.id); const star = panel?.querySelector<HTMLButtonElement>('.player-star');
  if (star) { star.textContent = item.starred ? '★' : '☆'; star.classList.toggle('entry-starred', item.starred); star.setAttribute('aria-label', item.starred ? 'お気に入りを外す' : 'お気に入りにする'); }
  void updateEntry(item.id, values).catch((error) => { Object.assign(item, previous); renderEntriesList(); notify((error as Error).message); });
}

function setViewMode(mode: 'orbit' | 'list') {
  viewMode = mode; localStorage.setItem('bfeed-view-mode', mode);
  document.querySelector('main')!.classList.toggle('list-mode', mode === 'list');
  document.querySelector<HTMLElement>('#entries-list')!.hidden = mode !== 'list';
  document.querySelector<HTMLElement>('#controls')!.hidden = mode === 'list';
  document.querySelector<HTMLButtonElement>('#view-toggle')!.textContent = mode === 'list' ? '3Dで探索' : '一覧表示';
  renderEntriesList();
  if (mode === 'list') { if (rafId) cancelAnimationFrame(rafId); rafId = 0; }
  else { lastRenderTime = 0; wakeRenderer(); }
}

async function refreshChannels() {
  const result = await api<{ channels: Channel[] }>('/channels'); channels = result.channels; drawChannels();
}

async function refreshFeedFilter() {
  const feeds = await listFeeds();
  const select = document.querySelector<HTMLSelectElement>('#feed-filter')!;
  if (activeFeedId !== null && !feeds.some((feed) => feed.id === activeFeedId)) {
    activeFeedId = null;
    localStorage.removeItem('bfeed-feed-id');
  }
  select.replaceChildren(new Option('すべての購読先', ''));
  for (const feed of feeds) {
    select.append(new Option(`${feed.title}${feed.disabled ? '（停止中）' : ''}`, String(feed.id), false, feed.id === activeFeedId));
  }
  select.value = activeFeedId === null ? '' : String(activeFeedId);
  return feeds;
}

function setupDiscovery() {
  const panel = document.querySelector<HTMLElement>('#discovery')!;
  const status = document.querySelector<HTMLElement>('#discovery-status')!;
  const list = document.querySelector<HTMLElement>('#source-list')!;
  let candidates: { url: string; host: string; hits: number; channel: string }[] = [];
  let found: { url: string; title: string; sourceUrl: string; channel: string }[] = [];

  document.querySelector('#open-discovery')!.addEventListener('click', () => { panel.hidden = false; });
  document.querySelector('#close-discovery')!.addEventListener('click', () => { panel.hidden = true; });
  document.querySelector('#analyze-discord')!.addEventListener('click', async () => {
    const file = document.querySelector<HTMLInputElement>('#discord-file')!.files?.[0];
    if (!file) { notify('Discord JSONファイルを選んでください'); return; }
    try {
      const result = await api<{ interestTerms: string[]; candidates: typeof candidates }>('/discord/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await file.text() });
      candidates = result.candidates; status.textContent = `関心候補: ${result.interestTerms.join(' · ') || '抽出なし'} / リンク ${candidates.length}件`;
      document.querySelector('#candidate-urls')!.textContent = candidates.slice(0, 30).map((candidate) => `${candidate.url} (${candidate.hits})`).join('\n');
      notify(`${candidates.length}件の共有URL候補を端末内で抽出しました`);
    } catch (error) { notify((error as Error).message); }
  });
  document.querySelector('#validate-sources')!.addEventListener('click', async () => {
    const manual = (document.querySelector<HTMLTextAreaElement>('#candidate-urls')!.value.match(/https?:\/\/[^\s<>"']+/g) || []).map((url) => url.replace(/[),.、。]+$/, ''));
    const urls = [...new Set([...candidates.map((candidate) => candidate.url), ...manual])];
    if (!urls.length) { notify('URLを貼り付けるかDiscord JSONを分析してください'); return; }
    const validated: typeof found = [];
    for (let start = 0; start < urls.length; start += 100) {
      status.textContent = `購読先を検証中 ${Math.min(start + 100, urls.length)} / ${urls.length}`;
      const result = await jsonPost<{ results: { sourceUrl: string; feeds: { url: string; title: string }[]; error: string | null }[] }>('/discover/batch', { urls: urls.slice(start, start + 100) });
      for (const row of result.results) for (const feed of row.feeds) {
        const match = candidates.find((candidate) => candidate.url === row.sourceUrl);
        validated.push({ url: feed.url, title: feed.title || row.sourceUrl, sourceUrl: row.sourceUrl, channel: match?.channel || '発掘' });
      }
    }
    found = [...new Map(validated.map((feed) => [feed.url, feed])).values()];
    renderFeedCandidates(); status.textContent = `登録可能なフィード: ${found.length}件 / 調査URL: ${urls.length}件`;
  });
  function renderFeedCandidates() {
    list.replaceChildren();
    for (const [index, item] of found.entries()) {
      const row = document.createElement('label'); row.className = 'source-row';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = true; checkbox.dataset.feedIndex = String(index);
      const detail = document.createElement('span'); detail.innerHTML = `<strong></strong><small></small>`; detail.querySelector('strong')!.textContent = item.title; detail.querySelector('small')!.textContent = item.url;
      const select = document.createElement('select'); select.dataset.category = String(index); select.innerHTML = '<option value="">チャンネルなし</option>';
      for (const channel of channels) { const option = document.createElement('option'); option.value = String(channel.id); option.textContent = channel.title; if (channel.title === item.channel) option.selected = true; select.append(option); }
      row.append(checkbox, detail, select); list.append(row);
    }
  }
  document.querySelector('#bulk-add')!.addEventListener('click', async () => {
    const selected = [...list.querySelectorAll<HTMLInputElement>('input[type=checkbox]:checked')].map((checkbox) => {
      const index = Number(checkbox.dataset.feedIndex); const select = list.querySelector<HTMLSelectElement>(`select[data-category="${index}"]`)!;
      return { url: found[index].url, category_id: select.value ? Number(select.value) : null };
    });
    if (!selected.length) { notify('追加するフィードを選択してください'); return; }
    try { const result = await jsonPost<{ added: number }>('/feeds/bulk', { feeds: selected }); status.textContent = `${result.added}件を登録しました。Minifluxが定期巡回します。`; await refreshChannels(); await refreshFeedFilter(); notify(`${result.added}件のフィードを登録しました`); }
    catch (error) { notify((error as Error).message); }
  });
  document.querySelector('#new-channel')!.addEventListener('click', async () => {
    const title = prompt('新しいチャンネル名'); if (!title?.trim()) return;
    try { await jsonPost('/categories', { title }); await refreshChannels(); notify(`チャンネル「${title}」を作りました`); }
    catch (error) { notify((error as Error).message); }
  });
  document.querySelector('#export-opml')!.addEventListener('click', () => { window.location.href = '/api/opml'; });
  document.querySelector('#import-opml')!.addEventListener('change', async (event) => {
    const file = (event.target as HTMLInputElement).files?.[0]; if (!file) return;
    try { await api('/opml', { method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: await file.text() }); await refreshChannels(); notify('OPMLを読み込みました'); }
    catch (error) { notify((error as Error).message); }
  });
}

function setupSubscriptions() {
  const panel = document.querySelector<HTMLElement>('#subscriptions')!;
  const list = document.querySelector<HTMLElement>('#subscription-list')!;
  const status = document.querySelector<HTMLElement>('#subscription-status')!;
  const categorySelect = document.querySelector<HTMLSelectElement>('#subscription-category')!;
  const candidateSelect = document.querySelector<HTMLSelectElement>('#subscription-candidate')!;
  const urlInput = document.querySelector<HTMLInputElement>('#subscription-url')!;
  let detectedFor = '';
  let detectedFeeds: { url: string; title: string }[] = [];
  const updateCategories = () => {
    categorySelect.replaceChildren(new Option('チャンネルなし', ''));
    for (const channel of channels) categorySelect.append(new Option(channel.title, String(channel.id)));
  };
  const render = (feeds: FeedSubscription[]) => {
    list.replaceChildren();
    for (const feed of feeds) {
      const row = document.createElement('div'); row.className = 'subscription-row';
      const detail = document.createElement('span');
      const title = document.createElement('strong'); title.textContent = feed.title;
      const errorState = feed.parsingErrorCount ? ` · 最終取得失敗 ${feed.parsingErrorCount}回` : '';
      const url = document.createElement('small'); url.textContent = `${feed.disabled ? '停止中' : '巡回中'} · ${feed.feedUrl}${errorState}`;
      detail.append(title, url);
      const category = document.createElement('select'); category.setAttribute('aria-label', `チャンネル: ${feed.title}`);
      category.append(new Option('チャンネルなし', ''));
      for (const channel of channels) category.append(new Option(channel.title, String(channel.id), false, feed.category?.id === channel.id));
      category.disabled = feed.disabled;
      category.addEventListener('change', async () => {
        const categoryId = Number(category.value); if (!categoryId) return;
        category.disabled = true;
        try {
          const updated = await setFeedCategory(feed.id, categoryId);
          render(feeds.map((item) => item.id === feed.id ? updated : item));
          status.textContent = `${feed.title}を「${updated.category?.title || 'チャンネルなし'}」に移動しました。`;
        } catch (error) { status.textContent = (error as Error).message; category.disabled = false; }
      });
      const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = feed.disabled ? '再開' : '購読停止'; toggle.setAttribute('aria-label', `${feed.disabled ? '再開' : '購読停止'}: ${feed.title}`);
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try { const updated = await setFeedDisabled(feed.id, !feed.disabled); render(feeds.map((item) => item.id === feed.id ? updated : item)); status.textContent = updated.disabled ? '購読を停止しました。取得済みの記事は保持しています。' : '購読を再開しました。'; }
        catch (error) { status.textContent = (error as Error).message; toggle.disabled = false; }
      });
      const actions = document.createElement('div'); actions.className = 'subscription-actions';
      const refresh = document.createElement('button'); refresh.type = 'button'; refresh.textContent = '今すぐ更新'; refresh.disabled = feed.disabled;
      refresh.setAttribute('aria-label', `更新を再試行: ${feed.title}`);
      refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        try { await refreshFeed(feed.id); status.textContent = `${feed.title}の更新を依頼しました。数分後に再読み込みしてください。`; }
        catch (error) { status.textContent = (error as Error).message; }
        finally { refresh.disabled = feed.disabled; }
      });
      actions.append(category, refresh, toggle); row.append(detail, actions); list.append(row);
    }
    status.textContent = `${feeds.length}件（巡回中 ${feeds.filter((feed) => !feed.disabled).length}件 / 停止中 ${feeds.filter((feed) => feed.disabled).length}件）`;
  };
  document.querySelector('#open-subscriptions')!.addEventListener('click', async () => {
    panel.hidden = false; updateCategories(); status.textContent = '購読先を読み込み中…';
    try { render(await listFeeds()); } catch (error) { status.textContent = (error as Error).message; }
  });
  document.querySelector('#close-subscriptions')!.addEventListener('click', () => { panel.hidden = true; });
  urlInput.addEventListener('input', () => { detectedFor = ''; detectedFeeds = []; candidateSelect.hidden = true; });
  document.querySelector<HTMLFormElement>('#subscription-form')!.addEventListener('submit', async (event) => {
    event.preventDefault(); const form = event.currentTarget as HTMLFormElement; const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    submit.disabled = true; status.textContent = 'RSSフィードを自動検出しています…';
    try {
      const sourceUrl = urlInput.value.trim(); let feedUrl = sourceUrl;
      if (detectedFor === sourceUrl && detectedFeeds.length > 1) feedUrl = detectedFeeds[Number(candidateSelect.value)]?.url || sourceUrl;
      else {
        try { detectedFeeds = (await jsonPost<{ feeds: { url: string; title: string }[] }>('/discover', { url: sourceUrl })).feeds || []; }
        catch { detectedFeeds = []; }
        detectedFor = sourceUrl;
        if (detectedFeeds.length > 1) {
          candidateSelect.replaceChildren(...detectedFeeds.map((feed, index) => new Option(feed.title || feed.url, String(index))));
          candidateSelect.hidden = false; status.textContent = `${detectedFeeds.length}件の候補を検出しました。購読するフィードを選んでください。`; return;
        }
        if (detectedFeeds.length === 1) feedUrl = detectedFeeds[0].url;
      }
      await addFeed(feedUrl, categorySelect.value ? Number(categorySelect.value) : null);
      urlInput.value = ''; detectedFor = ''; detectedFeeds = []; candidateSelect.hidden = true;
      render(await listFeeds()); await refreshChannels(); await refreshFeedFilter(); notify('フィードを購読しました');
    } catch (error) { status.textContent = (error as Error).message; }
    finally { submit.disabled = false; }
  });
}

const saved = localStorage.getItem('bfeed-playground-settings');
if (saved) { try { const candidate = JSON.parse(saved) as Partial<Settings>; if (candidate && typeof candidate === 'object') Object.assign(settings, defaults, candidate); } catch { localStorage.removeItem('bfeed-playground-settings'); } }
settings.cameraDistance = Number.isFinite(settings.cameraDistance) ? Math.max(6, Math.min(80, settings.cameraDistance)) : defaults.cameraDistance;
settings.fpsCap = ([10, 15, 30, 60].includes(settings.fpsCap) ? settings.fpsCap : 30) as Settings['fpsCap'];
settings.renderScale = Number.isFinite(settings.renderScale) ? Math.max(.35, Math.min(1, settings.renderScale)) : defaults.renderScale;
const requestedCount = Number(new URLSearchParams(location.search).get('count'));
if (Number.isFinite(requestedCount) && requestedCount >= 20 && requestedCount <= 500) settings.count = requestedCount;
applyBackground(); updateCamera(); resetAtlas([]); createMesh(); buildRings(); resize(); wakeRenderer(); window.addEventListener('resize', () => { resize(); wakeRenderer(); });
new ResizeObserver(() => { resize(); wakeRenderer(); }).observe(focusCard);
window.addEventListener('resize', layoutDetailWindows);
document.querySelector<HTMLSelectElement>('#entry-status')!.value = activeEntryStatus;
document.querySelector<HTMLSelectElement>('#feed-filter')!.value = activeFeedId === null ? '' : String(activeFeedId);
document.querySelector<HTMLSelectElement>('#media-filter')!.value = activeMediaKind;
if (viewMode === 'list') setViewMode('list');
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (rafId) cancelAnimationFrame(rafId); rafId = 0; lastRenderTime = 0;
    for (const controller of thumbnailControllers) controller.abort();
  } else {
    visibilityWaiters.splice(0).forEach((resolve) => resolve());
    if (viewMode === 'orbit') { clock.getDelta(); fpsCount = 0; fpsTime = performance.now(); lastRenderTime = 0; wakeRenderer(); }
  }
});
window.addEventListener('blur', () => { lastRenderTime = 0; if (rafId) cancelAnimationFrame(rafId); rafId = 0; });
window.addEventListener('focus', () => { lastRenderTime = 0; wakeRenderer(); });
function showGalaxy(open = !galaxyMap) {
  if (viewMode === 'list') setViewMode('orbit');
  approaching = undefined;
  const wasOpen = galaxyMap;
  galaxyMap = open;
  host.closest('main')!.classList.toggle('galaxy-map', galaxyMap);
  if (galaxyMap) {
    tileRequestId++;
    for (const controller of thumbnailControllers) controller.abort();
    for (const entry of thumbnailImages.values()) {
      entry.evicted = true;
      disposeThumbnailEntry(entry);
    }
    thumbnailImages.clear();
    atlas.dispose();
    if (mesh) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      disposeMaterial(mesh.material);
      mesh.dispose();
    }
    const systems = galaxyLayout.systems;
    const minX = Math.min(...systems.map(({ x }) => x));
    const maxX = Math.max(...systems.map(({ x }) => x));
    const minY = Math.min(...systems.map(({ y }) => y));
    const maxY = Math.max(...systems.map(({ y }) => y));
    const aspect = host.clientWidth / Math.max(1, host.clientHeight);
    const systemSize = Math.max(...systems.map((system) => Math.min(2.62, (1.18 + .13 * Math.log1p(metrics.get(system.id)?.total ?? 0) + .08 * Math.log1p(system.feedIds.length) + .07 * Math.log1p(metrics.get(system.id)?.fresh ?? 0)) * 1.28)));
    const margin = 1.6 + systemSize * 3.25;
    const halfFov = Math.tan(THREE.MathUtils.degToRad(galaxy.camera.fov / 2));
    Object.assign(galaxy.target, { x: (minX + maxX) / 2, y: (minY + maxY) / 2,
      distance: THREE.MathUtils.clamp(Math.max(((maxX - minX) / 2 + margin) / (aspect * halfFov), ((maxY - minY) / 2 + margin) / halfFov) * 1.08, 18, 12000) });
    galaxyDestination.value = '';
  }
  if (wasOpen && !galaxyMap) {
    createMesh();
    resetAtlas(items);
  }
  galaxyDestination.hidden = !galaxyMap;
  galaxyManage.hidden = !galaxyMap;
  galaxyLocation.textContent = galaxyMap ? '銀河全体' : '従来の惑星系';
  galaxyToggle.textContent = galaxyMap ? '従来の惑星系' : '銀河全体';
  updateMinimap();
  resize();
  wakeRenderer();
}

function enterSystem(system: PlanetarySystem, record = true, observation?: Observation) {
  currentSystem = system;
  orbitPan.fromArray(observation?.pan ?? [0, 0, 0]);
  orbitPanTarget.copy(orbitPan);
  showGalaxy(false);
  if (system.id !== 'classic' && !observation && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cameraDistance = Math.max(cameraDistance, settings.cameraDistance * 1.4);
    placeCamera();
    renderer.domElement.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
  }
  galaxyLocation.textContent = system.name;
  const useCategory = galaxyLayout.revision === 0 && system.categoryId !== undefined;
  activeCategory = observation?.category ?? (useCategory ? system.categoryId! : null);
  activeSystemId = system.id === 'classic' || useCategory ? undefined : system.id;
  if (observation || system.id !== 'classic') activeFeedId = observation?.feedId ?? null;
  document.querySelector<HTMLSelectElement>('#feed-filter')!.value = activeFeedId === null ? '' : String(activeFeedId);
  drawChannels();
  void loadEntries(true);
  if (record) recordLocation();
}

function approachSystem(system: PlanetarySystem) {
  approaching = system;
  galaxy.setCurrent(system.id);
  Object.assign(galaxy.target, { x: system.x, y: system.y, distance: 5 });
  wakeRenderer();
}

galaxyToggle.addEventListener('click', () => {
  if (galaxyMap) enterSystem(classicSystem);
  else { showGalaxy(); recordLocation(); }
});
galaxyDestination.addEventListener('change', () => {
  const system = galaxyLayout.systems.find((entry) => entry.id === galaxyDestination.value);
  if (system) approachSystem(system);
});
function drawGalaxy() {
  const previousValue = galaxyDestination.value;
  galaxy.setSystems(galaxyLayout.systems, metrics, showRoutes);
  galaxy.setCurrent(currentSystem.id === 'classic' ? undefined : currentSystem.id);
  const groups = new Map<string, HTMLOptGroupElement>();
  galaxyDestination.replaceChildren(new Option('惑星系を選択', ''));
  for (const system of galaxyLayout.systems) {
    const option = new Option(system.name, system.id);
    if (!system.constellation) { galaxyDestination.append(option); continue; }
    let group = groups.get(system.constellation);
    if (!group) {
      group = document.createElement('optgroup');
      group.label = system.constellation;
      groups.set(system.constellation, group);
      galaxyDestination.append(group);
    }
    group.append(option);
  }
  galaxyDestination.value = previousValue;
  updateMinimap();
  wakeRenderer();
}

const routesToggle = document.querySelector<HTMLButtonElement>('#galaxy-routes')!;
routesToggle.setAttribute('aria-pressed', String(showRoutes));
routesToggle.addEventListener('click', () => {
  showRoutes = !showRoutes;
  localStorage.setItem('bfeed-galaxy-routes', showRoutes ? 'on' : 'off');
  drawGalaxy();
});

async function refreshGalaxyCounters() {
  try {
    galaxyCounters = await api<typeof galaxyCounters>('/galaxy/counters');
    for (const system of galaxyLayout.systems) {
      const allFeeds = Object.keys(galaxyCounters.unreads).concat(Object.keys(galaxyCounters.reads));
      const feeds = system.id === 'classic' ? allFeeds : system.id === 'unclassified'
        ? allFeeds.filter((id) => !galaxyLayout.systems.some((other) => other.feedIds.includes(Number(id))))
        : system.feedIds.map(String);
      const unique = [...new Set(feeds)];
      const unread = unique.reduce((sum, id) => sum + (galaxyCounters.unreads[id] ?? 0), 0);
      const read = unique.reduce((sum, id) => sum + (galaxyCounters.reads[id] ?? 0), 0);
      const total = unread + read;
      const previous = metrics.get(system.id);
      metrics.set(system.id, { total, unread, fresh: previous ? Math.max(0, total - previous.total) : 0 });
    }
    if (galaxyMap) drawGalaxy();
  } catch { /* retain the previous counts when Miniflux is unavailable */ }
}

async function refreshVisibleEntries() {
  if (galaxyMap || loading || currentSearch || getPeriod() || !items.length) return;
  const previousItems = items;
  const system = currentSystem;
  try {
    const page = await listEntries(activeCategory, '', 0, Math.min(50, settings.count), activeEntryStatus, activeFeedId, activeSystemId);
    if (items !== previousItems || system !== currentSystem || galaxyMap || loading) return;
    const ids = new Set(items.map(({ id }) => id));
    const added = page.items.filter(({ id }) => !ids.has(id));
    if (!added.length || page.items.every(({ id }) => id !== items[0].id) && page.total <= totalItems) return;
    const focusedId = items[focusIndex]?.id;
    const newOrbiters = added.map((item, index) => {
      const seed = Array.from(item.id).reduce((hash, char) => Math.imul(hash, 31) + char.charCodeAt(0), settings.seed);
      const random = randomGenerator(seed);
      return { ...toOrbiter(item, index), phase: random() * Math.PI * 2, orbit: Math.floor(random() * orbitCount()),
        height: (random() - .5) * .6, drift: 1 + random() * 6, spin: (random() - .5) * .8 };
    });
    items = [...newOrbiters, ...items].slice(0, settings.count);
    totalItems = page.total;
    offset = Math.min(items.length, totalItems);
    hasMore = offset < totalItems;
    setHovered(-1);
    rebuild({ data: false, tilesFrom: 0 });
    focusIndex = -1;
    setFocus(Math.max(0, items.findIndex(({ id }) => id === focusedId)));
    renderEntriesList();
    notify(`新着 ${added.length} 件`);
  } catch { /* background updates retry on the next interval */ }
}

const driftButton = document.querySelector<HTMLButtonElement>('#galaxy-drift')!;
let driftTimer = 0;
let driftIndex = 0;
function stopDrift() {
  if (!driftTimer) return;
  window.clearInterval(driftTimer);
  driftTimer = 0;
  driftButton.setAttribute('aria-pressed', 'false');
  driftButton.textContent = '漂流';
}
function drift() {
  if (document.hidden || !document.hasFocus()) { stopDrift(); return; }
  if (galaxyMap) {
    const systems = galaxyLayout.systems;
    const system = systems[driftIndex++ % systems.length];
    Object.assign(galaxy.target, { x: system.x, y: system.y, distance: 36 });
  } else {
    dragAngle += .28;
    setFocus(driftIndex++ % Math.max(1, items.length));
  }
  wakeRenderer();
}
driftButton.addEventListener('click', () => {
  if (driftTimer) { stopDrift(); return; }
  driftTimer = window.setInterval(drift, 3600);
  driftButton.setAttribute('aria-pressed', 'true');
  driftButton.textContent = '漂流を停止';
  drift();
});
for (const type of ['pointerdown', 'wheel', 'keydown']) {
  document.addEventListener(type, (event) => {
    if (event.target !== driftButton) stopDrift();
  }, { capture: true, passive: true });
}
window.addEventListener('blur', stopDrift);

function updateMinimap() {
  minimap.hidden = !showMinimap || !galaxyMap;
  if (minimap.hidden) return;
  const systems = galaxyLayout.systems;
  const minX = Math.min(...systems.map(({ x }) => x));
  const minY = Math.min(...systems.map(({ y }) => y));
  const width = Math.max(1, Math.max(...systems.map(({ x }) => x)) - minX);
  const height = Math.max(1, Math.max(...systems.map(({ y }) => y)) - minY);
  minimap.replaceChildren(...systems.map((system) => {
    const marker = document.createElement('button');
    marker.type = 'button';
    const count = metrics.get(system.id);
    marker.title = count ? `${system.name} · 未読 ${count.unread} / 全 ${count.total}` : system.name;
    marker.setAttribute('aria-label', system.name + 'へ移動');
    marker.setAttribute('aria-current', String(system.id === currentSystem.id));
    marker.style.left = `${8 + (system.x - minX) / width * 84}%`;
    marker.style.top = `${92 - (system.y - minY) / height * 84}%`;
    marker.style.backgroundColor = system.color;
    marker.addEventListener('click', () => approachSystem(system));
    return marker;
  }));
}

const minimapToggle = document.querySelector<HTMLButtonElement>('#galaxy-map-toggle')!;
minimapToggle.setAttribute('aria-pressed', String(showMinimap));
minimapToggle.addEventListener('click', () => {
  showMinimap = !showMinimap;
  localStorage.setItem('bfeed-galaxy-minimap', showMinimap ? 'on' : 'off');
  minimapToggle.setAttribute('aria-pressed', String(showMinimap));
  updateMinimap();
});

function snapshot(): Observation {
  return { systemId: galaxyMap ? null : currentSystem.id, map: { ...galaxy.target },
    zoom: settings.cameraDistance, angle: dragAngle, pan: orbitPanTarget.toArray(), search: currentSearch, status: activeEntryStatus,
    period: timeFilter.value, year: yearFilter.value, media: activeMediaKind, feedId: activeFeedId, category: activeCategory };
}

function updateHistoryButtons() {
  back.disabled = historyIndex <= 0;
  forward.disabled = historyIndex >= history.length - 1;
}

function recordLocation() {
  const observation = snapshot();
  history.splice(historyIndex + 1, history.length, observation);
  if (history.length > 100) history.shift();
  historyIndex = history.length - 1;
  localStorage.setItem('bfeed-galaxy-location', JSON.stringify(observation));
  updateHistoryButtons();
}

function rememberLocation() {
  localStorage.setItem('bfeed-galaxy-location', JSON.stringify(snapshot()));
}

function restoreLocation(observation: Observation) {
  settings.cameraDistance = observation.zoom;
  dragAngle = observation.angle;
  currentSearch = observation.search;
  activeEntryStatus = observation.status;
  timeFilter.value = observation.period ?? '';
  yearFilter.value = observation.year ?? '';
  yearFilter.hidden = timeFilter.value !== 'year';
  activeMediaKind = observation.media ?? activeMediaKind;
  document.querySelector<HTMLSelectElement>('#media-filter')!.value = activeMediaKind;
  document.querySelector<HTMLInputElement>('#search')!.value = currentSearch;
  document.querySelector<HTMLSelectElement>('#entry-status')!.value = activeEntryStatus;
  updateCamera();
  pane.refresh();
  if (observation.systemId === null) showGalaxy(true);
  else {
    enterSystem(galaxyLayout.systems.find((system) => system.id === observation.systemId) ?? classicSystem, false, observation);
  }
  Object.assign(galaxy.target, observation.map);
  localStorage.setItem('bfeed-galaxy-location', JSON.stringify(observation));
}

for (const [button, direction] of [[back, -1], [forward, 1]] as const) {
  button.addEventListener('click', () => {
    history[historyIndex] = snapshot();
    historyIndex += direction;
    restoreLocation(history[historyIndex]);
    updateHistoryButtons();
  });
}

let points: Observation[] = [];
try { points = JSON.parse(localStorage.getItem('bfeed-galaxy-points') ?? '[]'); } catch { /* use an empty list */ }
function drawPoints() {
  pointList.replaceChildren(new Option('観測地点', ''), ...points.map((point, index) => new Option(
    `${index + 1} · ${galaxyLayout.systems.find(({ id }) => id === point.systemId)?.name ?? '銀河全体'}`, String(index),
  )));
}
document.querySelector('#galaxy-save-point')!.addEventListener('click', () => {
  points.push(snapshot());
  localStorage.setItem('bfeed-galaxy-points', JSON.stringify(points));
  drawPoints();
  notify('観測地点を保存しました');
});
pointList.addEventListener('change', () => {
  if (pointList.value === '') return;
  restoreLocation(points[Number(pointList.value)]);
  recordLocation();
});

async function saveGalaxyLayout(systems: PlanetarySystem[]) {
  galaxyLayout = await api<GalaxyLayout>('/galaxy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: galaxyLayout.revision, systems }),
  });
  drawGalaxy();
}
setupGalaxyEditor(() => galaxyLayout.systems, listFeeds, saveGalaxyLayout, galaxyManage);
document.querySelector<HTMLButtonElement>('#galaxy-import-categories')!.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const status = document.querySelector('#galaxy-editor-status')!;
  button.disabled = true;
  try {
    const candidates = systemsFromCategories(await listFeeds());
    const systems = [...galaxyLayout.systems, ...candidates.filter((candidate) =>
      !galaxyLayout.systems.some((system) => system.id === candidate.id || system.categoryId === candidate.categoryId))];
    if (systems.length === galaxyLayout.systems.length) {
      status.textContent = '追加するカテゴリはありません。';
      return;
    }
    await saveGalaxyLayout(systems);
    document.querySelector<HTMLDialogElement>('#galaxy-editor')!.close();
    notify('Minifluxのカテゴリから惑星系を追加しました');
  } catch (error) { status.textContent = (error as Error).message; }
  finally { button.disabled = false; }
});

function systemsFromCategories(feeds: FeedSubscription[]) {
  return channels.map((channel) => {
    const angle = channel.id * 2.399963;
    const radius = Math.min(990, 9 * Math.sqrt(channel.id));
    return { id: String(channel.id), categoryId: channel.id, name: channel.title,
      x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, color: colors[channel.id % colors.length],
      feedIds: feeds.filter((feed) => feed.category?.id === channel.id).map((feed) => feed.id), orbitCount: 5 };
  });
}
renderer.domElement.addEventListener('pointerdown', (event) => { dragging = true; dragMoved = false; pointerX = event.clientX; pointerTime = performance.now(); dragVelocity = 0; renderer.domElement.setPointerCapture(event.pointerId); renderer.domElement.style.cursor = 'grabbing'; });
let pointerDownX = 0;
renderer.domElement.addEventListener('pointerdown', (event) => { pointerDownX = event.clientX; }, { capture: true });
renderer.domElement.addEventListener('pointermove', (event) => {
  if (galaxyMap) {
    if (dragging) {
      galaxy.setHovered(undefined);
      if (Math.abs(event.clientX - pointerDownX) > 5 || Math.abs(event.movementY) > 5) dragMoved = true;
      if (dragMoved) {
        approaching = undefined;
        galaxy.pan(event.clientX - pointerX, event.movementY, canvasBounds.height);
        pointerX = event.clientX;
        wakeRenderer();
      }
    } else {
      const picked = galaxy.pick(event.clientX, event.clientY, canvasBounds);
      if (galaxy.setHovered(picked?.id)) wakeRenderer();
      renderer.domElement.style.cursor = picked ? 'pointer' : 'grab';
    }
    return;
  }
  if (dragging) { const now = performance.now(); const dx = event.clientX - pointerX; const elapsed = Math.max(1, now - pointerTime); if (Math.abs(event.clientX - pointerDownX) > 5) dragMoved = true; pointerX = event.clientX; pointerTime = now; dragAngle += dx * .006; dragVelocity = dx * .006 / (elapsed / 1000); wakeRenderer(); return; }
  targetX = (event.clientX / innerWidth - .5) * 2; hoverX = event.clientX; hoverY = event.clientY; pointerOverScene = true; pendingHover = true; wakeRenderer();
});
renderer.domElement.addEventListener('pointerleave', () => { pointerOverScene = false; pendingHover = false; setHovered(-1); if (galaxy.setHovered(undefined)) wakeRenderer(); renderer.domElement.style.cursor = 'grab'; });
renderer.domElement.addEventListener('pointerup', () => { dragging = false; if (dragMoved) rememberLocation(); renderer.domElement.style.cursor = hovered >= 0 ? 'pointer' : 'grab'; });
renderer.domElement.addEventListener('pointercancel', () => { dragging = false; });
renderer.domElement.addEventListener('click', (event) => {
  if (dragMoved) { dragMoved = false; return; }
  if (galaxyMap) {
    const system = galaxy.pick(event.clientX, event.clientY, canvasBounds);
    if (system) approachSystem(system);
    return;
  }
  const index = hitTest(event.clientX, event.clientY); if (index >= 0) openMedia(index);
});
renderer.domElement.addEventListener('wheel', (event) => {
  event.preventDefault();
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? innerHeight : 1;
  const delta = Math.max(-480, Math.min(480, event.deltaY * unit));
  if (galaxyMap) {
    approaching = undefined;
    galaxy.zoom(event.clientX, event.clientY, Math.exp(delta * .0015), canvasBounds);
    if (galaxy.target.distance < 10) {
      const system = galaxy.nearest(galaxy.target.x, galaxy.target.y, 5);
      if (system) approachSystem(system);
    }
    rememberLocation();
    wakeRenderer();
    return;
  }
  if (currentSystem.id !== 'classic' && delta > 0 && settings.cameraDistance >= 38) {
    const previous = currentSystem;
    showGalaxy(true);
    galaxy.camera.position.set(previous.x, previous.y, 8);
    galaxy.camera.updateMatrixWorld();
    recordLocation();
    return;
  }
  const nextDistance = Math.max(6, Math.min(80, settings.cameraDistance * Math.exp(delta * .0015)));
  if (nextDistance === settings.cameraDistance) return;
  if (currentSystem.id !== 'classic') {
    const halfHeight = (settings.cameraDistance - nextDistance) * cameraFit * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const x = (event.clientX - canvasBounds.left) / canvasBounds.width * 2 - 1;
    const y = 1 - (event.clientY - canvasBounds.top) / canvasBounds.height * 2;
    orbitPanTarget.addScaledVector(wheelBasis.setFromMatrixColumn(camera.matrixWorld, 0), x * halfHeight * camera.aspect);
    orbitPanTarget.addScaledVector(wheelBasis.setFromMatrixColumn(camera.matrixWorld, 1), y * halfHeight);
    orbitPanTarget.clampLength(0, Math.max(12, settings.radius + orbitCount() * settings.spread));
  }
  settings.cameraDistance = nextDistance;
  pane.refresh();
  if (zoomSaveTimer) window.clearTimeout(zoomSaveTimer);
  zoomSaveTimer = window.setTimeout(() => { localStorage.setItem('bfeed-playground-settings', JSON.stringify(settings)); rememberLocation(); zoomSaveTimer = 0; }, 250);
  wakeRenderer();
}, { passive: false });
document.querySelector('#shuffle')!.addEventListener('click', () => { settings.seed = Math.floor(Math.random() * 100000); dragAngle = 0; rebuild(); notify('軌道を組み替えました'); });
document.querySelector('#random-item')!.addEventListener('click', () => void selectRandom());
document.querySelector('#focus-card')!.addEventListener('click', () => { if (focusIndex >= 0) openMedia(focusIndex); });
document.querySelector('#load-more')!.addEventListener('click', () => void loadMore());
document.querySelector('#search-form')!.addEventListener('submit', (event) => { event.preventDefault(); currentSearch = document.querySelector<HTMLInputElement>('#search')!.value.trim(); void loadEntries(true); });
document.querySelector('#clear-search')!.addEventListener('click', () => { document.querySelector<HTMLInputElement>('#search')!.value = ''; currentSearch = ''; void loadEntries(true); });
document.querySelector<HTMLSelectElement>('#entry-status')!.addEventListener('change', (event) => {
  activeEntryStatus = (event.currentTarget as HTMLSelectElement).value as EntryStatus; localStorage.setItem('bfeed-entry-status', activeEntryStatus); void loadEntries(true);
});
document.querySelector<HTMLSelectElement>('#feed-filter')!.addEventListener('change', (event) => {
  const selected = Number((event.currentTarget as HTMLSelectElement).value);
  activeFeedId = Number.isInteger(selected) && selected > 0 ? selected : null;
  if (activeFeedId === null) localStorage.removeItem('bfeed-feed-id'); else localStorage.setItem('bfeed-feed-id', String(activeFeedId));
  void loadEntries(true);
});
document.querySelector<HTMLSelectElement>('#media-filter')!.addEventListener('change', (event) => {
  activeMediaKind = (event.currentTarget as HTMLSelectElement).value as typeof activeMediaKind; localStorage.setItem('bfeed-media-kind', activeMediaKind); renderEntriesList();
});
document.querySelector<HTMLButtonElement>('#view-toggle')!.addEventListener('click', () => setViewMode(viewMode === 'orbit' ? 'list' : 'orbit'));
document.querySelector<HTMLButtonElement>('#refresh-feeds')!.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement; button.disabled = true;
  try { await refreshFeeds(); notify('Minifluxに全購読先の更新を依頼しました'); }
  catch (error) { notify((error as Error).message); }
  finally { button.disabled = false; }
});
setupDiscovery();
setupSubscriptions();
if (demoMode) {
  document.querySelector<HTMLElement>('#open-discovery')!.hidden = true;
  document.querySelector<HTMLElement>('#open-subscriptions')!.hidden = true;
  document.querySelector('#connection-status')!.textContent = 'PUBLIC · LOCAL SAMPLE';
}

pane.on('change', () => { localStorage.setItem('bfeed-playground-settings', JSON.stringify(settings)); wakeRenderer(); });
if (import.meta.env.DEV || demoMode || perfMode) window.__BFEED__ = {
  settings, getItems: () => items, setCount: async (count) => { const previousCount = mesh?.count || 0; settings.count = count; await ensureCount(count); rebuild({ data: false, positions: false, rings: false, camera: false, tilesFrom: Math.min(previousCount, count) }); renderEntriesList(); pane.refresh(); }, openMedia, closeMedia, getWindowIds: () => [...detailWindows.keys()], getSelectedIds: () => [...selectedIds], getSelectionFlag: (index) => (mesh?.geometry.getAttribute('itemSelected') as THREE.InstancedBufferAttribute | undefined)?.getX(index) ?? 0, getViewMode: () => viewMode, getCardWorldQuaternion: (index) => { if (!mesh || index < 0 || index >= mesh.count) return null; const matrix = new THREE.Matrix4(); mesh.getMatrixAt(index, matrix); mesh.updateMatrixWorld(true); matrix.premultiply(mesh.matrixWorld); return new THREE.Quaternion().setFromRotationMatrix(matrix).toArray(); }, getDrawCalls: () => renderer.info.render.calls, getFrameCount: () => framesRendered, getFrameStats: () => { const values = Array.from(frameIntervalSamples.subarray(0, frameIntervalCount)).sort((a, b) => a - b); return { samples: values.length, medianMs: values.length ? values[Math.floor((values.length - 1) / 2)] : 0, p95Ms: values.length ? values[Math.min(values.length - 1, Math.ceil(values.length * .95) - 1)] : 0 }; }, getRendererMemory: () => ({ geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures }),
  getOrbitState: () => ({ x: orbitGroup.rotation.x, y: orbitGroup.rotation.y, cameraX: camera.position.x, cameraY: camera.position.y, cameraZ: camera.position.z }),
  getGalaxyStats: () => galaxy.getRenderStats(),
  getItemScreenPoint: (index) => {
    if (!mesh || index < 0 || index >= mesh.count) return null;
    const point = projectItem(index); return point ? { x: point.centerX, y: point.centerY } : null;
  },
  getItemBounds: (index) => { if (!mesh || index < 0 || index >= mesh.count) return null; const bounds = projectItem(index); return bounds ? { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom } : null; },
};

async function init() {
  let feeds: FeedSubscription[] = [];
  let lastLocation: Observation | null = null;
  try { lastLocation = JSON.parse(localStorage.getItem('bfeed-galaxy-location') ?? 'null'); } catch { /* use the initial orbit */ }
  try {
    await refreshChannels();
    feeds = await refreshFeedFilter();
    const result = await api<{ connected: boolean; username: string }>('/status');
    if (!demoMode) document.querySelector('#connection-status')!.textContent = `MINIFLUX · ${result.username}`;
    if (!lastLocation || viewMode === 'list') await loadEntries(true);
  }
  catch (error) { document.querySelector('#connection-status')!.textContent = 'MINIFLUX · OFFLINE'; document.querySelector<HTMLElement>('#scene-loading')!.hidden = false; document.querySelector<HTMLElement>('#scene-loading')!.textContent = 'Minifluxに接続できません。Docker ComposeとAPIキーを確認してください。'; notify((error as Error).message); }
  try {
    const savedGalaxy = await api<GalaxyLayout>('/galaxy');
    if (savedGalaxy.revision > 0) {
      galaxyLayout = { ...savedGalaxy, systems: [classicSystem, unclassifiedSystem, ...savedGalaxy.systems.filter(({ id }) => id !== 'classic' && id !== 'unclassified')] };
    } else {
      galaxyLayout.systems = [classicSystem, unclassifiedSystem, ...systemsFromCategories(feeds)];
    }
    drawGalaxy();
  } catch {
    drawGalaxy();
  }
  drawPoints();
  if (lastLocation && viewMode === 'orbit') {
    try { restoreLocation(lastLocation); } catch { await loadEntries(true); }
  }
  recordLocation();
  galaxyToggle.disabled = false;
  void refreshGalaxyCounters();
  if (!demoMode) window.setInterval(() => {
    if (document.hidden || !document.hasFocus()) return;
    void refreshGalaxyCounters();
    void refreshVisibleEntries();
  }, 60000);
}

void init();
