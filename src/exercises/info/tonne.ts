import type { ExerciseInfo } from '../types.ts';

export const EXACTLY_A_TONNE: ExerciseInfo = {
  id: 'ex-tonne',
  title: 'Exactly a tonne',
  goal: 'Load the platform with exactly 1,000 kg',
  text: 'All weights are of the same iron and equally wide, so the height tells the mass. What you hold shows it in figures. Much above a tonne the springs snap.',
  hint: 'Lifting a weight to read its mass costs nothing. Note them all down first. Then look at the tens: they have to add up to a round hundred.',
  tools: { grab: Infinity },
  score: { of: 'value', unit: ['move', 'moves'], three: 4, two: 7 },
  fits: ['bridge'],
};
