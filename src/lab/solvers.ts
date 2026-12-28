// Which solver runs which method. A new one plugs in here: implement LabSolver and add an entry.
import { SiWorld } from '../cpu/si.ts';
import { CpuWorld } from '../cpu/world.ts';
import { XpbdWorld } from '../cpu/xpbd.ts';
import type { SceneDesc, SolverParams } from '../scene/types.ts';
import type { LabMethod, LabSolver, SolverFactory } from './types.ts';

const blockDescent: SolverFactory = (scene, params, method, stiffnessUnit) =>
  new CpuWorld(scene, { ...params, method: method === 'vbd' ? 'vbd' : 'avbd' }, { stiffnessUnit });

const SOLVERS: Readonly<Record<LabMethod, SolverFactory>> = {
  avbd: blockDescent,
  vbd: blockDescent,
  xpbd: (scene, params) => new XpbdWorld(scene, params),
  si: (scene, params) => new SiWorld(scene, params),
};

export const createSolver = (method: LabMethod, scene: SceneDesc, params: SolverParams, stiffnessUnit?: number): LabSolver =>
  SOLVERS[method](scene, params, method, stiffnessUnit);
