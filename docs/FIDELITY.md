# Fidelity

What the paper says (Giles, Diaz, Yuksel, *Augmented Vertex Block Descent*, SIGGRAPH 2025), where it is in the code, and where we differ on
purpose. CPU means `src/cpu/world.ts`, GPU the shaders in `src/gpu/wgsl`. "Same" means the same formula, checked by reading both and, where a test
is named, by running it. Formulas are in [ARCHITECTURE.md](ARCHITECTURE.md), the experiments behind the deviations in [NUMERICS.md](NUMERICS.md).

## Algorithm 1

| Line | Paper | CPU | GPU | Match |
| --- | --- | --- | --- | --- |
| 1 | collision detection once per step | `ContactSystem.update` | narrowphase passes | same; once per substep |
| 2 | incremental greedy colouring | `colorBodies` | `coloring.wgsl` | hashed priority instead of the index, see 6 |
| 3 | y = x + h v + h^2 a | `beginBodies` | `init.wgsl` | same for positions; rotation, see 1 |
| 4 | adaptive initial guess | `beginBodies` | `init.wgsl` | smoothstep of the paper's clamped ratio |
| 5 | lambda <- alpha gamma lambda | `beginConstraints` | `init_links`, `init_contacts` | same, with the alpha of the constraint type |
| 6 | k <- max(k_start, gamma k) | `warmHard`, `warmSoft` | `stiffness.wgsl` | normalised unit, load term and cap, see 2 |
| 8-13 | f and H from inertia | `solveBody` | `primal.wgsl` | same |
| 14 | hard force: clamp(k C + lambda) | `addJoint`, `addManifold` | `jointForce`, `contactForce` | same; friction bound, see 4 |
| 16 | soft force: k C | same functions | same functions | same |
| 18 | H += k J^T J + G', all rows | `addRow`, `addArmStiffness` | `addPoint`, `leverStiffness` | open rows, see 3; friction, see 4 |
| 20 | x <- x + H^-1 f | `solveLdlt` | `solve6.wgsl` | same; the CPU skips a body with a pivot <= 0, the GPU floors it |
| 22-24 | double buffering | not needed, one body at a time | in place per colour; copy for the Jacobi bucket only | same result, see 6 |
| 28 | lambda <- clamp(k C + lambda) | `dual` | `dual_links`, `dual_contacts` | same |
| 29-31 | k += beta abs(C) only strictly inside the bounds | `ramp` | `rampHard` | same, times the unit S |
| 33 | soft: k <- min(k*, k + beta abs(C)) | `ramp` | `rampSoft` | springs, tets. Soft joint rows start at k* |
| 37 | v = (x - x^t) / h | `finishVelocities` | `finish.wgsl` | same; rotation, see 1 |

k is updated after every iteration, the last one included, and carried to the next step. The dual update never moves a body.

## Equations

| Eq. | Content | Match |
| --- | --- | --- |
| 1-6 | implicit Euler as a minimisation, local block, f and H | same |
| 7, 8 | E = 1/2 k C^2, + lambda C | same |
| 9 | f = -(k C + lambda) dC/dx | same. A force is always -lambda dC/dx, so on body A of a contact it points along -n |
| 10 | first step: k = k_start, lambda = 0 | k = kStart S. The paper does not state k_start |
| 11, 13 | lambda <- k C + lambda; the primal step already uses the updated value | same. The strength of a breakable link is a bound too, see 12 |
| 12, 16 | ramp, bounded by k* | same, k in units of S |
| 14 | rescaled stiffness of a clamped row, in H only | optional (`stiffnessRescaling`). By default H ignores the clamp, the simple choice of Sec. 3.2 |
| 15 | contact rows, Coulomb cone | same with rows ordered n, t, b. n points from A to B, C_n > 0 is penetration, lambda_n >= 0. The cone is a circle |
| 17 | H = k J^T J + G | same |
| Sec. 3.5 | G replaced by the diagonal of its column norms, LDL^T | same, except that springs on the CPU use the diagonal of G (down to 0.68 of the norm) |
| 18 | C = C* - alpha C*(x^t) | same for equalities. One-sided rows, see 5 |
| 19 | warm start | see 2 |
| 20 | rotational difference 2 (q_i q_j^-1)_v | CPU same inside the iterations. **GPU: exact logarithm** |
| 21 | q <- normalize(q + 1/2 (0, dw) q) | same |

Jacobians and geometric stiffness of the CPU code are checked against finite differences through Eq. 20 and 21 in `tests/unit/jacobians.test.ts`, near
0 and pi of swing, at the twist wrap and on both covers of the quaternion. Two rows are exact only at zero error: welds and hinge alignment
use the Jacobian of the closed joint, which is off by at most half the remaining rotation.

## Deliberate deviations

1. **Rotation.** The inertial target and the final angular velocity use the exact exponential and logarithm, and free bodies take an implicit
   gyroscopic step. The first-order forms lose 0.35% of the spin per step at 10 rad/s.
2. **Units of k.** k_start and beta multiply S = effective mass / h^2. The start of a step adds a share for what the row has to hold: for contacts the
   load of the last step, for joints, ropes and rods the mass that hangs on them, found from the links and corrected by a slow mean of their
   force. What gamma carries over is capped. None of this is in the paper, whose k_start is one number for the scene. A joint with three hard linear
   rows aligns them with its load and is softer across it; any basis of the same three constraints is allowed by the paper, the choice of k per direction is ours.
3. **Open one-sided rows** stay in H only if the way to the inertial target would close them. Algorithm 1 keeps all of them, which brakes
   bodies that separate (0.018 m/s at 10 iterations, 0.068 at 4).
4. **Friction.** While sliding, H gets the secant stiffness mu lambda_n / |C_tb| instead of k_t. With k_t a block on a slope slides 11% short of the
   discrete solution after 10 iterations. The primal cone uses lambda_n of the last dual update. Static or dynamic friction is decided once per step, by the
   last dual update; the paper switches immediately. This costs one step at mu_s when a block starts to slide.
5. **Regularisation.** Contacts regularise errors down to minus the slop band, real gaps never; limits and ropes only their violated part; motors not at all.
   alpha is 0.95 for joints, ropes and rods as in Table 2, and 0.99 for contacts, but 0.95 again for the part of a penetration beyond 10 mm.
6. **Colouring.** Priority is a hash of the body index. What is left in conflict goes to one bucket solved by Jacobi with double buffering.
7. **Static friction anchor.** The accumulated slip is carried as a vector with fresh arms. Fixed body-local anchors made a rolling ball climb its
   own contact point.
8. **Cones** use one vector multiplier for the swing, clamped by projection. The paper has no cone joint.
9. **Broadphase**: a complete 4-ary tree over Morton order instead of a binary LBVH.
10. **Post-stabilisation** (Sec. 6): the second solve is a single sweep with alpha = 0 and no dual update.
11. **VBD mode** is our own baseline: fixed k, lambda = 0, alpha = 0.
12. **Breaking.** The paper only speaks of a "maximum force threshold" (Fig. 13). Here that force also bounds the multiplier in the step in which it breaks, for the
    vector as a whole and with a stiffness reduced to match. There is a second limit for the torque.

## Where CPU and GPU differ

The stiffness rule is the same one: `tests/gpu/solverParity.test.ts` follows lambda, k and pose of single jointed bodies, ropes and a loaded chain step by step. These
differences were found by reading and are not covered by it:

| | CPU | GPU |
| --- | --- | --- |
| rotation since x^t and to the inertial target | Eq. 20 | exact logarithm; 1.6 mm apart after a step that closes a large gap |
| twist gradient near opposite axes | divisor at least 0.05 | at least 0.1 |
| geometric stiffness of hinge alignment | none | included |
| limits with two ends | end chosen at x^t | chosen in every iteration |
| springs | diagonal angular block | full block, capped sideways stiffness |
| tet damping, volume part | cof F : dF | exact change of det F |
| mouse grab | no geometric stiffness | included |

## Not reproduced

- **Side by side comparisons** of Figs. 5, 6, 12 and 13. Those are GPU scenes here, with a switch between AVBD and VBD only; XPBD and sequential
  impulse exist on the CPU and appear in the Lab figures.
- **alpha = 0 on the hanging chain** (Fig. 15). "Explosive" in the paper too, but its ball swings within bounds. Here it is thrown far away.
- **gamma = 0** (Fig. 15) lets the paper's ball sink to the ground. Here it sags by 0.29 m, because the stiffness a joint starts with does not depend on
  gamma. For the same reason the other curves of Fig. 15 lie closer together than in the paper, and alpha = 1 leaves 3 cm of stretch, not a dropped ball.
- **XPBD with substeps** (Figs. 7 and 8) holds better in the paper than our baseline. In Fig. 8 its ball keeps swinging, with an error like that of VBD; here
  it sinks to the floor within a second.
- **The bridge of Fig. 4 in the Lab** follows the drawing. Gap, rest length and damping are our choice, since the paper does not state them, and the reference
  is AVBD with 300 iterations, which agrees with VBD at 10,000.

The chain of Fig. 7b (50,000 : 1, 5 iterations) holds: hanging it stretches by up to 2.8%, swung from horizontal by 4%, and it gains no energy. Like
the paper's, it bows (by up to 11% of its length, 3% with 20 iterations) and is out of step with the true swing.
