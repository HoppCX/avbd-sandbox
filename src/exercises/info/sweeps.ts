import type { ExerciseInfo } from '../types.ts';

export const SWEEPS: ExerciseInfo = {
  id: 'ex-sweeps',
  title: 'As few sweeps as possible',
  goal: 'Keep the weight out of the ink with the fewest iterations',
  text: 'The solver is yours this time: its method, and how often it sweeps over the chain in every step. What stays clear of the ink for five seconds counts.',
  hint: 'Give the chain a second to settle after every change. If all the sweeps in the world do not help, it is not the sweeps that are missing.',
  tools: {},
  params: ['method', 'iterations'],
  score: { of: 'value', unit: ['iteration', 'iterations'], three: 3, two: 5 },
  fits: ['pendulum', 'chains'],
  shown: true,
};
