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
- No per-frame CPU readback in the critical path. Statistics and picks come back asynchronously, a few frames late.
- `src/gpu/wgsl/types.wgsl` and `src/gpu/layout.ts` are the memory contract. Change both together and run `tests/gpu/layout.test.ts`.

## Source map

| Path | Role |
| --- | --- |
| `src/scene/types.ts` | Scene contract, solver parameters |
| `src/scene/builder.ts`, `src/scene/scenes/*`, `src/scene/catalog.ts` | Authoring helpers, scenes, registry |
| `src/cpu/*` | f64 reference AVBD / VBD, plus XPBD and sequential-impulse baselines for the paper comparisons |
| `src/gpu/{device,kernel,shader,layout,buffers}.ts` | GPU plumbing |
| `src/gpu/passes/*` + `src/gpu/wgsl/*` | One class per pipeline stage |
| `src/gpu/world.ts` | `GpuWorld implements SimWorld`: sequencing, editing, readback |
| `src/render/*` | WebGPU renderer |
| `src/lab/*` | Side-by-side reproductions of the paper's figures on CPU solvers |
| `src/app/*`, `src/ui/*` | Loop, input, tools, state, panels |
| `tests/unit`, `tests/gpu` | Node tests; in-browser WebGPU tests (SwiftShader when there is no GPU) |

## One tick

For each of `substeps`, with h = dt / substeps:

1. **Broadphase**: collider AABBs, Morton codes, radix sort, implicit 4-ary BVH, pair traversal.
2. **Narrowphase**: manifolds from pairs and planes, matched to the previous step for warm starting (Sec. 3.7).
3. **Contact adjacency**: CSR of manifolds per body.
4. **Colouring**: incremental greedy, parallel Jacobi (Sec. 4 "Parallelization"), then bodies grouped by colour.
5. **Init**: inertial target y (Eq. 2), adaptive initial guess, dual warm start (Eq. 19), C*(x^t) for joints, springs, tets.
6. **Iterate**: for each colour, primal block solve; then the dual update for every constraint (Algorithm 1, lines 7-36).
7. **Finish**: v = (x - x^t) / h (line 37), damping, breakage, display data.

`poses` enters the substep as x^t. `bodies[i].x0*` still holds the *previous* substep's x^t until step 5 overwrites it, which is what
lets the narrowphase rebuild body-local anchors for last step's contacts without storing them.

`poses[i].p.w` carries the body's speculative margin for this substep. The AABB pass writes it, the narrowphase adds the two bodies'
margins, and nothing after the narrowphase may read it.

Suggested bindings that respect the limit of 8 storage buffers:

| Kernel | Storage buffers |
| --- | --- |
| pair traversal | bvh, leaves, colliders, bodies, adjacency, pairs (rw), counters (rw) |
| narrowphase | poses, bodies, colliders, pairs, manifolds out (rw), manifolds previous, hash, counters (rw) |
| plane contacts | poses, bodies, colliders, planes, manifolds out (rw), manifolds previous, hash, counters (rw) |
| primal | poses (rw), bodies, manifolds, joints, springs, tets, adjacency, order |
| dual, one kernel per constraint type | constraints (rw), poses, bodies |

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
pivoting is safe. Rotational inertia is R I R^T / h^2 with the current R. Update with Eq. 21.

The Hessian ignores clamping by default. With `stiffnessRescaling`, a clamped row uses k~ = |(bound - lambda) / C| (Eq. 14) in H only.

A row that sits on its lower bound with lambda+ <= 0 contributes no force. Whether it still contributes to H is what distinguishes the
two options above. Keep an inactive contact (lambda = 0 and C < 0) out of H, otherwise separated speculative contacts act as glue.

### Dual update (Algorithm 1 lines 26-35)

    hard   lambda <- clamp(k C + lambda, lo, hi);   if lo < lambda < hi:  k <- min(kMax, k + beta |C|)
    soft   k <- min(k*, k + beta |C|)                                      (Eq. 16)

lambda is bounded to a large finite value ("Bounding the Dual Variables").

### Units of k and beta

The paper gives beta = 10 without saying what its scenes weigh, and does not give k_start. Raw numbers cannot suit both a 2 g card and
a 50 t ball, so stiffness is measured per constraint in units of S = m_eff / h^2 (`massScale`; `angScale` for torques):

    k_start = kStart * S          k += beta * S * |C| / L

with L a length scale for linear rows (1 rad for angular rows). S makes the first iteration's step size independent of mass and time step.
The final normalisation, its justification and the sweeps behind the defaults live in `docs/NUMERICS.md`.

### Regularisation (Eq. 18)

C(x) = C*(x) - alpha C*(x^t). For inequality rows only the *violated* part max(0, C*(x^t)) is regularised. A positive gap is kept in
full, otherwise speculative contacts would brake bodies before they touch.

### Contacts

First-order Taylor expansion about x^t (Sec. 4 "Approximating Constraints"):

    C(x) = C0' + J_A (x_A - x_A^t) + J_B (x_B - x_B^t),   J_A = [d, rA x d],  J_B = [-d, -(rB x d)]   for d in n, t, b

with C0'_n = c0_n - alpha max(0, c0_n), C0'_tb = (1 - alpha) c0_tb and c0_n = depth - contactSlop. Second-order terms are dropped.

Friction: |lambda_tb| <= mu lambda_n+ (vector clamp). mu = mu_s while the contact is sticking, else mu_d. A contact that was sticking at the
end of the previous step keeps its body-local anchors, so its tangential error persists instead of drifting (Sec. 3.3). A sliding contact
takes fresh anchors and c0_tb = 0. The warm-started force is carried as a world vector and re-expressed in the new basis.

Contacts are generated speculatively for gaps up to a margin that covers this substep's relative motion, so fast bodies do not tunnel.

### Joints

World frames F_A = q_A * frameA, F_B = q_B * frameB with axes a_x, a_y, a_z of F_A; anchors pA, pB; d = pA - pB.

| Rows | C* | Jacobian |
| --- | --- | --- |
| linear i | a_i . d | A: [a_i, (rA - d) x a_i], B: [-a_i, -(rB x a_i)] |
| fixed i | a_i . qdiff(F_A, F_B) | A: [0, a_i], B: [0, -a_i] |
| hinge y, z | a_i . (x_B x x_A) with x_B, x_A the hinge axes | A: [0, a_i], B: [0, -a_i] |
| hinge limit, x | twist angle phi of B relative to A; inequality on lo / hi | A: [0, -a_x], B: [0, a_x] |
| hinge motor, w | (phi - phi^t) - speed h, abs(lambda) <= maxTorque, never regularised | same as the limit |
| cone swing, y | angle(x_A, x_B) - swing <= 0 | about axis u = normalize(x_A x x_B): A: -u, B: +u |
| cone twist, x | twist of B relative to A after removing swing, inequality | about a_x |

lamLin / kLin / c0Lin hold the linear rows; lamAng.xyz / kAng.xyz the angular rows in the slots named above; lamAng.w / kAng.w the motor.
Joints evaluate C* at the current iterate, not by Taylor expansion. Locked linear rows add the geometric-stiffness diagonal from
d2(R r)/dtheta2 = 1/2 (theta (theta . r) - r |theta|^2), which long tensioned chains need.

### Springs, ropes, rods

C* = |pA - pB| - rest, n = d / |d|. `spring`: soft row, damping adds c/h n n^T to H and the matching force from x - x^t. `rod`: hard row.
`rope`: hard row with lambda >= 0 (tension only; positive C means too long). Geometric stiffness lambda/|d| (I - n n^T) enters through its diagonal.

### Tetrahedra

Stable Neo-Hookean: E = V [mu/2 (|F|^2 - 3) + lambda/2 (det F - 1 - mu/lambda)^2]. The deviatoric part is an ordinary energy. The volumetric
part is a finite-stiffness row on det F and uses the Eq. 16 ramp. The 3x3 vertex block is mu V |g|^2 I + k V (dJ/dx)(dJ/dx)^T, always SPD.

### Colouring

Priority = hash(body index) rather than the raw index, which shortens dependency chains. Each round, a body whose colour clashes with a
higher-priority neighbour takes the lowest colour not used by higher-priority neighbours. Colours persist between steps. After the rounds,
bodies still in conflict, or with colour >= `colorLimit`, go to the Jacobi bucket (colour 31), whose results are written to the scratch half
of `poses` and copied back after the whole bucket is solved, as the paper's double buffering does. Every other colour updates in place.

## Broadphase tree

Colliders sorted by 30-bit Morton code of their centre form the leaves of a complete 4-ary tree: level 0 is `bvhLeafCount` leaf boxes, node j
of level l+1 bounds nodes 4j..4j+3 of level l, the root is last. It is a linear BVH (the paper cites LBVH, Lauterbach et al. 2009) whose topology
is implicit: no parent pointers, one dispatch per level, no cross-workgroup atomics ordering, and stackless traversal by index arithmetic.
Padding leaves hold an inverted box and `leaves[i] = NONE`. Nodes are `Aabb`.

Planes are not in the tree. Every collider is tested against every plane in the narrowphase.

Pairs (i, j), i < j, are emitted when the AABBs overlap, at least one body is dynamic, bodies differ, families differ or are zero, and
group/mask agree both ways, and the bodies are not in each other's exclusion list (the exclusion CSR in the adjacency buffer: every joint
without `collide`). The narrowphase receives only pairs worth testing.

## Render data

`VisualInstance` (64 B): `lp: vec4f` local position, `lq: vec4f`, `dims: vec4f`, `body: u32`, `shape: u32`, `material: u32`, `flags: u32`.
Shapes 0-3 as SHAPE_*, 4 cylinder, 5 torus, NONE hidden. dims: box half extents; sphere (r); capsule and cylinder (r, halfLength); torus (R, tube).

`Material` (32 B): `color: vec3f` linear, `roughness: f32`, `metalness: f32`, `emissive: f32`, `pattern: u32`, pad.

The renderer interpolates `posesPrev` and `posesCurr`, so motion stays smooth on 120 Hz and faster displays.

## Testing

- `npm test`: Node. Maths, collision, CPU solvers against analytic results, scene validity.
- `npm run test:gpu`: each pass in a real WebGPU device, compared with a brute-force or CPU reference; whole-engine scenes against the CPU solver.
- Statistical, not bitwise, agreement between GPU and CPU: atomics make constraint order vary between runs.
