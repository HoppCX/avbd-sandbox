// Jointed bodies do not collide as long as the joint holds. The CPU builds the exclusion lists from all joints there ever were, one entry per
// joint in the list of either body, and every kernel that breaks a joint strikes out its two entries. So the pair collides again in the
// next step, unless another joint holds it. Uses the globals `params` and `adjacency`, which is atomic.

fn strike(body: u32, partner: u32) {
  let end = atomicLoad(&adjacency[params.adjExcludeOffsets + body + 1u]);
  for (var e = atomicLoad(&adjacency[params.adjExcludeOffsets + body]); e < end;) {
    let old = atomicCompareExchangeWeak(&adjacency[params.adjExcludeEntries + e], partner, NONE);
    if (old.exchanged) { return; }
    if (old.old_value != partner) { e++; }   // a weak exchange may also fail for no reason
  }
}
fn endExclusion(j: Joint) {
  if ((j.flags & JF_COLLIDE) != 0u) { return; }
  strike(j.bodyA, j.bodyB);
  strike(j.bodyB, j.bodyA);
}
