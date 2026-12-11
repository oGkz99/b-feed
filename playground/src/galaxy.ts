import * as THREE from 'three';

export type PlanetarySystem = {
  id: string;
  name: string;
  x: number;
  y: number;
  color: string;
  feedIds: number[];
  orbitCount: number;
  constellation?: string;
  categoryId?: number;
};

export type GalaxyLayout = { revision: number; systems: PlanetarySystem[] };
export type GalaxyPosition = { x: number; y: number; distance: number };
type Metrics = { total: number; unread: number; fresh: number };
type Body = { system: number; type: number; orbit: number; phase: number; speed: number; tilt: number; size: number; color: THREE.Color };
type WorldNode = { x: number; y: number; size: number; platform: number; phase: number; bodies: Body[]; metric: Metrics };

const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const pointer = new THREE.Vector2();
const position = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const euler = new THREE.Euler();
const light = new THREE.DirectionalLight('#ffffff', 2.1);

function seeded(seed: string) {
  let state = 2166136261;
  for (let index = 0; index < seed.length; index++) state = Math.imul(state ^ seed.charCodeAt(index), 16777619);
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function makeLineGeometry(lines: { positions: number[]; colors: number[] }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(lines.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(lines.colors, 3));
  return geometry;
}

export class GalaxyView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, .1, 16000);
  readonly target: GalaxyPosition = { x: 0, y: 0, distance: 135 };
  private readonly ray = new THREE.Raycaster();
  private readonly intersection = new THREE.Vector3();
  private readonly labels = new Map<string, HTMLElement>();
  private readonly nodes: WorldNode[] = [];
  private readonly planets: THREE.InstancedMesh[] = [];
  private readonly platforms: THREE.InstancedMesh[] = [];
  private readonly platformBases: THREE.InstancedMesh[] = [];
  private readonly nuclei: THREE.InstancedMesh[] = [];
  private ringLines?: THREE.LineSegments;
  private ringDrawCounts: number[] = [];
  private readonly mutable = new THREE.Object3D();
  private systems: PlanetarySystem[] = [];
  private metrics = new Map<string, Metrics>();
  private starField?: THREE.Points;
  private labelRoot?: HTMLElement;
  private hoveredId?: string;
  private currentId?: string;
  private viewport = new DOMRect(0, 0, 1, 1);
  private visualTime = 0;
  private lod = 0;

  constructor(labelRoot?: HTMLElement) {
    this.labelRoot = labelRoot;
    this.camera.position.set(0, 0, this.target.distance);
    this.camera.updateMatrixWorld();
    this.scene.add(new THREE.AmbientLight('#9db3e4', 1.15));
    light.position.set(-4, 7, 12);
    this.scene.add(light);
    this.createStarField();
  }

  setLabelRoot(root: HTMLElement) {
    this.labelRoot = root;
    this.rebuildLabels();
  }

  setSystems(systems: PlanetarySystem[], metrics: Map<string, Metrics>, showRoutes: boolean) {
    this.disposeModels();
    this.systems = systems;
    this.metrics = metrics;
    this.nodes.length = 0;
    const ringLevels: { positions: number[]; colors: number[] }[] = [0, 1, 2].map(() => ({ positions: [], colors: [] }));
    const routePositions: number[] = [];
    const routeColors: number[] = [];
    const previous = new Map<string, PlanetarySystem>();

    systems.forEach((system, systemIndex) => {
      const metric = metrics.get(system.id) ?? { total: 0, unread: 0, fresh: 0 };
      const random = seeded(system.id);
      // Give each destination enough mass to read as a miniature planetary system
      // at the galaxy overview scale, rather than a tiny marker.
      const size = Math.min(2.62, (1.18 + .13 * Math.log1p(metric.total) + .08 * Math.log1p(system.feedIds.length) + .07 * Math.log1p(metric.fresh)) * 1.28);
      const bodies: Body[] = [];
      const count = THREE.MathUtils.clamp(Math.round(2 + Math.max(0, system.orbitCount - 2) * .65), 2, 6);
      const color = new THREE.Color(system.color);
      const platform = Math.floor(random() * 3);
      const phase = random() * Math.PI * 2;
      for (let index = 0; index < Math.max(1, Math.min(7, system.orbitCount)); index++) {
        const level = index === 0 ? 0 : index <= 2 ? 1 : 2;
        addOrbit(ringLevels[level], system, color, size, index, random);
      }
      for (let index = 0; index < count; index++) {
        const tint = color.clone().lerp(new THREE.Color(['#fff0b5', '#81d8e6', '#ee9fc4', '#b7e58b', '#b8b1ff'][Math.floor(random() * 5)]), .34 + random() * .27);
        bodies.push({ system: systemIndex, type: Math.floor(random() * 3), orbit: size * (1.02 + index * .45) * (1 + random() * .13), phase: random() * Math.PI * 2, speed: .16 + random() * .27, tilt: (random() - .5) * 1.4, size: size * (.24 + random() * .12), color: tint });
      }
      this.nodes.push({ x: system.x, y: system.y, size, platform, phase, bodies, metric });

      const routeKeys = system.feedIds.map((id) => `feed:${id}`);
      if (system.constellation) routeKeys.push(`constellation:${system.constellation}`);
      const linked = new Set(routeKeys.map((key) => previous.get(key)).filter((other) => other !== undefined));
      for (const other of linked) {
        routePositions.push(other.x, other.y, -.05, system.x, system.y, -.05);
        const tint = new THREE.Color(system.color).lerp(new THREE.Color(other.color), .5).multiplyScalar(.56);
        routeColors.push(tint.r, tint.g, tint.b, tint.r, tint.g, tint.b);
      }
      for (const key of routeKeys) previous.set(key, system);
    });

    this.createInstancedModels();
    const allPositions: number[] = []; const allColors: number[] = [];
    this.ringDrawCounts = [];
    for (const [index, ringLevel] of ringLevels.entries()) {
      appendArray(allPositions, ringLevel.positions); appendArray(allColors, ringLevel.colors);
      if (index === 0 && showRoutes && routePositions.length) {
        appendArray(allPositions, routePositions); appendArray(allColors, routeColors);
      }
      this.ringDrawCounts.push(allPositions.length / 3);
    }
    if (allPositions.length) {
      this.ringLines = new THREE.LineSegments(makeLineGeometry({ positions: allPositions, colors: allColors }), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .42, depthWrite: false }));
      this.ringLines.renderOrder = -1;
      this.scene.add(this.ringLines);
    }
    this.rebuildLabels();
    this.updateVisuals(0);
  }

  resize(aspect: number, viewport?: DOMRect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    if (viewport) this.viewport = viewport;
    this.positionLabels();
  }

  pan(dx: number, dy: number, height: number) {
    const unit = this.target.distance * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / height;
    this.target.x -= dx * unit;
    this.target.y += dy * unit;
  }

  zoom(clientX: number, clientY: number, factor: number, bounds: DOMRect) {
    const distance = THREE.MathUtils.clamp(this.target.distance * factor, 4, 12000);
    const ratio = distance / this.target.distance;
    const scale = this.target.distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const dx = ((clientX - bounds.left) / bounds.width * 2 - 1) * scale * this.camera.aspect;
    const dy = (1 - (clientY - bounds.top) / bounds.height * 2) * scale;
    this.target.x += dx * (1 - ratio);
    this.target.y += dy * (1 - ratio);
    this.target.distance = distance;
  }

  pick(clientX: number, clientY: number, bounds: DOMRect) {
    const point = this.worldPoint(clientX, clientY, bounds);
    const worldPerPixel = 2 * this.camera.position.z * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / bounds.height;
    const radius = Math.max(1.7, worldPerPixel * 22);
    return point ? this.nearest(point.x, point.y, radius) : undefined;
  }

  nearest(x: number, y: number, radius: number) {
    let nearest: PlanetarySystem | undefined;
    let squared = radius * radius;
    for (const system of this.systems) {
      const distance = (system.x - x) ** 2 + (system.y - y) ** 2;
      if (distance <= squared) {
        squared = distance;
        nearest = system;
      }
    }
    return nearest;
  }

  setHovered(id?: string) {
    if (this.hoveredId === id) return false;
    this.hoveredId = id;
    this.updateLabelsState();
    return true;
  }

  setCurrent(id?: string) {
    if (this.currentId === id) return false;
    this.currentId = id;
    this.updateLabelsState();
    return true;
  }

  get hasIdleAnimation() { return this.nodes.length > 0; }

  getRenderStats() {
    return {
      cameraZ: this.camera.position.z,
      systems: this.systems.length,
      nuclei: this.nuclei.reduce((sum, mesh) => sum + mesh.count, 0),
      platforms: this.platforms.reduce((sum, mesh) => sum + mesh.count, 0),
      platformBases: this.platformBases.reduce((sum, mesh) => sum + mesh.count, 0),
      planets: this.planets.reduce((sum, mesh) => sum + mesh.count, 0),
      rings: this.ringLines ? Math.min(3, this.lod + 1) : 0,
    };
  }

  step(delta: number) {
    const { position: cameraPosition } = this.camera;
    const { x, y, distance } = this.target;
    const moving = Math.max(Math.abs(x - cameraPosition.x), Math.abs(y - cameraPosition.y), Math.abs(distance - cameraPosition.z)) > .01;
    const fraction = moving ? 1 - Math.exp(-13 * delta) : 1;
    cameraPosition.x += (x - cameraPosition.x) * fraction;
    cameraPosition.y += (y - cameraPosition.y) * fraction;
    cameraPosition.z += (distance - cameraPosition.z) * fraction;
    this.camera.updateMatrixWorld();
    this.visualTime += delta;
    this.updateVisuals(delta);
    this.positionLabels();
    return moving;
  }

  private createStarField() {
    const random = seeded('bfeed-galaxy-starfield');
    const points: number[] = [];
    const colors: number[] = [];
    const palette = ['#51688f', '#687baa', '#71879e', '#405b7e'];
    for (let index = 0; index < 420; index++) {
      const angle = random() * Math.PI * 2;
      const radius = 200 + random() * 10000;
      points.push(Math.cos(angle) * radius, Math.sin(angle) * radius, -18 - random() * 500);
      const color = new THREE.Color(palette[Math.floor(random() * palette.length)]).multiplyScalar(.46 + random() * .4);
      colors.push(color.r, color.g, color.b);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    this.starField = new THREE.Points(geometry, new THREE.PointsMaterial({ size: 1.15, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: .52, depthWrite: false }));
    this.starField.renderOrder = -3;
    this.scene.add(this.starField);
  }

  private createInstancedModels() {
    const capacity = Math.max(1, this.systems.length);
    const material = new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true });
    const platformMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: .72, depthWrite: false, side: THREE.DoubleSide });
    const platformBaseMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: .46, depthWrite: false, side: THREE.DoubleSide });
    const starGeometries = [new THREE.IcosahedronGeometry(1, 0), new THREE.DodecahedronGeometry(1, 0), new THREE.OctahedronGeometry(1, 0)];
    const planetGeometries = [new THREE.IcosahedronGeometry(1, 0), new THREE.OctahedronGeometry(1, 0), new THREE.DodecahedronGeometry(1, 0)];
    const platformGeometries = [new THREE.IcosahedronGeometry(1, 1), new THREE.DodecahedronGeometry(1, 0), new THREE.OctahedronGeometry(1, 0)];
    for (let type = 0; type < 3; type++) {
      const nucleus = new THREE.InstancedMesh(starGeometries[type], material, capacity);
      nucleus.count = 0; nucleus.instanceMatrix.setUsage(THREE.DynamicDrawUsage); nucleus.frustumCulled = false;
      this.nuclei.push(nucleus); this.scene.add(nucleus);
      const top = new THREE.InstancedMesh(platformGeometries[type], platformMaterial, capacity);
      top.count = 0; top.instanceMatrix.setUsage(THREE.DynamicDrawUsage); top.frustumCulled = false;
      this.platforms.push(top); this.scene.add(top);
      const base = new THREE.InstancedMesh(platformGeometries[type], platformBaseMaterial, capacity);
      base.count = 0; base.instanceMatrix.setUsage(THREE.DynamicDrawUsage); base.frustumCulled = false;
      this.platformBases.push(base); this.scene.add(base);
      const planet = new THREE.InstancedMesh(planetGeometries[type], material, Math.max(1, this.systems.length * 6));
      planet.count = 0; planet.instanceMatrix.setUsage(THREE.DynamicDrawUsage); planet.frustumCulled = false;
      this.planets.push(planet); this.scene.add(planet);
    }
    this.nodes.forEach((node, index) => {
      const system = this.systems[index];
      const tint = new THREE.Color(system.color);
      const nucleus = this.nuclei[node.platform];
      nucleus.setColorAt(nucleus.count, tint.clone().lerp(new THREE.Color('#fff1bc'), .42).multiplyScalar(node.metric.unread ? 1.25 : .95)); nucleus.count++;
      const top = this.platforms[node.platform];
      top.setColorAt(top.count, tint.clone().multiplyScalar(.54 + (node.metric.unread ? .1 : 0))); top.count++;
      const base = this.platformBases[node.platform];
      base.setColorAt(base.count, tint.clone().multiplyScalar(.26)); base.count++;
      node.bodies.forEach((body) => this.planets[body.type].setColorAt(this.planets[body.type].count++, body.color));
    });
    // Keep references to shared materials on the scene so all are disposed once.
    this.scene.userData.galaxyMaterials = [material, platformMaterial, platformBaseMaterial];
  }

  private updateVisuals(_delta: number) {
    const distance = this.camera.position.z;
    const nextLod = distance > 230 ? 0 : distance > 80 ? 1 : 2;
    if (nextLod !== this.lod) this.lod = nextLod;
    if (this.ringLines) this.ringLines.geometry.setDrawRange(0, this.ringDrawCounts[this.lod] ?? 0);
    for (const mesh of [...this.nuclei, ...this.platforms, ...this.platformBases, ...this.planets]) mesh.count = 0;

    const halfHeight = distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const halfWidth = halfHeight * this.camera.aspect;
    const visibleBodies = [0, 0, 0];
    const visibleSystems = new Set<string>();
    for (let systemIndex = 0; systemIndex < this.systems.length; systemIndex++) {
      const system = this.systems[systemIndex];
      const node = this.nodes[systemIndex];
      if (Math.abs(system.x - this.camera.position.x) > halfWidth + node.size * 3 || Math.abs(system.y - this.camera.position.y) > halfHeight + node.size * 3) continue;
      visibleSystems.add(system.id);
      const active = system.id === this.currentId || system.id === this.hoveredId;
      const wave = 1 + Math.sin(this.visualTime * 1.7 + node.phase) * .025;
      const focusScale = system.id === this.currentId ? 1.14 : system.id === this.hoveredId ? 1.09 : 1;
      const shape = .94 + Math.sin(node.phase * 3) * .1;
      const nucleus = this.nuclei[node.platform];
      setTransform(this.mutable, system.x, system.y, .45 + Math.sin(this.visualTime * .9 + node.phase) * .08, node.size * .64 * wave * focusScale * shape, node.size * .57 * wave * focusScale, node.size * .43, this.visualTime * .2);
      nucleus.setMatrixAt(nucleus.count, this.mutable.matrix);
      nucleus.setColorAt(nucleus.count, new THREE.Color(system.color).lerp(new THREE.Color(active ? '#aaf6ff' : '#fff0b5'), system.id === this.currentId ? .66 : active ? .54 : .24).multiplyScalar(node.metric.unread ? 1.14 : .86));
      nucleus.count++;

      const platform = this.platforms[node.platform];
      const base = this.platformBases[node.platform];
      const platformRadius = node.size * .76 * (1.12 + Math.sin(node.phase) * .12);
      setTransform(this.mutable, system.x, system.y, -1.08, platformRadius * 1.48, platformRadius * 1.14, .58, node.phase);
      base.setMatrixAt(base.count, this.mutable.matrix);
      base.setColorAt(base.count, new THREE.Color(system.color).multiplyScalar(.26));
      base.count++;
      setTransform(this.mutable, system.x, system.y, -.64, platformRadius * 1.24, platformRadius * .96, .42, node.phase);
      platform.setMatrixAt(platform.count, this.mutable.matrix);
      const platformColor = new THREE.Color(system.color).multiplyScalar(active ? .96 : .79);
      if (node.metric.unread) platformColor.lerp(new THREE.Color('#3bc6cb'), .16);
      platform.setColorAt(platform.count, platformColor); platform.count++;

      const bodyLimit = this.lod === 0 ? 0 : this.lod === 1 ? Math.min(2, node.bodies.length) : node.bodies.length;
      for (let bodyIndex = 0; bodyIndex < bodyLimit; bodyIndex++) {
        const body = node.bodies[bodyIndex];
        const angle = body.phase + this.visualTime * body.speed;
        const orbitX = Math.cos(angle) * body.orbit;
        const orbitY = Math.sin(angle) * body.orbit * Math.cos(body.tilt);
        const orbitZ = .92 + Math.sin(angle) * body.orbit * Math.sin(body.tilt) * .55;
        const radiusPulse = 1 + Math.sin(this.visualTime * 1.1 + body.phase) * .035;
        setTransform(this.mutable, system.x + orbitX, system.y + orbitY, orbitZ, body.size * radiusPulse, body.size * radiusPulse, body.size * .78 * radiusPulse, angle * .6 + node.phase);
        const planet = this.planets[body.type];
        planet.setMatrixAt(visibleBodies[body.type], this.mutable.matrix);
        planet.setColorAt(visibleBodies[body.type], body.color);
        visibleBodies[body.type]++;
      }
      if (system.id === this.currentId || system.id === this.hoveredId || distance < 115) {
        const label = this.labels.get(system.id);
        if (label) {
          label.classList.toggle('is-current', system.id === this.currentId);
          label.classList.toggle('is-hovered', system.id === this.hoveredId);
          label.style.display = 'block';
          const unread = node.metric.unread;
          label.classList.toggle('has-unread', unread > 0);
        }
      }
    }
    for (const mesh of [...this.nuclei, ...this.platforms, ...this.platformBases]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.planets.forEach((mesh, index) => {
      mesh.count = visibleBodies[index];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });
    for (const [id, label] of this.labels) if (!visibleSystems.has(id)) label.style.display = 'none';
    this.positionLabels();
  }

  private rebuildLabels() {
    if (!this.labelRoot) return;
    this.labelRoot.replaceChildren();
    this.labels.clear();
    for (const [index, system] of this.systems.entries()) {
      const label = document.createElement('div');
      label.className = 'galaxy-destination';
      label.dataset.systemId = system.id;
      const mark = document.createElement('i');
      mark.setAttribute('aria-hidden', 'true');
      const copy = document.createElement('span');
      const title = document.createElement('strong'); title.textContent = system.name;
      const detail = document.createElement('small');
      const metric = this.metrics.get(system.id);
      detail.textContent = `${system.constellation || `ORBIT ${String(index + 1).padStart(2, '0')}`} · ${metric?.total ?? 0} DATA`;
      copy.append(title, detail);
      label.append(mark, copy);
      this.labelRoot.append(label);
      this.labels.set(system.id, label);
    }
    this.updateLabelsState();
  }

  private updateLabelsState() {
    for (const [id, label] of this.labels) {
      label.classList.toggle('is-current', id === this.currentId);
      label.classList.toggle('is-hovered', id === this.hoveredId);
    }
  }

  private positionLabels() {
    for (const [index, system] of this.systems.entries()) {
      const label = this.labels.get(system.id);
      if (!label) continue;
      const distance = this.camera.position.z;
      const show = distance < 440 || system.id === this.currentId || system.id === this.hoveredId;
      if (!show) { label.style.display = 'none'; continue; }
      position.set(system.x, system.y - this.nodes[index].size * .95, 0).project(this.camera);
      const x = this.viewport.left + (position.x + 1) * this.viewport.width / 2;
      const y = this.viewport.top + (1 - position.y) * this.viewport.height / 2;
      const inBounds = position.z > -1 && position.z < 1 && x > this.viewport.left - 100 && x < this.viewport.right + 100 && y > this.viewport.top - 45 && y < this.viewport.bottom + 45;
      if (inBounds) {
        label.style.left = `${x - this.viewport.left}px`;
        label.style.top = `${y - this.viewport.top}px`;
        const compact = this.camera.position.z > 72 && system.id !== this.currentId && system.id !== this.hoveredId;
        label.classList.toggle('is-compact', compact);
        label.classList.toggle('has-unread', this.nodes[index].metric.unread > 0);
        label.style.display = 'block';
      } else label.style.display = 'none';
    }
  }

  private disposeModels() {
    for (const group of [this.nuclei, this.planets, this.platforms, this.platformBases]) {
      for (const mesh of group) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
      group.length = 0;
    }
    if (this.ringLines) { this.scene.remove(this.ringLines); this.ringLines.geometry.dispose(); (this.ringLines.material as THREE.Material).dispose(); this.ringLines = undefined; }
    for (const material of this.scene.userData.galaxyMaterials ?? []) material.dispose();
    this.scene.userData.galaxyMaterials = [];
  }

  private worldPoint(x: number, y: number, bounds: DOMRect) {
    pointer.set((x - bounds.left) / bounds.width * 2 - 1, 1 - (y - bounds.top) / bounds.height * 2);
    this.ray.setFromCamera(pointer, this.camera);
    return this.ray.ray.intersectPlane(plane, this.intersection);
  }
}

function setTransform(object: THREE.Object3D, x: number, y: number, z: number, sx: number, sy: number, sz: number, rz: number) {
  object.position.set(x, y, z);
  object.scale.set(sx, sy, sz);
  euler.set(.1, .06, rz);
  rotation.setFromEuler(euler);
  object.quaternion.copy(rotation);
  object.updateMatrix();
}

function appendArray(target: number[], source: number[]) {
  for (const value of source) target.push(value);
}

function addOrbit(target: { positions: number[]; colors: number[] }, system: PlanetarySystem, color: THREE.Color, size: number, index: number, random: () => number) {
  const segments = 48;
  const radius = size * (.96 + index * .34);
  const tilt = (random() - .5) * 1.48;
  const eccentricity = .86 + random() * .12;
  const phase = random() * Math.PI * 2;
  const lineColor = color.clone().lerp(new THREE.Color('#9eb7d7'), .48).multiplyScalar(.56 - index * .035);
  for (let step = 0; step < segments; step++) {
    for (const endpoint of [step, (step + 1) % segments]) {
      const angle = endpoint / segments * Math.PI * 2 + phase;
      target.positions.push(system.x + Math.cos(angle) * radius, system.y + Math.sin(angle) * radius * eccentricity * Math.cos(tilt), .72 + Math.sin(angle) * radius * Math.sin(tilt) * .55);
      target.colors.push(lineColor.r, lineColor.g, lineColor.b);
    }
  }
}
