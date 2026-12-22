// Small scene helpers for the solver tests. Kept independent of the app's scene builder, so that a bug there cannot hide
// one here.
import type { BodyDesc, ColliderDesc, JointDesc, Quat, SceneDesc, SpringDesc, TetDesc, Vec3 } from '../../src/scene/types.ts';

export function emptyScene(): SceneDesc {
  return {
    bodies: [], colliders: [], visuals: [], materials: [], joints: [], springs: [], tets: [], surfaces: [],
    camera: { target: [0, 0, 0], distance: 10, yaw: 0, pitch: 0 },
    params: {},
  };
}

export function addBody(scene: SceneDesc, body: Partial<BodyDesc>): number {
  scene.bodies.push({
    pos: [0, 0, 0], rot: [0, 0, 0, 1], linVel: [0, 0, 0], angVel: [0, 0, 0], motion: 'dynamic', mass: 1, inertia: [0, 0, 0], gravityScale: 1,
    ...body,
  });
  return scene.bodies.length - 1;
}

export function addCollider(scene: SceneDesc, body: number, shape: ColliderDesc['shape'], extra: Partial<ColliderDesc> = {}): number {
  scene.colliders.push({
    body, shape, pos: [0, 0, 0], rot: [0, 0, 0, 1], frictionStatic: 0.6, frictionDynamic: 0.5, group: 1, mask: 0xffff, family: 0, ...extra,
  });
  return scene.colliders.length - 1;
}

export function boxInertia(mass: number, [x, y, z]: Vec3): Vec3 {
  return [(mass / 3) * (y * y + z * z), (mass / 3) * (x * x + z * z), (mass / 3) * (x * x + y * y)];
}

export function addBox(scene: SceneDesc, pos: Vec3, half: Vec3, mass: number, body: Partial<BodyDesc> = {}, collider: Partial<ColliderDesc> = {}): number {
  const i = addBody(scene, { pos, mass, inertia: boxInertia(mass, half), ...body });
  addCollider(scene, i, { type: 'box', half }, collider);
  return i;
}

export function addSphere(scene: SceneDesc, pos: Vec3, radius: number, mass: number, body: Partial<BodyDesc> = {}, collider: Partial<ColliderDesc> = {}): number {
  const inertia = 0.4 * mass * radius * radius;
  const i = addBody(scene, { pos, mass, inertia: [inertia, inertia, inertia], ...body });
  addCollider(scene, i, { type: 'sphere', radius }, collider);
  return i;
}

export function addGround(scene: SceneDesc, collider: Partial<ColliderDesc> = {}, rot: Quat = [0, 0, 0, 1]): number {
  const i = addBody(scene, { motion: 'static', rot });
  addCollider(scene, i, { type: 'plane' }, collider);
  return i;
}

export function addJoint(scene: SceneDesc, bodyA: number, bodyB: number, anchorA: Vec3, anchorB: Vec3, extra: Partial<JointDesc> = {}): number {
  scene.joints.push({
    bodyA, bodyB, anchorA, anchorB, frameA: [0, 0, 0, 1], frameB: [0, 0, 0, 1], linear: [true, true, true], angular: { type: 'free' },
    linearStiffness: Infinity, angularStiffness: Infinity, breakForce: Infinity, breakTorque: Infinity, collide: false, ...extra,
  });
  return scene.joints.length - 1;
}

export function addSpring(scene: SceneDesc, bodyA: number, bodyB: number, rest: number, extra: Partial<SpringDesc> = {}): number {
  scene.springs.push({
    bodyA, bodyB, anchorA: [0, 0, 0], anchorB: [0, 0, 0], rest, mode: 'spring', stiffness: 1000, damping: 0, breakForce: Infinity, radius: 0, material: 0,
    ...extra,
  });
  return scene.springs.length - 1;
}

export function addTet(scene: SceneDesc, bodies: TetDesc['bodies'], mu: number, lambda: number, damping = 0): number {
  scene.tets.push({ bodies, mu, lambda, damping });
  return scene.tets.length - 1;
}

/**
 * Fig. 7: a chain of ball-and-socket links ending in a heavy ball. `angle` is the initial direction, 0 = hanging down,
 * pi / 2 = horizontal. Links have unit mass.
 */
export function pendulum(options: { links?: number; ratio?: number; angle?: number; linkLength?: number } = {}): SceneDesc {
  const { links = 50, ratio = 50_000, angle = 0, linkLength = 0.2 } = options;
  const scene = emptyScene();
  const anchor = addBody(scene, { motion: 'static' });
  const dir: Vec3 = [Math.sin(angle), -Math.cos(angle), 0];
  // Local -Y runs along the chain.
  const rot: Quat = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
  const half: Vec3 = [0.04, linkLength / 2, 0.04];
  let previous = anchor;
  for (let i = 0; i < links; i++) {
    const s = (i + 0.5) * linkLength;
    const link = addBody(scene, { pos: [dir[0] * s, dir[1] * s, 0], rot, mass: 1, inertia: boxInertia(1, half) });
    addJoint(scene, previous, link, i === 0 ? [0, 0, 0] : [0, -linkLength / 2, 0], [0, linkLength / 2, 0]);
    previous = link;
  }
  const radius = 0.5;
  const s = links * linkLength + radius;
  const inertia = 0.4 * ratio * radius * radius;
  const ball = addBody(scene, { pos: [dir[0] * s, dir[1] * s, 0], rot, mass: ratio, inertia: [inertia, inertia, inertia] });
  addJoint(scene, previous, ball, [0, -linkLength / 2, 0], [0, radius, 0]);
  return scene;
}

/** Vertical stack of unit-size boxes on the ground; box i weighs ratio^i times the lowest one. */
export function stack(count: number, ratio = 1, half = 0.5): SceneDesc {
  const scene = emptyScene();
  addGround(scene);
  for (let i = 0; i < count; i++) addBox(scene, [0, half * (2 * i + 1), 0], [half, half, half], ratio ** i);
  return scene;
}

/** Fig. 10: every box has twice the side, hence eight times the mass, of the one below it. */
export function invertedPyramid(count = 8, half = 0.05, density = 1000): SceneDesc {
  const scene = emptyScene();
  addGround(scene);
  let y = 0;
  for (let i = 0; i < count; i++) {
    const h = half * 2 ** i;
    addBox(scene, [0, y + h, 0], [h, h, h], density * 8 * h ** 3);
    y += 2 * h;
  }
  return scene;
}

/** Fig. 2: a fixed block and two hanging ones, joined by a stiff and a weak spring (ratio 10,000). */
export function twoSprings(weak = 1000, ratio = 10_000, stiffFirst = true): SceneDesc {
  const scene = emptyScene();
  const half: Vec3 = [0.25, 0.25, 0.25];
  const a = addBox(scene, [0, 0, 0], half, 1, { motion: 'static' }, { mask: 0 });
  const b = addBox(scene, [0, -1, 0], half, 10, {}, { mask: 0 });
  const c = addBox(scene, [0, -2, 0], half, 10, {}, { mask: 0 });
  addSpring(scene, a, b, 1, { stiffness: stiffFirst ? weak * ratio : weak });
  addSpring(scene, b, c, 1, { stiffness: stiffFirst ? weak : weak * ratio });
  return scene;
}

/** Fig. 4: ten blocks between two fixed ones, joined by springs that alternate between weak and stiff. */
export function springBridge(blocks = 10, weak = 2000, ratio = 10_000): SceneDesc {
  const scene = emptyScene();
  const half: Vec3 = [0.2, 0.2, 0.2];
  const total = blocks + 2;
  for (let i = 0; i < total; i++) {
    const fixed = i === 0 || i === total - 1;
    addBox(scene, [i, 0, 0], half, 1, { motion: fixed ? 'static' : 'dynamic' }, { mask: 0 });
    // Pre-tensioned, so that the bridge has a well-defined shape.
    if (i > 0) addSpring(scene, i - 1, i, 0.6, { stiffness: i % 2 === 1 ? weak : weak * ratio });
  }
  return scene;
}

/** Fig. 6: a card tower. Each storey is a row of leaning pairs under a row of flat cards. Everything is held by friction. */
export function cardTower(levels = 4, friction = 0.8): SceneDesc {
  const scene = emptyScene();
  const mu = { frictionStatic: friction, frictionDynamic: friction };
  addGround(scene, mu);
  // Playing cards scaled up: 0.5 m x 0.35 m x 1 cm, 50 g.
  const L = 0.5;
  const t = 0.005;
  const lean = 0.35;
  const mass = 0.05;
  const half: Vec3 = [t, L / 2, 0.175];
  const flat: Vec3 = [L / 2, t, 0.175];
  const storey = L * Math.cos(lean) + 2 * t * Math.sin(lean);
  // Half distance between the centres of two leaning cards whose upper inner edges touch.
  const reach = (L / 2) * Math.sin(lean) + t * Math.cos(lean);
  const pitch = 4 * reach;
  for (let level = 0; level < levels; level++) {
    const pairs = levels - level;
    const base = level * (storey + 2 * t);
    const x0 = -((pairs - 1) * pitch) / 2;
    for (let i = 0; i < pairs; i++) {
      const x = x0 + i * pitch;
      const y = base + storey / 2;
      addBox(scene, [x - reach, y, 0], half, mass, { rot: [0, 0, -Math.sin(lean / 2), Math.cos(lean / 2)] }, mu);
      addBox(scene, [x + reach, y, 0], half, mass, { rot: [0, 0, Math.sin(lean / 2), Math.cos(lean / 2)] }, mu);
    }
    // Flat cards bridge neighbouring peaks.
    for (let i = 0; i < pairs - 1; i++) {
      addBox(scene, [x0 + (i + 0.5) * pitch, base + storey + t, 0], flat, mass, {}, mu);
    }
  }
  return scene;
}

/** Fig. 11: blocks with friction coefficients 0.1 to 0.8 and the same initial speed on a flat floor. */
export function slidingBlocks(speed = 5, count = 8, half = 0.25): { scene: SceneDesc; friction: number[] } {
  const scene = emptyScene();
  addGround(scene, { frictionStatic: 1, frictionDynamic: 1 });
  const friction: number[] = [];
  for (let i = 0; i < count; i++) {
    const mu = 0.1 * (i + 1);
    friction.push(mu);
    // Pairs combine by geometric mean; the floor has 1.
    addBox(scene, [0, half - 0.002, 2 * i], [half, half, half], 10, { linVel: [speed, 0, 0] }, { frictionStatic: mu * mu, frictionDynamic: mu * mu });
  }
  return { scene, friction };
}
