// Performs the plays of an exercise on the processor and tells what came of them, in a second or two:
//   node --experimental-transform-types --no-warnings tests/play/perform.ts [id]
import { perform } from './cpu-hand.ts';
import { PLAYS } from './plays.ts';

for (const play of PLAYS.filter((p) => !process.argv[2] || p.exercise === process.argv[2])) {
  const start = Date.now(), trial = await perform(play), { outcome, lost, say, fill } = trial.exercise, how = await trial.state();
  const ok = how === play.ends && (outcome?.marks ?? 3) >= (play.marks ?? 1);
  console.log(`${ok ? 'ok ' : 'BAD'} ${play.exercise}: ${play.name} -> ${how} ${JSON.stringify({ outcome, lost, say, fill })}, ${trial.sim.tick} ticks in ${Date.now() - start} ms`);
}
