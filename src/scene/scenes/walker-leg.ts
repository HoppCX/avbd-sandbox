// The leg of a beach animal: a planar linkage of eleven rods that turns the circle of a crank into a step that is flat along
// the ground. The proportions are the ones Theo Jansen published for his "strandbeest", with the radius of the crank at 15.


/** Forward and up in the plane of the leg, measured from the crank axis. */
export type Point = readonly [number, number];

export const CRANK = 15;
/** The pivot on the frame that a leg swings about, for a leg on the far side of the crank from the direction of travel. */
export const PIVOT: Point = [-38, -7.8];
const ROD = {
  crankToKnee: 50, pivotToKnee: 41.5, kneeToHip: 55.8, pivotToHip: 40.1,
  crankToAnkle: 61.9, pivotToAnkle: 39.3, hipToHeel: 39.4, heelToAnkle: 36.7, heelToFoot: 65.7, ankleToFoot: 49,
} as const;
/** Farthest a foot gets below the crank axis. */
export const REACH = 91.83;

export interface Leg {
  crank: Point;
  pivot: Point;
  knee: Point;
  hip: Point;
  ankle: Point;
  heel: Point;
  foot: Point;
}

/** Where circles about p and q meet, on the left-hand side of the way from p to q. */
function meet(p: Point, rp: number, q: Point, rq: number): Point {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const d = Math.hypot(dx, dy);
  const along = (rp * rp - rq * rq + d * d) / (2 * d);
  const across = Math.sqrt(rp * rp - along * along);
  return [p[0] + (along * dx - across * dy) / d, p[1] + (along * dy + across * dx) / d];
}

/** Joint positions at a crank angle, for the leg behind the crank (side -1) or, its mirror image, before it (side 1). */
export function legAt(angle: number, side: -1 | 1): Leg {
  const crank: Point = [-side * CRANK * Math.cos(angle), CRANK * Math.sin(angle)];
  const knee = meet(PIVOT, ROD.pivotToKnee, crank, ROD.crankToKnee);
  const hip = meet(PIVOT, ROD.pivotToHip, knee, ROD.kneeToHip);
  const ankle = meet(crank, ROD.crankToAnkle, PIVOT, ROD.pivotToAnkle);
  const heel = meet(ankle, ROD.heelToAnkle, hip, ROD.hipToHeel);
  const foot = meet(ankle, ROD.ankleToFoot, heel, ROD.heelToFoot);
  const turn = ([x, y]: Point): Point => [-side * x, y];
  return { crank: turn(crank), pivot: turn(PIVOT), knee: turn(knee), hip: turn(hip), ankle: turn(ankle), heel: turn(heel), foot: turn(foot) };
}
