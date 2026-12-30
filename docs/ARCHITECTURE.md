# AVBD Sandbox: architecture and numerics

A GPU-driven physics laboratory for *Augmented Vertex Block Descent* (Giles, Diaz, Yuksel, ACM TOG 44(4), Art. 90, 2025).
Rigid bodies, particles, cloth, soft bodies, joints and springs share one solver. Everything from collision detection to
rendering runs on the GPU through WebGPU. Equation, section and figure numbers below refer to the paper.

## Ground rules

- TypeScript (strict) and raw WGSL. No physics or rendering libraries. Preact only for panels.
- Portable baseline: at most **8 storage buffers per compute stage**, workgroups of at most 256 invocations / 16 KiB, no required
  optional features. `timestamp-query` is used when present. No subgroups.
- WebGPU usage scopes: a buffer cannot be `read` and `rw` in the same dispatch. Indirect buffers cannot be bound `rw` in the
  dispatch that consumes them. A non-atomic write in one invocation is only guaranteed visible to others in a *later dispatch*.
- f32 everywhere on the GPU: never form a small number by subtracting two large ones when a displacement is available.
- No per-frame CPU readback in the critical path. Statistics and picks come back asynchronously, a few frames late. A world is saved the same way:
  `SimWorld.snapshot` copies the state into a staging buffer between two ticks, and whatever happens later does not touch the copy.
- `src/gpu/wgsl/types.wgsl` and `src/gpu/layout.ts` are the memory contract. Change both together and run `tests/gpu/layout.test.ts`.

## Source map

| Path | Role |
| --- | --- |
| `src/scene/types.ts` | Scene contract, solver parameters |
| `src/scene/builder.ts`, `src/scene/scenes/*`, `src/scene/catalog.ts` | Authoring helpers, scenes, registry |
| `src/math/voronoi.ts`, `src/scene/fracture.ts` | Cutting solids and shells into Voronoi cells, and gluing the pieces together with welds that break |
| `src/scene/serial*.ts`, `src/app/{worlds,shelf,building}.ts` | Saved worlds, the shelf of a visitor, placing pieces: docs/WORLDS.md |
| `src/cpu/*` | f64 reference AVBD / VBD, plus XPBD and sequential-impulse baselines for the paper comparisons |
| `src/gpu/{request,device,compile,kernel,shader,layout,buffers}.ts` | GPU plumbing |
| `src/gpu/passes/*` + `src/gpu/wgsl/*` | One class per pipeline stage |
| `src/gpu/world.ts` | `GpuWorld implements SimWorld`: sequencing, editing, readback, returning to the past |
| `src/gpu/{roster,history}.ts` | Who is in the world, as far as the CPU knows; the last seconds of it |
| `src/render/*` | WebGPU renderer |
| `src/exercises/*`, `src/app/{referee,progress}.ts` | Exercises: goals, scenes and judges; who watches over them, and what a visitor has solved |
| `src/lab/*` | Side-by-side reproductions of the paper's figures on CPU solvers |
| `src/app/tour/*` | The guided tour: its stops as data, the player, and its hold on the application |
| `src/audio/*` | Sound: the synthesiser and what it is told of the world |
| `how-it-works.html`, `src/essay/*` | The article: plain HTML, ten canvas figures and a 2D AVBD of their own (`solver.ts`). Shares no script with the sandbox |
| `src/app/*`, `src/ui/*` | Loop, input, tools, state, panels |
| `tools/build/*` | What the build adds to Vite: the finished first page, smaller shaders, licence notices |
| `src/app/{compare,twin,side-by-side}.ts`, `src/render/split*.ts` | One scene solved twice, with a divider across the picture |
| `tests/unit`, `tests/gpu` | Node tests; in-browser WebGPU tests (SwiftShader when there is no GPU) |

## One tick

For each of `substeps`, with h = dt / substeps:

0. **Air**, only in scenes with surfaces that feel it: drag and lift change the velocities, see "Air".
1. **Broadphase**: collider AABBs, Morton codes, radix sort, implicit 4-ary BVH, pair traversal.
2. **Narrowphase**: manifolds from pairs and planes, matched to the previous step for warm starting (Sec. 3.7).
3. **Contact adjacency**: CSR of manifolds per body, each with the body on its other side, so that the colouring never reads a manifold.
4. **Colouring**: incremental greedy, parallel Jacobi (Sec. 4 "Parallelization"), then bodies grouped by colour.
5. **Init**: inertial target y (Eq. 2), adaptive initial guess, dual warm start (Eq. 19), C*(x^t) for joints, springs, tets.
6. **Iterate**: for each colour, primal block solve; then the dual update for every constraint (Algorithm 1, lines 7-36).
7. **Impacts**, only while somebody asked for them: the strongest new contacts of the substep, see "Impacts".
8. **Finish**: v = (x - x^t) / h (line 37), damping, breakage, display data.

`poses` enters the substep as x^t. `bodies[i].x0*` still holds the *previous* substep's x^t until step 5 overwrites it, which is what
lets the narrowphase rebuild body-local anchors for last step's contacts without storing them.

`poses[i].p.w` carries the body's speculative margin for this substep. The AABB pass writes it, the narrowphase adds the two bodies'
margins, and nothing after the narrowphase may read it. The same pass leaves h v and h w in `bodies[i].yp` and `yr`, by which the narrowphase
finds out where two bodies will meet; step 5 replaces them with the inertial target.

Suggested bindings that respect the limit of 8 storage buffers:

| Kernel | Storage buffers |
| --- | --- |
| pair traversal | bvh, leaves, colliders, bodies, adjacency, pairs (rw), counters (rw) |
| narrowphase | poses, bodies, colliders, pairs, manifolds out (rw), manifolds previous, hash, counters (rw) |
| pairs with triangles | bvh, leaves, colliders, poses, bodies, springs, mesh (rw), counters (rw) |
| contacts with triangles | poses, bodies, colliders, manifolds out (rw), manifolds previous, hash, counters (rw), mesh |
| plane contacts | poses, bodies, colliders, planes, manifolds out (rw), manifolds previous, hash, counters (rw) |
| primal | poses (rw), bodies, manifolds, joints, springs, tets, adjacency, order |
| dual, one kernel per constraint type | constraints (rw), poses, bodies; joints also adjacency (rw), to end an exclusion |

## Conventions

- Quaternions are xyzw. Body frame = principal inertia frame at the centre of mass. Rotational difference and update: Eq. 20, 21.
- Contacts: normal n points **from A to B**; C = [n t b]^T (pA - pB) (Eq. 15). C_n > 0 is penetration; 0 <= lambda_n < inf.
  Force on A is -lambda dC/dxA, so it pushes A along -n.
- `colliderA < colliderB`. Contacts with planes use A = the solid collider, B = `PLANE_BIT | planeIndex`, bodyB = the plane's body.
- Static and kinematic bodies have mass 0 in `Body.x0p.w`, are never coloured and never solved. Kinematic poses are advanced by
  their velocity in Init, before the iterations, so their motion enters every constraint through (x - x^t).
- Particles have zero inertia and use the 3x3 solve. Their rotation never changes.

## Solver

### Primal block (Eq. 4-6, Algorithm 1 lines 9-20)

For body i: f = -M/h^2 (x - y), H = M/h^2, then for every constraint row r with Jacobian J (this body's 6 components):

    hard   lambda+ = clamp(k C + lambda, lo, hi)      f -= lambda+ J      H += k J^T J + diag(|col(G)|)
    soft   f -= k C J                                 H += k J^T J + diag(|col(G)|)

G is lambda+ d2C/dx2 (Eq. 17); it is replaced by the diagonal of its column norms (Sec. 3.5), so H is SPD and an LDL^T without
pivoting is safe.

The Hessian ignores clamping by default. With `stiffnessRescaling`, a clamped row uses k~ = |(bound - lambda) / C| (Eq. 14) in H only.

A row that sits on its lower bound with lambda+ <= 0 contributes no force. Whether it still contributes to H is what distinguishes the
two options above.

An open one-sided row (contact, rope, limit: no force now and lambda = 0) stays in H exactly if the way from the iterate to the inertial
target of the body being solved would close it: C + J (y - x) > 0. Algorithm 1 keeps every open row, which brakes a body that is
leaving. Dropping them all is worse: a body that was pushed out too far falls back through the constraint, is pushed out again, and so
on while k grows.

### Rotations

The unknown of a step is the rotation vector r with q = exp(r) q^t, in place of the quaternion that Eq. 20 and 21 take differences of. The inertial
target is a vector as well, r* = h w', and the rotational part of the energy of Eq. 1 is

    1/2 (r - r*)^T (R I R^T / h^2) (r - r*)        R = R(q^t), for the whole step

A turn leaves the inertia about its own axis alone, so 1/2 r^T (R I R^T) r / h^2 is exactly the kinetic energy of w = r / h. The contact rows are linear in r
as well (see "Contacts"). With contacts alone the step is then a convex problem, and its solution cannot have more kinetic energy than there was; what is
left are sweeps that have not converged. With 2 sin(theta / 2) and updates by products neither holds, and a hard hit could multiply the energy
(docs/NUMERICS.md, "Impacts").

Joints, springs and the mouse are functions of the pose. Their rows are gathered for a small turn d of the body where it is, and then expressed
in r through the J with exp(r + e) = exp(J e) exp(r): f_a <- J^T f_a, H_la <- J^T H_la, H_aa <- J^T H_aa J.

Two bounds keep r where the linearisation means something. A body turns by itself at most `freeTurnMax` = 5 rad per step, below the 2 pi at which exp
starts again. Constraints may stop that turn anywhere on its way, the segment [0, r*], but may not lead further off it than `turnMax` = 1 rad. That set is convex and
holds both ends, so it takes energy away if anything. If a solve wants more, the turn is cut and the translation is solved again for the turn that is
left, from the factors at hand.

### Dual update (Algorithm 1 lines 26-35)

    hard   lambda <- clamp(k C + lambda, lo, hi);   if lo < lambda < hi:  k <- min(kMax, k + beta |C|)
    soft   k <- min(k*, k + beta |C|)                                      (Eq. 16)

lambda is bounded to a large finite value ("Bounding the Dual Variables").

### Breaking

What breaks a link is a bound of its multiplier like any other in Eq. 13, on the length of the force and on that of the torque:

    raw = k C + lambda,   s = max(1, |raw| / strength),   lambda+ = raw / s,   and k / s in H        linear rows and angular rows apart

Primal and dual step use the same lambda+, k does not ramp while s > 1, and a link with s > 1 at the last dual update of a step is broken from the
next step on. So a weld passes on its strength times h in the step in which it gives way, and not whatever would hold the other side. Springs,
ropes and rods follow the same rule. The torque of a motor acts through the shaft and does not count. The kernel that breaks a joint also strikes
its pair of bodies out of the exclusion lists, so the two collide in the next step.

### Units of k and beta

The paper gives beta = 10 without saying what its scenes weigh, and does not give k_start. Raw numbers cannot suit both a 2 g card and
a 50 t ball, so stiffness is measured per row in a natural unit. `docs/NUMERICS.md` has the experiments behind the rule. The constants
live in `NUMERICS` (`src/sim/defaults.ts`): a = `refAcceleration` = 10 m/s^2, ac = `contactRefAcceleration` = 100 m/s^2, L = `rampLength` = 1, `contactWarmCap` = 3, `jointWarmCap` = 10,
`heldAccelerationMin` = 3 m/s^2, `heldAccelerationMax` = 30 m/s^2, `loadTime` = 0.2 s, c = `acrossShare` = 0.05, `deepPenetration` = 0.01 m, `repairSpeed` = 0.15 m/s.

Every row has a base unit S from its effective mass, constant during a step:

    linear rows, contacts, springs    massScale S  = 1 / (h^2 (1/mA + 1/mB))
    angular rows                      angScale  Sa = 1 / (h^2 (1/IA + 1/IB)),  I = mean principal moment, 1/I = 0 for bodies that do not turn
    tetrahedra                        St = 1 / (h^2 V sum_i w_i |g_i|^2),  g_i = rest gradient of vertex i, w_i = inverse mass

At the start of a step, *before* lambda is multiplied by alpha gamma, the unit of a hard row is raised by a share for what it has to hold. For
contacts that is the load of the previous step, for links the mass m that hangs on them:

    contact, all three rows           U = S + lambda_n / (ac h^2)

    link                              F <- F + (|lambda_lin| - F) min(1, h / loadTime)              running mean of the force
                                      m  = max(F / heldAccelerationMax, min(mu, F / heldAccelerationMin))
                                      R  = |anchorA| + |anchorB|, counted only on bodies that can turn
    locked joint, along its load      U = S + m / h^2
    locked joint, across its load     U = S + c m / h^2 + T                  T = |lambda_lin| / R
    other joint, linear row r         U = S + clamp(|lambda_r| / a, c m, m) / h^2 + T
    joint, angular rows               U = Sa + m r^2 / h^2 + M / (a h^2) sqrt(Sa / S)      r = R / 2, M = running mean of |lambda_ang|
    motor                             U = Sa + |lambda| / (a h^2) sqrt(Sa / S)
    rope, rod                         U = S + m / h^2

mu is the *carried mass* of `src/sim/carried-mass.ts`, found from masses and links alone: bodies are ranked by their distance in links from the
nearest fixed body; from the outside in, each passes its mass and all it has received to the links one rank closer, in equal shares. A link
within a rank gets the reduced mass of its two sides, and an island without a fixed body starts at its heaviest one, where a link with the share
s of the total t gets s (t - s) / t. Springs, tets and contacts are not part of it. F starts at a mu. It is found again when a link is made,
breaks or loses a body; where mu grows, F rises to at least a mu. The CPU solver sees a break at once. On the GPU, `LinkMasses` asks for the
flags when the count of broken links in the statistics changes, so the masses follow a few frames later. A joint whose linear rows have a finite
stiffness uses m = mu.

    hard   k = min(kMax, max(kStart U, min(gamma k, cap U)))          cap = contactWarmCap or jointWarmCap
    soft   k = min(k*, max(kStart S, gamma k))                        springs, tets (k* = lambda_Lame)
    firm   k = k*                                                     threads of solid cloth, see NUMERICS.md, "Cloth"
    joint rows of finite stiffness   k = k*                           Sa ignores the lever arm of what hangs on the joint, too small to ramp from

A joint is *locked* if all three linear rows are hard. Its error d = pA - pB needs no frame, so its rows are fixed in the world for the
whole step: n = lambda_lin / |lambda_lin| of the last step and two directions across it that share one stiffness, K = k_across I +
(k_along - k_across) n n^T. When n turns, K is carried over as a tensor (k_along' = n'^T K n', the trace is kept). Why all this:
docs/NUMERICS.md, "Loaded chains".

During the iterations (Eq. 12, 16) none of this enters:

    k <- min(kMax, k* or infinity, k + beta S |C| / L)                 S, Sa or St of the row; only while lambda is inside its bounds

A link that starts at m / h^2 is off by g h^2 = 2.7 mm at 60 Hz before the multiplier takes over, whatever the masses. A contact is off by ten times that; it
would otherwise answer the load of an impact with a stiffness that outlives it. Both friction
rows of a contact share one stiffness, ramped with |(C_t, C_b)| while the contact sticks. In VBD mode hard rows use `vbdStiffness`, soft
rows k*, and lambda = 0, alpha = 0.

### Regularisation (Eq. 18)

C(x) = C*(x) - alpha C*(x^t). For the limits of joints and for ropes only the *violated* part of C*(x^t) is regularised. A contact also
regularises errors inside the slop band, down to -contactSlop. A real gap is kept in full, otherwise speculative contacts would brake
bodies before they touch. Without the slop band the correction of a resting contact switches between 1 - alpha and all of the error as
the sign of the error changes. Hardly visible at alpha = 0.99, but at 0.95 the card tower walks apart.

Joints, ropes and rods use `alpha` = 0.95 as in Table 2. Contacts use `contactAlpha` = 0.99: at 0.95 light bodies under heavy ones slowly
rock themselves apart once anything breaks their symmetry (docs/NUMERICS.md). Each also scales the warm start of its own multipliers.

A penetration deeper than `deepPenetration` = 10 mm is not that of a contact at rest but what an impact has left. The part beyond is regularised
with `alpha`, so it is repaired by 5% per step instead of 1%, but at most `repairSpeed` = 0.15 m/s faster than otherwise. With a = contactAlpha:

    C0'_n = c0_n - a max(-contactSlop, c0_n) + min(repairSpeed h, (a - min(a, alpha)) max(0, c0_n - deepPenetration))

No error is repaired faster than at `contactRepairMax` = 1 m/s, for the linear rows of links at `linkRepairMax` = 5 m/s: a and alpha are at least
1 - (that speed) h / |C*(x^t)|. A share of the error per step is a speed that grows as the step shrinks, and 5% of half a metre in 1/480 s is 12 m/s. An
alpha of 0 is taken at its word for links (Fig. 15 of the paper), and in the VBD baseline and the sweep that ends post-stabilisation for contacts too.

### Contacts

First-order Taylor expansion about x^t (Sec. 4 "Approximating Constraints"):

    C(x) = C0' + J_A (x_A - x_A^t) + J_B (x_B - x_B^t),   J_A = [d, rA x d],  J_B = [-d, -(rB x d)]   for d in n, t, b

with C0'_n from "Regularisation", C0'_tb = (1 - contactAlpha) c0_tb and c0_n = depth - contactSlop. The rotational part of x - x^t is r, see
"Rotations". Second-order terms are dropped.

Friction: |lambda_tb| <= mu lambda_n (vector clamp). mu = mu_s if the contact was sticking when the step began (new contacts are), else mu_d.
Three details matter for accuracy:

- Sticking is decided once per step, by the last dual update of the main solve: it sticks if the force was not clamped there. Earlier
  iterations do not know the normal force yet and would release a box resting between the two friction angles.
- In the primal step the bound uses the lambda_n of the last dual update (or the warm start), not lambda_n+. The dual step uses the new one.
- When the force is clamped, the friction rows enter H with min(k_t, mu lambda_n / |(C_t, C_b)|), the secant stiffness of the clamped
  force. With the full k_t a sliding block needs dozens of iterations to feel its friction; with this it stops within 0.1% of the exact
  distance after 4. `stiffnessRescaling` keeps this: Eq. 14 divides the *change* of the force, which leaves a contact that keeps sliding without
  stiffness, and friction then drives the body it should brake. But its bound is lambda_n+ as in the paper, since friction bounded by the older lambda_n outlives the
  pressure and shoots light bodies out of a pile.

A contact that was sticking at the end of the previous step keeps its accumulated slip (C*_t, C*_b), so static friction does not drift
(Sec. 3.3). The slip is carried as a world vector into the new c0_tb while the anchors are always fresh: old body-local anchors would
make a rolling ball or capsule climb its own contact point. A sliding contact starts with c0_tb = 0. The warm-started force is carried as
a world vector too, and both are re-expressed in the new basis.

Contacts are generated speculatively for gaps up to a margin that covers this substep's relative motion.

If the bodies would close the gap within the step, the contacts are those of the pose in which they meet. The gap along the separating axis divided by
the speed at which it closes is a time in which nothing can touch; both bodies are moved on by it, turn included, and the axis is taken anew, up to four times. The
contacts found there have the arms and the normal of the impact, and their depth is taken back to x^t by the same linear law by which the solver will move them
forward: c0_n -= t n . (motion of the point of A - motion of the point of B). At x^t a spinning body shows the plate other corners than those that will arrive, and a
thin body beside an edge a normal that lets it pass. Resting contacts never take this way.

A capsule over a box face gets a contact at both ends at any tilt, so that one that lands on its tip does not swing the other end through.

### Surfaces

Cloth and the skins of soft bodies are made of particles, whose spheres alone would let through whatever is smaller than a cell. A surface with
`SurfaceDesc.solid` collides with its triangles (`src/scene/mesh.ts`, `src/cpu/triangle.ts`, `passes/mesh.ts`, `wgsl/late/{mesh_pairs,narrow-mesh*}.wgsl`). The particles
are then as thick as the cloth, a few millimetres, and their own spheres only touch planes.

- **A contact on a triangle** is an ordinary contact whose point on side B moves with three particles: pB - pB^t = sum_i w_i (x_i - x_i^t). Particle i takes the
  force w_i lambda and adds w_i^2 k to its H. In a `Manifold` colliderB is TRIANGLE_BIT | t, bodyB the first corner and rB the weights; the corners are at
  `adjTriangles` in the adjacency buffer. So friction, warm starts, history, impacts and loads need nothing of their own. All four bodies get different colours.
- **Pairs.** The triangles are not in the tree. Each walks down the tree of the colliders with its box, one dispatch per substep.
- **Contacts** are the corners of a box over the face, the corners of the triangle against the box, edges against edges, and the end points and axis of a round shape.
  An edge or corner belongs to several triangles; the first that is not torn answers for it.
- **Cylinders and hulls** touch cloth through one function, how far a point is outside of them along the normal of the face it is furthest beyond. It is convex, so its lowest value
  along an edge of a triangle, where the edge touches, takes a few cuts of the tangents at its two ends. The direction there is the one between their two normals
  that is square to the edge. The kernel that knows them (`narrow-mesh-convex`) takes the place of `narrow-mesh-plain` in worlds that have both.
- **Sides.** The skin of a soft body has an outside. A cloth keeps a body on the side on which it was in the last step, or else on that of its centre, and a contact that
  held a step ago is kept somewhat deeper than the body is thick. So a body that outruns the force building up against it is brought back.
- **Unit of stiffness.** S from the masses alone is that of a vertex of a gram, while whoever pushes it pulls at threads of thousands of N/m. Contacts with other
  bodies therefore add 0.3 of the stiffness of the threads. Then 14 kg at 40 m/s do not go through a sheet of 0.6 kg with 10 iterations (docs/NUMERICS.md, "Cloth").
- **Folds** stay apart, by a third of a cell at least (`ownGap`), through the contacts of the vertices of a cloth with its own triangles (`self`), except within 1.5 cells or thicknesses on the flat sheet, which is what
  `restOf()` in `mesh_pairs.wgsl` is for. The parts of a cloth look ahead for each other only as far as they move relative to each other.

Kernels that read contacts are compiled with MESH = false in worlds without such surfaces, and `MeshPass` does not exist there.

### Joints

World frames F_A = q_A * frameA, F_B = q_B * frameB with axes a_x, a_y, a_z of F_A; anchors pA, pB; d = pA - pB.

| Rows | C* | Jacobian |
| --- | --- | --- |
| linear i | a_i . d | A: [a_i, (rA - d) x a_i], B: [-a_i, -(rB x a_i)] |
| linear, locked joint | e_i . d with e_i fixed in the world, see "Units of k and beta" | A: [e_i, rA x e_i], B: [-e_i, -(rB x e_i)] |
| fixed i | a_i . qdiff(F_A, F_B) | A: [0, a_i], B: [0, -a_i] |
| hinge y, z | a_i . (x_B x x_A) with x_B, x_A the hinge axes | A: [0, a_i], B: [0, -a_i] |
| hinge limit, x | twist angle phi of B relative to A; inequality on lo / hi | A: [0, -w], B: [0, w], w = (x_A + x_B) / (1 + x_A . x_B) |
| hinge motor, w | (phi - phi^t) - speed h, abs(lambda) <= maxTorque, never regularised | same as the limit |
| cone swing, y and z | tilt vector t = angle(x_A, x_B) u, u = normalize(x_A x x_B), in the axes a_y, a_z; abs(t) <= swing | exact gradient of t . a_y and t . a_z |
| cone twist, x | twist of B relative to A after removing swing, inequality | same w as the hinge limit |

The travel of a slider is the position of B along a_x, the *negative* of C*_0, so `sliderLimit` [lo, hi] bounds C*_0 to [-hi, -lo]. A limit
with two ends is one row: the end nearer to the value at x^t is active for the whole step. phi is wrapped about the middle of its range.

The two swing rows share a vector multiplier. With raw = k t + lambda, Eq. 13 becomes the projection lambda+ = raw max(0, 1 - k swing / |raw|).
A scalar multiplier along u fails: u flips where the axes align, and the force left over from an impact then throws the limb from side to side.

lamLin / kLin / c0Lin hold the linear rows (of a locked joint: lamLin in world axes, kLin = along, across, across, and the load direction n in
lamLin.w, kLin.w, c0Lin.w); `mass` holds mu, and since hard rows have no k*, `stiffLin` and `stiffAng` hold their running means F and M (of a rope or
rod: `stiffness` mu, `damping` F); lamAng.xyz / kAng.xyz the angular rows in the slots named above; lamAng.w / kAng.w the motor.
Joints evaluate C* at the current iterate, not by Taylor expansion. Locked linear rows add the geometric-stiffness diagonal from
d2(R r)/dtheta2 = 1/2 (theta (theta . r) - r |theta|^2), which long tensioned chains need.

### Springs, ropes, rods

C* = |pA - pB| - rest, n = d / |d|. `spring`: soft row, damping adds c/h n n^T to H and the matching force from x - x^t. `rod`: hard row.
A winch (`setReelSpeed`) changes `rest` by speed h in every substep, after c0 has been measured, so that alpha forgives old errors and never the winch's own way.
The damping force acts along n only. `rope`: hard row with lambda >= 0 (tension only; positive C means too long). Geometric stiffness lambda/|d| (I - n n^T) enters through its diagonal.

### Tetrahedra

Stable Neo-Hookean: E = V [mu/2 (|F|^2 - 3) + lambda/2 (det F - 1 - mu/lambda)^2]. The deviatoric part is an ordinary energy. The volumetric
part is a finite-stiffness row on det F and uses the Eq. 16 ramp, in the form k (det F - 1) - mu, which leaves the rest shape free of stress at
every k and equals the energy above once k = lambda. The 3x3 vertex block is mu V |g|^2 I + k V (dJ/dx)(dJ/dx)^T, always SPD.

`damping` is a time in seconds and scales the stiffness. It acts on the change since x^t of the Green strain, sym(F^T dF), and of det F, not
on the vertex displacements as in VBD, which would also brake bodies that merely fall. With a = (F^T dF + dF^T F) g:

    f -= V (damping / h) (mu F a + k (cof F : dF) dJ/dx)
    H += V (damping / h) (mu (|g|^2 F F^T + (F g)(F g)^T) + k (dJ/dx)(dJ/dx)^T)

### Bending

A bend element (`BendDesc`) is a weighted sum s = sum w_i x_i of up to four particles, sum w_i = 0, held at zero by E = k/2 |s|^2 + k d / 2h |s - s^t|^2.
(-1, 2, -1) along a thread is its curvature times the squared spacing, (1, -1, -1, 1) on a cell its twist times the area. Being quadratic it needs no angles, and the
block is exact and SPD whatever the shape:

    f -= w_i (k s + (k d / h) (s - s^t))
    H += w_i^2 (k + k d / h) I

It has no dual variable and no ramp: there is nothing to hold exactly, and k is small beside M / h^2 of all but the stiffest sheets. An element ends with the first of its two *guards*, the
springs it lies on, and with any of its bodies. `clothBending()` derives k from the flexural rigidity B in N m: B dv / du^3 for a thread that stands for a strip dv wide, 2 B / (du dv) for a cell
(a plate whose Poisson ratio is 0). A clamped strip then sags like the elastica, within 1.5% at 8 vertices along it and 0.4% at 16, at whatever grid (`tests/unit/cloth.test.ts`).

On the GPU the elements lie in the buffer of the tetrahedra behind the last one, at `tetCount + i`, with a layout of their own (`BEND`, `wgsl/bend.wgsl`) and the tag `ADJ_BEND`. Only the
primal kernel and the colouring look at them.

### Air

Surfaces with `air` feel the wind and, without any, the resistance of still air. For every triangle of area A with unit normal n, u is the wind at its centre minus the
mean velocity of its vertices, and the force on it

    F = rho/2 A |u| (1.2 (u . n) n + 0.03 (u - (u . n) n))

that of a plate that faces the flow and, at small angles of attack, a lift that grows with the angle. A third goes to each vertex, as a change of velocity before the
substep. Its impulse c u, c = h rho/2 A |u| 1.2, is bounded by c <= m_t, where m_t is three times the least share that a vertex of the triangle has of its mass, shared out equally among
its triangles. Then sum_t c_t/3 <= m_i at every vertex, so seen from the air the energy of the sheet never grows, however light it is and however long the step (`tests/unit/cloth.test.ts`). A
drag that is implicit in the usual way would be as stable, but passes on only c / (1 + c / m_t) and takes force from a light sheet that is held fast. Here it feels all of it while c < m_t (silk of
60 g/m^2 in a wind of 8 m/s: from two substeps on), and a falling one reaches its terminal speed whatever the step. The change is added to the velocity of the substep before as well, since the initial guess takes the difference for the work of the solver.

The wind at a point (`src/sim/air.ts`) is `SolverParams.wind`, swelling by about a fifth, plus six waves from 8 m down to 0.75 m, each moving at right angles to the direction in which it varies, which
makes the field free of divergence. Their strength follows the cube root of the length, 0.15 of the wind's speed (rms) along each axis in all. They are carried along by the wind: `Params.drift` is the sum of wind times dt since
the world began, rather than wind times time, so that a wind that changes does not sweep the pattern past the cloth. `drift` and `time` are set for every tick, before the uniform is uploaded, and so belong to the moments
of the history: a world that goes back meets the same gusts again. `SceneRuntime.setWind` is an edit like all that scripts do; when the world goes back the wind of that moment comes back too, while what
visitors set through `setParams` stays.

`passes/air.ts` makes two dispatches: `air.wgsl` finds the push on every triangle that is neither torn nor dead, from one state of all velocities; `air_gather.wgsl` adds them up for every vertex, always in the same
order, so no atomics and no rounding to integers are needed. The formula of the wind is generated from the table that the reference solver uses. Without such a surface there is no pass, no kernel
and no upload per tick. Air knows no lee: both sides of a closed skin are pushed.

### Inertial target, initial guess, velocities

- The angular target is the vector h w', and w = r / h afterwards, both exact, see "Rotations". The first-order forms of Eq. 20 and 21 lose 0.35% of the
  spin per step at 10 rad/s. The GPU keeps q only and takes r as the logarithm of q (q^t)^-1 without dropping its sign, so turns up to 2 pi are told apart.
- w' is w after a step of free rotation, J w' + h/2 w' x J w' = J w - h/2 w x J w in the body frame, solved with three Newton steps
  (`src/cpu/gyro.ts`). Without it thrown bodies neither tumble nor precess.
- Initial guess x = x^t + h v + h^2 s g with s = smoothstep(clamp((v - v_prev) . g / (h |g|^2), 0, 1)). VBD uses the clamped ratio itself,
  whose kink at 0 feeds the noise of resting bodies back into them.
- Post-stabilisation: the main solve runs with alpha = 1, velocities are taken, then one primal sweep with alpha = 0 and no dual update.

### Colouring

Priority = hash(body index) rather than the raw index, which shortens dependency chains. Each round, a body whose colour clashes with a
higher-priority neighbour takes the lowest colour not used by higher-priority neighbours. Colours persist between steps. After the rounds,
bodies still in conflict, or with colour >= `colorLimit`, go to the Jacobi bucket (colour 31), whose results are written to the scratch half
of `poses` and copied back after the whole bucket is solved, as the paper's double buffering does. Every other colour updates in place.

`colorLimit` is the largest number of colours needed in the last 16 ticks plus 2, since each one costs a dispatch per iteration whether it is used
or not. In the first 16 ticks it is 4 above, and 31 until two counts are known.

### Dispatches

A tick has substeps x iterations x (colorLimit + 2) primal dispatches, so in small scenes their number counts and not their size. Browsers check
every indirect dispatch with a dispatch of their own. Where the CPU knows that no more than 32 workgroups can be needed (`passes/dispatch.ts`: up
to 2048 bodies, some 60 colliders for contacts), it sends them all and the surplus returns at once. Larger scenes use the counts found
by the GPU. In a settled machine of 45 bodies (4 substeps of 10 iterations) this left 487 direct dispatches per tick of 146 direct and 445 indirect ones.

The primal kernel is compiled twice, with and without joints, springs and tetrahedra (`override LINKS`). A scene of loose bodies runs the second, which needs
fewer registers and so keeps more bodies in flight.

## The past

`src/gpu/history.ts` keeps the last seconds on the GPU: 30 s at most, or what 256 MB hold (96 MB where the adapter offers no buffer of 1 GB). Every tick leaves
36 bytes per body (position f32, rotation 60 bits, velocities, load and error f16, and whether the body is dead) and one bit per joint and spring, broken or not.
That is all it takes to show the tick again. It is grouped in *segments* of 8 to 32 ticks, as few as leave room for 30 s, each a buffer of its own that begins with what the solver needs besides: multipliers,
stiffness and running means of joints (96 B), springs (16 B) and tetrahedra (4 B), and the contacts, reduced to what the narrowphase reads of a previous step (128 B a
manifold). 800 bricks with 2,400 welds reach 30 s; 6,000 blocks with 36,000 manifolds about 10 s. Segments are allocated while the world runs and used in turn once the
memory is full, and never before the device has confirmed them: a submit that touches an invalid buffer is dropped, the tick with it.

Each tick also has a `Moment` on the CPU: its uniform, the solver parameters, a snapshot of the roster, and the *edits* since the tick before (spawns, cuts, blasts,
velocities and motor speeds set by scripts) as functions that can be applied again. How long every wound rope was is noted as
a number, since a winch goes on turning between edits.

`SimWorld.past.show(t)` unpacks two ticks into `posesPrev` and `posesCurr`, and the latter into the live buffers too, so that picking works. Nothing is lost by it.
The next step or edit makes the moment on show the present (`GpuWorld.goBack`):

1. The solver's state at the start K of the segment comes back, with the bodies as they were then. The anchors of the old contacts are relative to x^t of the last substep, which
   follows from v = (x - x^t) / h.
2. The last ticks before the moment T, at most ten, run again. In scenes of up to about a thousand bodies that is all of them since K, so forces are what they were. Each begins with the recorded poses, velocities and broken links of the tick before, its own uniform and
   its own edits. So nothing can drift; only forces, friction and stiffness are found again.
3. The recorded bodies and broken links of T replace what came out, which differs from them by rounding and by the order of the contacts.

Solver parameters are not part of the past: the world goes on from T with those that are set now. Broken links hold again, and their masses follow (`LinkMasses.forget`). Link
slots freed by removals are not used again while the history reaches back to them, because half of a link's description exists only on the GPU. Worlds without
`past`, the figures of the Lab, run forwards only. `tests/gpu/history.test.ts` compares runs resumed from the past with the original.

`src/app/clock.ts` is what the visitor feels of it: glides between speeds, slow motion, winding back, the bar, undo (`Past.mark` before every stroke of a tool), and the
replay that is filmed. `src/app/hint.ts` tells about it once, when a lot has just been broken. A scene script sees `SceneRuntime.tick` jump back; what it
keeps in `SceneBuilder.memory` goes back too.

## The guided tour

`#tour` starts it. `src/app/tour/stops.ts` says what happens: a stop is a scene and a list of beats, and a beat is a caption, a camera move, a pace, perhaps a
return to an earlier tick with another solver, and the tick that ends it. No beat ends before its caption can have been read, and none waits forever for a
slow computer. `player.ts` runs the beats and knows the application only as `TourHost`, which `stage.ts` implements; so the tests run the whole tour on
a clock of their own. Three things make it seamless: `App.getReady` builds the next world and compiles its solver behind the present one, `App.load` takes it
from there, and the last picture of the old scene lies over the new one until that has been drawn, and dissolves. Whoever touches the scene has it: the tour
gives back camera, pace and panels and offers to go on. Phones, and cards that would not keep up by the time that a tick takes, get smaller scenes.

## Broadphase tree

Colliders sorted by 30-bit Morton code of their centre form the leaves of a complete 4-ary tree: level 0 is `bvhLeafCount` leaf boxes, node j
of level l+1 bounds nodes 4j..4j+3 of level l, the root is last. It is a linear BVH (the paper cites LBVH, Lauterbach et al. 2009) whose topology
is implicit: no parent pointers, one dispatch per level, no cross-workgroup atomics ordering, and stackless traversal by index arithmetic.
Padding leaves hold an inverted box and `leaves[i] = NONE`. Nodes are `Aabb`.

The leaves are sorted every fourth tick (`SORT_EVERY` in `src/gpu/engine.ts`) and whenever bodies come, go or are moved from outside. In between,
the tree is refitted in the old order, which costs 2 or 3 dispatches instead of up to 24 and finds the same pairs. The order only decides how tight the
nodes are, and in four ticks few bodies get further than their own size.

The table that finds last step's manifold of a pair is as large as the number of manifolds needs, not as large as its buffer: word 0 holds the mask,
two to four slots per manifold follow (`manifold-hash.wgsl`).

Planes are not in the tree. Every collider is tested against every plane in the narrowphase. The box of a hull is that of the box around it in its own frame.

### Hulls

A collider has no room for a hull. Its `hull` and `sizes` lead to a record of corners, planes, edges and triangles (`packHull` in `src/math/hull.ts`, read
through `hull.wgsl`). The records lie behind the colliders in their buffer, since kernels that read colliders have no binding left, and once more in
`RenderWorld.hulls`. Every different hull has one (`HullTable`), those of the scene first. Behind them is half a megabyte for bodies made at run time. When it is used
up, `GpuWorld.keepHull` moves the records of all spawned bodies that are there together and tells their colliders and visuals, so **the place of a hull may
change between two frames**. If that does not suffice, the oldest bodies with hulls go, as they do when all slots are taken. The history keeps descriptions, not
records: whoever comes back with an earlier moment gets a record anew (`enlist`).

`raycast.wgsl` leaves `rayHull` to its importer: `ray_hull` with the records at hand, `ray_no_hull` without. Picking has a kernel of its own for worlds with hulls,
compiled with the first of them (`WorldBuffers.holds`).

Pairs (i, j), i < j, are emitted when the AABBs overlap, at least one body is dynamic, bodies differ, families differ or are zero, and
group/mask agree both ways, and the bodies are not in each other's exclusion list (the exclusion CSR in the adjacency buffer: every joint
without `collide`, as long as it holds). The CPU builds these lists from all joints and the GPU, which alone knows what is broken, strikes entries
out (`exclusions.wgsl`). The narrowphase receives only pairs worth testing.

## Cylinders and hulls

`src/cpu/convex.ts` and, in the same order, `wgsl/late/convex.wgsl` with four kernels: `narrow-hull` (hull against hull and box), `narrow-cylinder` (against
box, hull, cylinder), `narrow-round-convex` (ball and capsule against both) and `narrow-convex-plane`. They read the list of pairs that are not box against
box, like `narrow-round`, and return at once from pairs of others. None of them is compiled or dispatched before the first collider that needs it is
in the world (`WorldBuffers.holds`).

- **Normal.** For every pair of features that can meet there is one candidate direction: a face, two edges whose arcs cross on the sphere of normals, the side
  of a cylinder and an edge or corner, its rim and an edge, two rims. Every candidate is measured on the whole shapes and the one with the largest separation wins,
  after a small handicap for all that are not faces, so that a direction that is a little off costs a little accuracy and never lets anything through.
- **Points.** What supports the shapes along the normal is a polygon, a disc, a line or a point. Polygons are clipped as those of boxes are. A cylinder that lies
  touches along a line, at its true radius, so it rolls like a capsule. A cap stands on four points that are fixed in it, a quarter turn apart; when it is tilted by more
  than half a millimetre across, the lowest point of the rim replaces the nearest of them, so that a coin rolls around its rim and does not wobble like a square.
- **Hulls** have up to 32 corners, in a frame at their centre of mass along their principal axes (`placedHull` in `src/math/hull.ts`). Corners, faces, edges and triangles are a
  record of about 2 kB. The records lie behind the colliders in the same buffer, because the kernels have no binding left, and once more in a buffer for the
  renderer. Equal hulls share one record.

## Pipelines

There are about a hundred, and a visitor should not wait for one that is not needed. `kernel()` (compute) and `drawing()` (render) return a `Pending`
at once (`src/gpu/compile.ts`). It is compiled in the background, one at a time and by `rank`, unless somebody calls `now()`, which puts it at the end
of the urgent line. The order in which things are asked for is therefore the order in which they become possible:

1. `Renderer.open` and `Renderer.prepare`: what a frame of the scene takes with the present view settings.
2. `GpuWorld.open`: every buffer of the world, so that `world.render` can be drawn, and the kernels that a tick takes with the links and planes the scene
   has (`needs()` of each pass). `world.ready` resolves when they are there.
3. In the background: picking, statistics, fields, editing of links, the other kinds of links, marks, the picture without antialiasing.

Whoever encodes asks `areCompiled(needs())` first. What is missing is asked for and either left out for now (a mark, bloom, a measurement) or done later in
the order of the calls (`GpuWorld.edit`, a pick, a field); time stands still while a kernel of the tick itself is missing. `create()` of both classes
waits for everything, for tests and tools. The traced lighting is compiled, and its code fetched, only when it is turned on.
The shaders in `src/gpu/wgsl/late`, for hulls, cylinders, cloth and wind, are a file of their own too. A kernel that is `late` fetches it before it is compiled, and
every world does once it runs, so that they are there when somebody sets down a gem without a line.

## From click to scene

What a visitor sees, in this order. `node tools/film.mjs <directory>` films it, `tools/start.mjs` fails when the order is broken.

1. **The page as it will be.** `tools/build/page.ts` renders the interface for a phone and for everything larger while building (`src/ui/still.tsx`) and writes it into
   `index.html` with the styles; a line of script picks one and sets the theme before the first paint. Preact takes the elements over as they are. The two
   fonts of the first view are preloaded and block, so that no text is set twice.
2. **The device**, which the head of the page asks for before the application has arrived (`src/gpu/request.ts`, taken over by `device.ts`).
3. **A drawing of the scene** (`src/app/sketch.ts`): the scene is built while the device is on its way, and the processor draws it in ink, from the camera
   that the visitor can already turn. Clicks of a tool on it are kept and act on the scene.
   Solver and renderer are a file of their own (`src/app/engine.ts`), so that a slow connection does not hold this up.
4. **The scene**, as soon as the renderer has its few pipelines, arriving piece by piece; the drawing stays under it for a moment as a plan. `App.reveal` is
   its clock. Firefox compiles on the thread that shows pictures, so there compilation rests meanwhile (`CompileQueue.keepClear`).
5. **Time runs** when the tick has its kernels. If that takes longer than the arrival, a line at the top of the window says how far it is.
6. The rest in the background: pipelines not needed yet, then the parts of the interface that open on a click (`src/ui/later.tsx`). The Lab and the traced
   lighting come when they are wanted. A pointer that rests on a scene in the list has it built ahead (`AppActions.prepareScene`).

The old scene stays up until the next can be drawn. A lost device goes through 4 and 5 again without an arrival.

There is no service worker. GitHub Pages lets browsers keep every file for ten minutes and then ask with its ETag; the names of all files but `index.html`
contain a hash. A worker would save a second visit those questions, about one round trip, and could keep somebody on an old version for good.
Compiled pipelines are cached by the browser itself where it can.
When a part that is fetched later has gone with its version, the page loads itself anew, once (`src/main.tsx`).

Without WebGPU, `src/app/paper.ts` lets the CPU solver play a small scene, drawn like 3, above the list of browsers that will do.

## Render data

`VisualInstance` (64 B): `lp: vec4f` local position, `lq: vec4f`, `dims: vec4f`, `body: u32`, `shape: u32`, `material: u32`, `flags: u32`.
Shapes 0-4 and 7 as SHAPE_*, 5 torus, NONE hidden (6 is a coil spring, which only the renderer knows). dims: box half extents; sphere (r); capsule and cylinder
(r, halfLength); torus (R, tube); hull (4 times the place of its record in `RenderWorld.hulls`, in vec4f, + a class by its number of triangles; bounding radius; 1,
which the arrival of a scene scales).

Hulls have pipelines of their own (`wgsl/instance_hull.wgsl`, `hull_lit.wgsl`), whose vertex shader pulls triangles from the record: one indirect draw per view for
each of three classes, up to 12, 28 and 60 triangles. The fragment shader rounds the edges a little, for which every triangle in the record names the faces
beyond its sides. These pipelines, and the rays that know hulls, are made when `RenderWorld.hulls` is first there, and until they are compiled the
picture does without hulls. Worlds that never have any pay for neither.

`Material` (32 B): `color: vec3f` linear, `roughness: f32`, `metalness: f32`, `emissive: f32`, `pattern: u32`, `sheer: f32` (0.42 unless the scene says otherwise).

The renderer interpolates `posesPrev` and `posesCurr`, so motion stays smooth on 120 Hz and faster displays.

The internal picture has the resolution of the canvas times `renderScale`, but at most 6 million pixels unless `renderScale` is above 1 (`internalSize` in
`src/render/math.ts`). With 4x antialiasing it takes about 90 bytes per pixel, or 155 with traced lighting, plus 50 MB for the shadow cascades that traced
lighting does without. If the memory does not suffice, the renderer goes on with half the pixels and calls `Renderer.onShortage`.

### Arrival of a scene

`FrameInput.reveal` is the time since a world was first shown. Until `REVEAL_SECONDS` (`src/render/reveal.ts`) its pieces come down to their places in a wave
from the ground up, while the grid is drawn and the light comes up. `wgsl/reveal.wgsl` moves the instances, springs and skin vertices as they are resolved
for the frame, so shadows, occlusion and rays follow by themselves, no pass is added, and the bodies themselves never move. `Renderer.setWorld` takes the
extent of the scene, which sets the order of arrival. The picture of the previous scene fades over the first pieces of the next.

### Colours for load and error

Loads and errors differ by powers of ten from scene to scene, so the ramps for them are fitted to the scene (`scale.ts`): 0.4 s apart, up to 4096 values of
`bodyInfo` (64 KB) are read back, and the ramp glides to the span between their 5th and 95th percentile. A span that still fits stays, so that the legend is
quiet. `Renderer.span` gives it to the legend. Nothing is read in the other colour modes.

### Light between neighbours, and the glossy sheet

`wgsl/ao.wgsl` finds the horizons that hide the sky, at half resolution. Every sample that raises a horizon takes a slice of the arc, and what the
picture of the previous frame (`scene`, which is still there) shows at that place is the light that comes from the slice. So a red wall reddens the paper before it,
and since that picture has this light in it already, light bounces more than once; after `BOUNCES` identical frames it has settled. No pass, texture or
sample of depth is added for it, only a look at the normal and the colour of the samples that count. Colour modes that stand for data leave it out.
On the ground the same kernel sends one ray through the depth buffer (14 steps, `Quality.occlusion` 1 only) for a faint reflection. Both go through the blur
and the upsampling that the occlusion needs anyway, into the 8-bit texture `bounce`.

The lit pass writes `toPicture()` of its radiance (`wgsl/common.wgsl`), roughly what the eye would call evenly spaced, so that the hardware's average over four samples
gives an even edge between bright and dark. Whoever reads the scene texture calls `fromPicture()`.

`wgsl/shadow_coarse.wgsl` keeps the highest caster of every 32 x 32 texels of the shadow maps. Pixels with nothing above them, most of the ground, are done after
a few looks at it, and the time goes into a wider search where thin things may cast a shadow.

`FrameInput.quality` (`Quality` in `src/render/types.ts`) turns down what a frame costs without touching `ViewSettings`: a share of the internal
resolution, half the samples and a quarter of the texels for shadows, one direction instead of two for the occlusion, fewer particles.

### Cloth

`src/render/surfaces.ts`. `wgsl/skin.wgsl` places the vertices, adds up smooth normals and lists what can be drawn whole. Each triangle becomes four small
ones on a curved patch (nine for soft bodies), in every pass alike, so that folds and their shadows are round.

A triangle that has lost one of its threads (`tearSprings`) goes on a second list, and that list is the size of three indirect dispatches: while nothing is
torn they do nothing, and in worlds without cloth they are not even compiled.

1. `skin_torn.wgsl` `weigh` and `settle`: which way the two families of threads run through each vertex, as metres per unit of u and v, averaged over the
   edges that still hold. A vertex that hangs on nothing keeps the directions it had.
2. `skin_pieces.wgsl` cuts the triangle at the middles of its broken edges. Every corner carries its share along at rest size, by its own threads and never
   by the position of what it has lost. A thread stretched to 1.6 times its length next to a broken one counts as broken. Where all three are gone the
   shares meet in the middle of the longest edge, the diagonal of the cell, so that a rip along a thread has a straight border half way to the next.
   As long as the halves are less than about a tenth of a cell apart they share their border, so a cut cannot be seen before it opens; then
   a few loose ends come out. The middle of an edge depends on nothing but the edge, so pieces and whole triangles meet without cracks.
3. The pieces are drawn with `drawIndirect`: depth, shadows and light. They are 16 B a vertex: position, triangle and place in it.

Rays (`trace_place_pieces.wgsl`) have one record per triangle: whole if one thread is gone, what is left between two corners if the third has parted. Pixels
that show a piece carry the corner it hangs on in their key and find normal and motion there. Picking still passes through torn triangles.

`wgsl/fabric.wgsl` makes the surface look woven, in metres by `SurfaceDesc.size`; without a size there is no weave. Threads are 2 mm apart (roughness 0, silk) to
6 mm (roughness 1, canvas), a little coarser than life, and fade before they are finer than two pixels; from further away uneven dye remains. The gloss
follows the threads (Kajiya and Kay 1989) and is gone on rough cloth. A hem of 16 mm runs along the outer rim, never along a tear. `MaterialDesc.sheer` is the
share of light that comes through, coloured by the pigment. Behind a second layer nothing comes through, since a shadow map does not tell cloth from a wall.

### Impacts

What strikes and what gives way in a tick is a list of 256 records (`src/gpu/passes/impacts.ts`, `wgsl/impact.wgsl`), rewritten every tick, mostly empty.
The particles read it on the GPU as `RenderWorld.impacts`; the sound gets a copy a few frames later from `SimWorld.takeImpacts()`. Nobody looks for impacts
until `SimWorld.watchImpacts` asks for them, and the kernels are compiled only then.

- A contact is an impact if it carries a force and its sides approached each other when the substep began: J dot v^t > 0.25 m/s + |g| h. What rests or
  slides has no such speed, however large its force. The kernels run before `velocities` is rewritten, so nothing has to be kept for this.
- impulse = lambda_n h, energy = impulse times the mean of the speeds before and after. A blow that takes several steps gives several records that add up.
- The first 192 slots belong to contacts. Each candidate goes for the slot given by the hash of its lighter body, with one `atomicMax` on its energy and
  index. So the strongest of all always gets one, and thousands of candidates cost no more than one operation each: one dispatch over the manifolds per
  substep, where the solver makes 2 x iterations x colours, and one over the slots.
- The other 64 are for joints and springs. The kernels that break or cut a link write its index into `breaks`, so nobody has to search for them.
- What a body is made of (`src/sim/matter.ts`) follows from its look and density. Records carry it together with the material.

### A scene that leads the camera

An option of a scene is a number, so that links, saved worlds and sliders need to know only one kind. With `live` the scene's script follows it through
`SceneRuntime.options` while it runs; any other change builds the scene anew.

A scene may list `shots` (`SceneBuilder.shot`): a view, fixed or travelling with a body, and a cue, which is a body that has moved some way from where it was
built. The world copies the positions of these bodies (`src/scene/shots.ts`, at most 16) into its regular measurement and offers them as `SimWorld.watched`.
`src/app/director.ts` picks the latest shot whose cue has come and swings the camera over. Cues lie in the scene and not on the clock, so the camera keeps up with
slow motion, goes back when the scene does, and waits if the visitor stops the machine. Any move of the camera by hand ends it (`OrbitCamera.lead`), the way
home takes it up again, and with reduced motion the view of the whole stays.

### Two worlds in one picture

`src/app/compare.ts` names what the second world does differently, `src/app/twin.ts` makes one `SimWorld` of the two. `TwinWorld` steps both in the
same call and passes every edit on to both, so tools and scene scripts know nothing of it; slots are handed out in the order of the calls, which
gives a body the same number in both. A pick asks the world on whose side of the divider the ray lies. Statistics, parameters and the camera's
companion are those of the first world. Every sixth tick the poses of both are copied in one go to measure how far the bodies have come apart.

`Renderer.setWorld` takes the second world, `FrameInput.split` the place of the divider. One command buffer then holds culling, prepass, shadows,
visibility and the lit pass twice. Everything transient is used again: instance and draw lists, skins, shadow maps, screen-space textures,
render targets. What the second world needs of its own is a copy of the uniforms and its bind groups, 2 KB. Between the two, `copyBufferToBuffer` puts
its uniforms in the place of the first ones.

Each world is scissored to its strip of the targets. `Frame.region` holds that strip for the compute passes: with a margin of 128 pixels, because
occlusion looks up to 110 pixels far, and without it for the last pass, which leaves the visibility of both side by side for the overlays. The
first world stores its multisampled colours, the second goes on from them and resolves the picture of both. So each side is to the pixel what the
whole picture of its world would be (`tests/gpu/split.test.ts`). With one world the commands are the same as before, and the only addition is
a comparison with `region` per pixel in five compute shaders. Traced lighting keeps a history of one world and is off meanwhile.

The names of the two sides are text on the page. In films and stills `split-titles.ts` draws them into the picture.

### Machines that visitors drive

`SceneDef.keys` and `SceneDef.controls` say which of two sticks and a button a scene listens to, and what they do there (`Controls` in `src/scene/types.ts`).
Scripts get `SceneRuntime.input` and turn it into motor speeds, winches (`setReelSpeed` on a rope or a rod, which holds a load without creeping: a motor at
speed 0 gives way by a fraction of a millimetre per second) and magnets (`grip`: `src/app/grips.ts` sends a ray from the face of the magnet, in its own frame,
and welds what it finds within reach). `src/app/chase.ts` keeps the camera behind a body followed with `follow(body, true)`; whoever turns the view has it for
as long as the hand is on it and a few seconds longer. `tests/machines.ts` drives a scene on the CPU solver.

### Dust, chips and sparks

`src/render/particles.ts`, `wgsl/particles*.wgsl`, fetched and compiled in the background. Rings of 4096 puffs of dust, 2048 chips and 1024 sparks, written by
the GPU from the list of impacts, in the encoder of the tick itself (`SimWorld.onTick`, `Renderer.tick`).

- A particle is written once and never again. Where it is at any moment is a formula of how it set out: air drag and sinking for dust, parabolas with up
  to four bounces for chips and sparks. So slow motion, pausing and going back in time only need another moment (`FrameInput.moment`), and a frame reads
  the particles without moving any. When time goes on from an earlier moment, `forget` strikes out what set out after it.
- A blow asks for dust, chips and sparks by substance, energy and speed. `settle` weighs what all blows together ask for against what fades meanwhile,
  so a ring never overtakes itself and a long collapse gets as much as a short one per second. `Quality.particles` scales the same share.
- Chips are instances behind the visuals and springs and share culling, shadows, occlusion and shading. Under traced lighting they take the light of the ground
  below them and cast no shadow.
- Dust is lit once per puff (one shadow map lookup), gathered at half resolution with weighted blending, so without sorting, and laid over the lit picture by
  depth. Each puff counts by the way the view passes through its ball before it meets something solid, which leaves no edges.
- While nothing has been thrown up for six seconds none of this runs. The heads of the rings come back a few frames late, so a first blow shows its dust after
  about 50 ms.
- Off in the Lab, whose figures are diagrams, between two worlds in one picture, and at first for visitors who prefer less motion.

The tools answer by themselves (`Tools.onDeed`, `App.answer`): a ring drawn on the surface for a third of a second (`src/app/marks.ts`, in real time, so also
while the world stands still), a sound, and dust from a blast or from what is removed.

`src/app/input.ts` adds up what comes from the keys, the pads on the screen and a gamepad. `controlsOf` (`src/app/levers.ts`) says in words what the keys of a
scene do, also for one that has no `controls`; the interface and the gamepad go by its answer (`AppState.controls`). The arrows are the second stick if a scene
lists one of them, otherwise the same as W A S D. `src/app/gamepad.ts` reads the pad that was touched last, takes out the dead zone, ignores buttons that were
already down when it appeared, and knows by its name what is printed on it. Sticks and triggers that a scene leaves alone move the camera. `src/ui/Helm.tsx`
shows keys or sticks beside the dock, `src/ui/DrivePad.tsx` puts a round pad or a lever under each thumb.

### Traced lighting

`ViewSettings.lighting = 'traced'` replaces shadow maps and screen-space occlusion by rays (`src/render/traced.ts`, `trace-scene.ts`,
`wgsl/trace_*.wgsl`). Worlds without a tree (`bvh: null`) keep the raster path.

- Rays meet what is drawn, where it is drawn. Every visual, spring and surface triangle gets a 48 B record per frame at its interpolated pose.
  From the broadphase the renderer takes only the order of the leaves; it refits boxes of its own over the records. Whatever has no collider of
  its shape (tori, decoration, springs, cloth, skins, a cylinder that collides as a ball) goes to a second, smaller tree, sorted every 40 frames and refitted every frame.
- A pixel's sun ray points to a random place on the sun's disc. A sky ray is cosine-distributed with a uniformly random length up to `skyReach`,
  so the chance that an occluder at distance t counts falls linearly from 1 to 0. The ground plane is intersected analytically.
- Averages follow the surface (record now, record then), not the screen, and are as long as the light allows: every box carries how far its content
  moved, every ray reports the fastest one it met, and that caps the number of earlier rays that count.
- Filters reach as far as the penumbra is wide (distance of the caster times the size of the sun) and retreat as rays add up. After 250 rays per
  pixel the picture is the unfiltered average and no more rays are sent, hence `Renderer.settleFrames`. `FrameInput.still` tells that nothing
  moves, which allows four times as many rays per frame.

## Exercises

Seven small puzzles stand at the end of the list of scenes. An exercise is an ordinary scene of the catalogue with a goal. Three files make one: `src/exercises/info/*` says what the list of scenes shows, which tools there
are and how often, and what counts for the marks; it is on the page from the start. `src/exercises/works/*` builds the scene and has the judge; all of them
come as one file when the first exercise is opened (`fetchExercises`). `tests/play/plays/*` has solutions, and tricks that must not work.

- The judge is a function of the places of up to 32 bodies (`SceneDesc.watch`), which come back with the statistics every other tick and a few frames late, of
  the strokes so far and of its own notes. It never waits for the graphics card. It answers how far things are, 0..1, and whether it is done or lost.
- Notes, result and score lie in `SceneDesc.memory`. Strokes are kept with their marks (`Past.mark`). So all of it goes back when time does: a ball that has been
  taken back has not been thrown, and what counts is the run that stands in the end.
- `src/app/referee.ts` hands out the tools and asks the judge. `Tools` asks it, as `ToolRules`, whether a stroke is left, whether a body may be touched, and whether
  pieces may be placed while time stands still. `permitted` keeps parameters of the solver as they are, also those in a link.
- The best results are in `localStorage` under `avbd.exercises` and go nowhere else. `&beat=12.3` in an address is the result that a friend asks to beat.
- `tests/play/cpu-hand.ts` plays with the real tools, camera and referee on the reference solver, some hundred times faster than a browser without a graphics card.
  `CI=1 node tools/exercises.mjs [id]` performs the same plays with pointer events in a browser.

## Sound

Off until the visitor switches it on; before that nothing is loaded and no audio device is opened. `src/audio/strikes.ts` turns the impacts of a tick into
strikes: loudness from the energy (4.4 dB for ten times as much), place from the camera, the ten loudest one by one and the rest as one rumble. A body that
has just struck rests for 0.07 s. `synth.ts` plays them on the audio thread (`worklet.ts`), all of it computed there and nothing recorded:

- A struck solid is a bank of up to eight resonators, driven by the change of a contact force that rises and falls like sin^2. Frequencies, decays and the
  duration of the contact follow from substance, size and speed (`timbres.ts`). Noise bands and gliding sines add crumbling, cloth, air, floors and blasts.
- 48 voices; the quietest gives way within 4 ms. A small room, a highpass at 32 Hz, then a slow compressor and a limiter that knows the next 160 samples, so
  that no peak passes the ceiling and a thousand bricks are a deep rumble. In slow motion everything is lower and longer.
- `Synth` needs no browser. `tests/unit/audio.test.ts` renders with it and checks levels, offsets, decays, spectra and clicks.

## Keeping pace

- **Clock** (`src/app/loop.ts`): one tick is 1/60 s whatever the display does. A tick runs when the picture has used up the one before, so at 60 Hz every
  picture shows the state just computed. `Display` finds the true period in the rounded timestamps of the browser, and displays within 1.2% of a simple
  ratio to the tick rate (59.94, 120, 240 Hz) are treated as if they had it, so that every tick is shown for equally long.
- **Governor** (`src/app/governor.ts`): picks a step from a list of `every` nth refresh and `Quality`, best first. On a display faster than 60 Hz it gives up
  what cannot be seen and up to 28% of the pixels to reach every refresh, then every second one in full, and so on; below 60 Hz it goes down to half the
  resolution. It steps down only when pictures really come late, by as much as GPU timestamps say (or, without them, the time until the queue is empty),
  and up again one step at a time when there is room. A step at which pictures came late is left alone for 20 s, then 40 s and so on, which is what keeps
  it from swinging. A setting that the person touches by hand is out of its reach, and "Keep it smooth" switches it off. A picture that stands still
  for 12 frames is drawn at full quality. `tests/unit/governor.test.ts` runs it against a model of displays and graphics cards.
- **Size** (`src/app/sizing.ts`): options with `auto` in `SceneOption` open with as many bodies as fit into 6 ms of GPU time per tick. The time per body comes
  from an unseen trial of 2000 and then 8000 blocks (only once pipelines exist) and from every large scene that runs, and is kept in `localStorage` with the
  name of the card. A number from a link or a person always wins, and a chosen one never goes into a link.
- **Benchmark**: the address `#bench` times nine fixed scenes (`src/app/bench.ts`): GPU time per phase, cost of a tick in all with and without the direct
  dispatches of `passes/dispatch.ts`, cost of a picture, and frames per second without a display to wait for. `tools/bench-count.mjs` counts dispatches,
  workgroups, passes and bytes per tick, which needs no graphics card.

## Interface

Panels are Preact components that read the signals of `src/app/state.ts` and change nothing but through `AppActions`. Nothing in them runs per frame:
readouts follow `state.stats` eight times a second, curves are drawn at most twenty times a second and only while their canvas is on the page
(`src/ui/usePlot.ts`), and what has to move with the camera is moved by writing its `transform`.

- **Where things stand.** The scene has the window; the interface stands around its edges. Top left the scene: its name, one caption, the way to all others.
  Top right what is needed now and then: compare, share, everything else in a menu, settings. Below, time and tools in the middle, a line of numbers on
  the left, scale and axes on the right. Two panels open beside the scene, the list on the left and the settings on the right, and what belongs to the
  scene moves to the middle of what they leave (`--from` and `--to` in `styles/layout.css`). Small screens have one column, and sheets instead of panels
  (`styles/small.css`, `sheet.tsx`). What the camera has to keep clear of is read off the page by `src/app/clearance.ts`.
- **Tools.** The dock shows what plays with a scene; what builds one waits behind "Build". A tool is ready at the first press, and the second opens its
  options. An instruction is printed the first time only.
- **The camera.** Dragging empty space turns the view, and so does the right button, or Alt with the left one, wherever the pointer is; with Shift they move
  it, and the wheel zooms to what is under the pointer. A double click looks at a point, or on empty ground goes back to the opening view. `W A S D Q E`
  fly, unless the scene is driven with them. The small cross of axes turns the view by dragging, and a click on an axis looks along it.
  `src/app/input.ts` says at its top what every button, finger, key and stick does.
- **Going from scene to scene.** `state.coming` is the scene that has been asked for while another one is still there. Title and arrows go by it at once, so
  that every press counts, and the picture fades. Of a quick series only the last one is built. The list stays open where there is room beside it.
- **Dark and light.** Dark unless the visitor chooses otherwise, whatever the system says; the choice is kept as `avbd.theme` and holds for the article too.
  The colours of the renderer (`src/render/theme.ts`) and of the page (`styles/tokens.css`) are checked against each other and for contrast.
- **Newcomers** get one line, once: how to pull and how to look around (`guide.ts`). Everything else is in the tour, which nobody is asked to take.
- **Closing.** `linger.ts` keeps what has been closed on the page for the 0.15 seconds in which it fades. With reduced motion it is gone at once.

## Memory

A graphics card need not offer more than 128 MB in one storage binding and 256 MB in one buffer, 16 KB of memory for a workgroup and 8 storage
buffers and 4 storage textures for a shader. Every scene, at its largest settings too, runs within that. Most of a scene is contacts: 304 bytes for
each manifold, twice, as the tick reads those of the last one. `planCapacities` makes room for 7 manifolds per collider and for 2048 bodies that
visitors may add. What does not suffice grows (`GpuWorld.grow`), up to the largest binding the device offers, and beyond that the contacts that
do not fit are skipped, with a message that says so. With 128 MB, where the numbers below end, that is after 441 000 manifolds.

`node tools/memory.mjs` measures these tables on the least graphics card (`tools/fake-gpu.mjs`):

| Scene | Moving bodies | Buffers, MB | The largest one, MB | Bodies at the largest settings | Buffers, MB | The largest one, MB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Broken amphora | 331 | 10 | 2.6 | 601 | 14 | 3.7 |
| Breakable wall | 813 | 11 | 2.8 | 1,818 | 16 | 5.0 |
| Siege | 1,555 | 23 | 7.7 | 10,393 | 71 | 27 |
| Card tower | 126 | 14 | 4.6 | 301 | 15 | 5.0 |
| Ring wall | 6,017 | 38 | 14 | 110,081 | 377 | 134 |
| Masonry arch | 19 | 14 | 4.4 | 31 | 14 | 4.5 |
| Rows of pyramids | 8,010 | 48 | 18 | 200,020 | 441 | 134 |
| Domino spiral | 421 | 7.8 | 2.0 | 3,001 | 21 | 7.5 |
| Chain mail | 478 | 23 | 8.7 | 1,042 | 45 | 18 |
| Ragdolls on cloth | 11,964 | 85 | 27 | 57,464 | 352 | 123 |
| Tablecloth pull | 3,602 | 43 | 12 | 3,606 | 43 | 12 |
| Tearing curtain | 3,096 | 39 | 11 | 11,749 | 105 | 29 |
| Soft blocks through rollers | 750 | 9.1 | 2.4 | 1,250 | 11 | 3.2 |
| Flag on a bending pole | 1,520 | 25 | 7.6 | 1,520 | 25 | 7.6 |
| Walking linkages | 672 | 20 | 6.4 | 1,296 | 25 | 8.4 |
| Suspension bridge | 68 | 6.2 | 1.3 | 68 | 6.2 | 1.3 |
| Tower crane | 158 | 15 | 4.7 | 182 | 15 | 4.8 |
| Chain reaction | 701 | 20 | 6.8 | 3,301 | 34 | 12 |
| Tensegrity tower | 13 | 14 | 4.4 | 25 | 14 | 4.4 |
| Tumbling drum | 320 | 7.4 | 1.8 | 4,000 | 27 | 9.7 |
| Heavy pendulum | 51 | 14 | 4.5 | 51 | 14 | 4.5 |
| Hopper flow | 3,000 | 22 | 7.6 | 60,000 | 319 | 129 |
| Scaling test | 10,000 | 57 | 22 | 200,000 | 441 | 134 |
| Empty scene | 0 | 14 | 4.4 | 0 | 14 | 4.4 |
| The comparisons, computed on the CPU | up to 357 | 1.8 | 0.4 | | | |

The last seconds of a scene, to go back to, are not in the table: `historyBudget` grants them 96 MB, or 256 MB on cards with buffers of 1 GB.

The picture comes on top, with 4x antialiasing. Large windows get 6 million pixels, and up to 16 million if the visitor raises the resolution
(`internalSize` in `src/render/math.ts`):

| Window | Million pixels drawn | Raster lighting, MB | Traced lighting, MB |
| --- | ---: | ---: | ---: |
| Phone, 390 × 844 at 3× | 1.3 | 173 | 200 |
| Tablet, 1024 × 1366 at 2× | 5.6 | 573 | 848 |
| 1280 × 800 | 1.0 | 146 | 155 |
| 1920 × 1080 | 2.1 | 244 | 314 |
| 2560 × 1440 | 3.7 | 394 | 559 |
| Laptop, 1512 × 982 at 2× | 5.9 | 605 | 900 |
| 3840 × 2160 | 6.0 | 610 | 909 |

## Testing

- `npm test`: Node. Maths, collision, CPU solvers against analytic results, scene validity.
- `npm run test:gpu`: each pass in a real WebGPU device, compared with a brute-force or CPU reference; whole-engine scenes against the CPU solver.
- `npm run test:e2e`: the finished application in a headless browser: tools, camera, views, saving, a lost device; then `tools/start.mjs`, which opens the
  built page like a first visitor, also one who is quick, unlucky or without WebGPU. `tools/e2e.mjs` with a directory and
  `"scene=wall@60,200"` it takes pictures instead. `node tools/thumbnails.mjs [id ...]` renews the pictures in `public/scenes`.
  `BROWSER=firefox` before `node tools/tour.mjs` or `tools/e2e.mjs` runs them in Playwright's Firefox, which needs a Vulkan driver: Mesa's lavapipe will do.
- `npm run check:wgsl`: collects every shader the application creates, in all variants, and gives it to the compilers of the other browsers: naga
  (Firefox, `cargo install naga-cli`) and wgslc (Safari, a target of the WebKit sources that also builds on Linux). It needs no graphics card, as the
  application runs on one made of paper that offers the least a browser may and reports what goes beyond.
- `npm run check:lost`: takes the graphics card away from the application in the ways that happen to visitors, on the same card made of paper;
  with `BROWSER=webkit` or `firefox` in the engines of Safari and Firefox.
- `npm run check:tour`: takes the guided tour on the same card, by mouse, finger and keyboard, and interrupts it.
- `npm run check:phone`: uses the application on a phone, with touches and on the same card: what fingers do to the view, to sheets and to a
  machine with two sticks, and that everything is on the screen.
- `window.__avbd` (`src/app/debug.ts`) is the handle those tools use; it works in the browser console too.
- Statistical, not bitwise, agreement between GPU and CPU: atomics make constraint order vary between runs.
