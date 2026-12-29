# Saved worlds

A world that somebody has built, or any scene in the state it is in, can be kept as a file (`.avbd`) or, if it is small, as a link. Both hold the same
bytes. `src/scene/serial.ts` writes and reads them, `src/scene/serial-bytes.ts` has the alphabet, `tests/unit/serial.test.ts` the checks.

## What is kept

Bodies with their poses and velocities, their shapes and materials, joints and springs that still hold, soft bodies with their shape at rest, cloth without
the triangles that have been torn out, the solver parameters and the camera. A scene of the catalogue also keeps its name, its options and the time, so
that its script goes on: a rover still drives, a flag still blows.

Not kept: the multipliers and stiffnesses of the last step. A loaded world finds them again as every scene does when it starts, within a few steps.

## How a world gets there

`SimWorld.snapshot` copies poses, velocities, joints and springs on the graphics card in one command buffer, and notes at the same moment who is in the
world. `freeze` (`src/scene/serial-freeze.ts`) makes an ordinary `SceneDesc` of it, without what was removed, cut, torn or thrown out of reach. `encodeWorld`
turns that into bytes. On the way back `decodeWorld` gives the `SceneDesc`, and `src/app/worlds.ts` wraps it into a scene of the catalogue whose builder
returns it, so that loading, reset, camera and options work as for any other. `resume` lets the script of the scene it came from find its bodies again,
and `recall` gives it back its notes (`SceneDesc.memory`, stored as JSON): a value counts only if the script has one of the same kind in the same place.

Worlds of the category `own` are kept without being asked for: 1.2 seconds after the last change, before time starts to run, and when the page is hidden.
They go to IndexedDB (`src/app/shelf.ts`), the last twelve of them, and to the index of plates. `#mine=` in the address names one in this browser. A
world that came by a link keeps the link in the address until something is built on it.

## Placing pieces

While time stands still, `src/app/building.ts` decides where a piece goes. It lies along the box or plane under the pointer in the most upright of the 24
ways, touches it, and moves in steps of half its own size from the middle of the face, or flush with an edge. A stroke sets a row of touching pieces along
the axis that passes closest to the pointer on the screen: two along the surface, one away from it. Shift leaves the piece where the pointer is.
The grab tool carries a body the same way, with all that hangs on it (`SimWorld.move`).

## The file

    "AVBD"    4 bytes
    version   1 byte: 1, or 2 if the world has something that pages before version 2 do not know: see below
    content   compressed as zlib does it (RFC 1950), which adds a checksum

In a link the file stands as base64 with `-` and `_` for `+` and `/` and without padding: `#world=QVZCRAF4...`. What comes after the `#` never leaves the
browser: no server sees it.

## The content

Little endian. `count` is a whole number in groups of seven bits, the lowest first, with the top bit of a byte set if more follow. `signed` is a `count` of
2x for x >= 0 and -2x - 1 below. `text` is a `count` of bytes and UTF-8. A `column` holds one number per entry, each as a `signed` difference from the
one before. A `table` is a `count` and that many entries; what occurs more than once is there once, and everything else refers to it by its number.

| Part | Contents |
| --- | --- |
| title | text |
| clock | count: 1 if time stood still, else 0 |
| parameters | count; for each that differs from the defaults: u8 its place in `PARAMETERS`, f64 its value (gravity and wind: three) |
| camera | f32: target (3), distance, yaw, pitch, field of view or 0 |
| follow, spare | count: body the camera travels with, plus 1; room for new bodies, plus 1 |
| materials | table: u8 red, green, blue, roughness, metalness in 1/255; f32 glow; u8 pattern, plus 64 if a u8 follows: the share of light that passes through, in 1/255 |
| kinds of bodies | table, see below |
| bodies | count; column of kinds; u8 state each; columns of x, y, z in 2^-16 m; the turned ones: three i16; the moving ones: three signed in 2^-10 m/s; the spinning ones: three signed in 2^-10 rad/s |
| joints | table of kinds; count; column of kinds; column of bodies A; signed B - A each |
| springs | the same, then f32 rest length each |
| soft bodies | table: f32 mu, lambda, damping; count of corners, column of their bodies, f32 x, y, z at rest each; count of tetrahedra, column of kinds, column of corners |
| surfaces | count; each: u8 flags (1 two-sided, 2 can tear, 4 has a texture, 8 has a size, 16 is solid, 32 touches itself, 64 feels the air), count material, count triangles, column of corners, column of springs plus 1, f32 texture coordinates, f32 size (2), and if solid f32 radius, friction, count family, f32 stiffness |
| origin | count 0, or 1 and: text scene, count of options (text, f64), count ticks, column of bodies plus 1, column of joints plus 1, text notes, and from version 2 on, for scenes that turn springs or if bends follow, a column of springs plus 1 |
| bends | nothing without any; otherwise table: f32 weights (4), stiffness, damping; count of elements, column of kinds, four columns of bodies, two columns of springs plus 1 |

The state of a body: 1 turned, 2 moving, 4 spinning, and from bit 3 which component of its quaternion is the largest. That one is positive and left out,
the others are in steps of sqrt(1/2) / 32767, or 0.00002 radians.

A kind of body: u8 with the motion (0 dynamic, 1 static, 2 kinematic), 4 if it is one collider filled evenly, 8 if it looks as it collides, 16 if it has a
gravity scale. Then f32 gravity scale; f32 density, or f32 mass and three f32 moments if it is dynamic, and a count of colliders; the colliders; and a count
of materials, one for each collider, or a count of visible parts with their shape, place and material. A collider: u8 with the shape (0 box, 1 sphere, 2 capsule,
3 plane) and flags for a place of its own (4), a second friction (8), a filter (16) and a family (32), each followed by its numbers in that order.
The kinds of joints and springs hold everything but the two bodies and, for springs, the rest length: `writeJointKind`, `writeSpringKind`.

## Reading what strangers send

Every number is checked for its range when it is read, NaN and infinity fail that check, every index has to exist, and a list may not claim more entries than
there are bytes left. Unpacking stops at 128 MB and `MOST` limits the counts, that of planes to what one uniform
buffer holds. Whatever is wrong becomes a `WorldFormatError` with a sentence for the reader.
The tests alter bytes at random: the result is either refused or passes `validateScene`.

Writing and reading go in slices of a few milliseconds, so a running simulation keeps its frames.

## Changing the format

Version 2 adds one column at the very end, the springs that a script may wind up or pay out. It is written only for worlds with ropes or rods of a
scene with a script; all others are still version 1.

A file is never read by guessing. A change that old pages cannot read raises the version; `decodeWorld` then has to know both. New parameters go to the end of
`PARAMETERS`.

Version 3 added bends, firm springs, the size, solidity and air of surfaces, sheer materials, wind and the density of the air. All of it is either behind a flag that older versions left at 0 or at
the end, so one reader does for all. Bends follow the column of springs, which is therefore always there when a world has both an origin and bends. A world that has none of this is written as
before, byte for byte, with the older version: pages that somebody has kept open can read it, and only of the others do they say that they need to be reloaded.
