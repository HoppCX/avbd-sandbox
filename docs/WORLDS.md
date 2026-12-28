# Saved worlds

A world that somebody has built, or any scene in the state it is in, can be kept as a file (`.avbd`) or, if it is small, as a link. Both hold the same
bytes. `src/scene/serial.ts` writes and reads them, `src/scene/serial-bytes.ts` has the alphabet, `tests/unit/serial.test.ts` the checks.

## What is kept

Bodies with their poses and velocities, their shapes and materials, joints and springs that still hold, soft bodies with their shape at rest, cloth without
the triangles that have been torn out, the solver parameters and the camera. A scene of the catalogue also keeps its name, its options and the time, so
that its script goes on: a rover still drives, a flag still blows.

Not kept: the multipliers and stiffnesses of the last step. A loaded world finds them again as every scene does when it starts, within a few steps.

## The file

    "AVBD"    4 bytes
    version   1 byte, now 1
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
| parameters | count; for each that differs from the defaults: u8 its place in `PARAMETERS`, f64 its value (gravity: three) |
| camera | f32: target (3), distance, yaw, pitch, field of view or 0 |
| follow, spare | count: body the camera travels with, plus 1; room for new bodies, plus 1 |
| materials | table: u8 red, green, blue, roughness, metalness in 1/255; f32 glow; u8 pattern |
| kinds of bodies | table, see below |
| bodies | count; column of kinds; u8 state each; columns of x, y, z in 2^-16 m; the turned ones: three i16; the moving ones: three signed in 2^-10 m/s; the spinning ones: three signed in 2^-10 rad/s |
| joints | table of kinds; count; column of kinds; column of bodies A; signed B - A each |
| springs | the same, then f32 rest length each |
| soft bodies | table: f32 mu, lambda, damping; count of corners, column of their bodies, f32 x, y, z at rest each; count of tetrahedra, column of kinds, column of corners |
| surfaces | count; each: u8 flags (1 two-sided, 2 can tear, 4 has a texture), count material, count triangles, column of corners, column of springs plus 1, f32 texture coordinates |
| origin | count 0, or 1 and: text scene, count of options (text, f64), count ticks, column of bodies plus 1, column of joints plus 1 |

The state of a body: 1 turned, 2 moving, 4 spinning, and from bit 3 which component of its quaternion is the largest. That one is positive and left out,
the others are in steps of sqrt(1/2) / 32767, or 0.00002 radians.

A kind of body: u8 with the motion (0 dynamic, 1 static, 2 kinematic), 4 if it is one collider filled evenly, 8 if it looks as it collides, 16 if it has a
gravity scale. Then f32 gravity scale; f32 density, or f32 mass and three f32 moments if it is dynamic, and a count of colliders; the colliders; and a count
of materials, one for each collider, or a count of visible parts with their shape, place and material. A collider: u8 with the shape (0 box, 1 sphere, 2 capsule,
3 plane) and flags for a place of its own (4), a second friction (8), a filter (16) and a family (32), each followed by its numbers in that order.
The kinds of joints and springs hold everything but the two bodies and, for springs, the rest length: `writeJointKind`, `writeSpringKind`.

## Reading what strangers send

Every number is checked for its range when it is read, NaN and infinity fail that check, every index has to exist, and a list may not claim more entries than
there are bytes left. Unpacking stops at 128 MB and `MOST` limits the counts. Whatever is wrong becomes a `WorldFormatError` with a sentence for the reader.
The tests alter bytes at random: the result is either refused or passes `validateScene`.

Writing and reading go in slices of a few milliseconds, so a running simulation keeps its frames.

## Changing the format

A file is never read by guessing. A change that old pages cannot read raises the version; `decodeWorld` then has to know both. New parameters go to the end of
`PARAMETERS`.
