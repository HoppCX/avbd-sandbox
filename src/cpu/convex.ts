// Contacts of cylinders and convex hulls, with each other and with everything else.
import type { ContactSet, Solid } from './collide.ts';

export function collideConvex(_a: Solid, _b: Solid, _margin: number, out: ContactSet): number {
  return out.count;
}
