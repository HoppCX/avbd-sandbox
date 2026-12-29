// The opening view on an upright phone: nearer than on a desk, and still with the scene on it.
import { expect, it } from 'vitest';
import { DESIGN_ASPECT, OrbitCamera } from '../../src/app/camera.ts';
import { trim } from '../../src/app/framing.ts';
import { SCENES, defaultOptions } from '../../src/scene/catalog.ts';
import * as v3 from '../../src/math/vec.ts';

const WIDTH = 390, HEIGHT = 844;

it('shows every scene from side to side', () => {
  for (const def of SCENES) {
    const values = defaultOptions(def);
    if (values.count !== undefined) values.count = Math.min(values.count, 4000);
    const scene = def.build(values), { view, aspect } = trim(scene);
    // The view from a desk cuts them off as well.
    if (aspect === DESIGN_ASPECT) continue;
    const camera = new OrbitCamera();
    camera.resize(WIDTH, HEIGHT);
    camera.aspect = aspect;
    camera.setInsets({ top: 90, bottom: 107 });
    camera.frame(view);
    const { right, forward } = camera.basis(), { eye } = camera.state(), scale = HEIGHT / 2 / Math.tan((view.fov ?? 0.72) / 2);
    let cut = 0;
    for (const v of scene.visuals) {
      if (v.shape.type === 'plane' || v3.length(scene.bodies[v.body]!.linVel) > 2) continue;
      const p = v3.sub(scene.bodies[v.body]!.pos, eye), x = (v3.dot(p, right) / v3.dot(p, forward)) * scale;
      if (Math.abs(x) > WIDTH / 2) cut++;
    }
    expect(cut, def.id).toBe(0);
  }
});
