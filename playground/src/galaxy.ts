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

const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const pointer = new THREE.Vector2();

export class GalaxyView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, .1, 16000);
  readonly target: GalaxyPosition = { x: 0, y: 0, distance: 135 };
  private readonly ray = new THREE.Raycaster();
  private readonly intersection = new THREE.Vector3();
  private markers?: THREE.InstancedMesh;
  private routes?: THREE.LineSegments;
  private systems: PlanetarySystem[] = [];
  private readonly markerMatrix = new THREE.Matrix4();
  private readonly markerColor = new THREE.Color();
  private markerStyles: { scale: number; bright: boolean }[] = [];

  constructor() {
    this.camera.position.set(0, 0, this.target.distance);
    this.camera.updateMatrixWorld();
  }

  setSystems(systems: PlanetarySystem[], metrics: Map<string, { total: number; unread: number; fresh: number }>, showRoutes: boolean) {
    this.systems = systems;
    if (this.markers) {
      this.scene.remove(this.markers);
      this.markers.geometry.dispose();
      (this.markers.material as THREE.Material).dispose();
      this.markers.dispose();
    }
    const markers = new THREE.InstancedMesh(
      new THREE.RingGeometry(.5, 1.8, 8),
      new THREE.MeshBasicMaterial(),
      systems.length,
    );
    this.markerStyles = systems.map((system) => {
      const metric = metrics.get(system.id);
      const scale = Math.min(2.45, 1 + .12 * Math.log1p((metric?.total ?? 0) + system.feedIds.length * 8) + .06 * Math.log1p(metric?.fresh ?? 0));
      return { scale, bright: Boolean(metric?.unread) };
    });
    this.markers = markers;
    markers.frustumCulled = false;
    markers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.updateVisibleMarkers();
    this.scene.add(markers);
    if (this.routes) {
      this.scene.remove(this.routes);
      this.routes.geometry.dispose();
      (this.routes.material as THREE.Material).dispose();
      this.routes = undefined;
    }
    if (showRoutes) {
      const points: THREE.Vector3[] = [];
      const previous = new Map<string, PlanetarySystem>();
      for (const system of systems) {
        const keys = system.feedIds.map((id) => `feed:${id}`);
        if (system.constellation) keys.push(`constellation:${system.constellation}`);
        const linked = new Set(keys.map((key) => previous.get(key)).filter((other) => other !== undefined));
        for (const other of linked) points.push(new THREE.Vector3(other.x, other.y, -.1), new THREE.Vector3(system.x, system.y, -.1));
        for (const key of keys) previous.set(key, system);
      }
      this.routes = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color: '#6278b2', transparent: true, opacity: .45 }));
      this.scene.add(this.routes);
    }
  }

  resize(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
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
    const radius = Math.max(1, this.camera.position.z * 10 / bounds.height);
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

  step(delta: number) {
    const { position } = this.camera;
    const { x, y, distance } = this.target;
    const pending = Math.max(Math.abs(x - position.x), Math.abs(y - position.y), Math.abs(distance - position.z)) > .01;
    const fraction = pending ? 1 - Math.exp(-13 * delta) : 1;
    position.x += (x - position.x) * fraction;
    position.y += (y - position.y) * fraction;
    position.z += (distance - position.z) * fraction;
    this.camera.updateMatrixWorld();
    this.updateVisibleMarkers();
    return pending;
  }

  private updateVisibleMarkers() {
    const markers = this.markers;
    if (!markers) return;
    const { x, y, z } = this.camera.position;
    const halfHeight = z * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const halfWidth = halfHeight * this.camera.aspect;
    let visible = 0;
    for (const [index, system] of this.systems.entries()) {
      const { scale, bright } = this.markerStyles[index];
      const margin = 1.8 * scale;
      if (Math.abs(system.x - x) > halfWidth + margin || Math.abs(system.y - y) > halfHeight + margin) continue;
      this.markerMatrix.makeScale(scale, scale * (1 - (system.orbitCount - 2) * .035), 1);
      this.markerMatrix.setPosition(system.x, system.y, 0);
      markers.setMatrixAt(visible, this.markerMatrix);
      markers.setColorAt(visible, this.markerColor.set(system.color).multiplyScalar(bright ? 1 : .65));
      visible++;
    }
    markers.count = visible;
    markers.instanceMatrix.needsUpdate = true;
    if (markers.instanceColor) markers.instanceColor.needsUpdate = true;
  }

  private worldPoint(x: number, y: number, bounds: DOMRect) {
    pointer.set((x - bounds.left) / bounds.width * 2 - 1, 1 - (y - bounds.top) / bounds.height * 2);
    this.ray.setFromCamera(pointer, this.camera);
    return this.ray.ray.intersectPlane(plane, this.intersection);
  }
}
