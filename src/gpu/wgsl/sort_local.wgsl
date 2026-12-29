// Stable radix sort of one block of 1024 (key, tag) pairs inside workgroup memory, two bits per round.
// 256 lanes own four consecutive slots each. No subgroup operations, no atomics.

const BLOCK: u32 = 1024u;
const LANES: u32 = 256u;

var<workgroup> wKey: array<u32, BLOCK>;
var<workgroup> wTag: array<u32, BLOCK>;
/// Four 16-bit counters per lane: x = digits 0 and 1, y = digits 2 and 3. A block total of 1024 fits easily.
var<workgroup> wCount: array<vec2u, LANES>;

fn digitCount(c: vec2u, digit: u32) -> u32 {
  return (c[digit >> 1u] >> ((digit & 1u) * 16u)) & 0xffffu;
}

/// One stable split by the two bits at `shift`. Call from uniform control flow with a uniform shift, after a barrier.
fn split(lane: u32, shift: u32) {
  var key: array<u32, 4>;
  var tag: array<u32, 4>;
  var own = vec2u(0u);
  for (var k = 0u; k < 4u; k++) {
    key[k] = wKey[lane * 4u + k];
    tag[k] = wTag[lane * 4u + k];
    let digit = (key[k] >> shift) & 3u;
    own[digit >> 1u] += 1u << ((digit & 1u) * 16u);
  }
  wCount[lane] = own;
  workgroupBarrier();
  for (var s = 0u; s < 8u; s++) {
    if (((lane >> s) & 1u) == 1u) { wCount[lane] += wCount[((lane >> s) << s) - 1u]; }
    workgroupBarrier();
  }

  let total = wCount[LANES - 1u];
  let before = wCount[lane] - own;
  var next: array<u32, 4>;
  var start = 0u;
  for (var digit = 0u; digit < 4u; digit++) {
    next[digit] = start + digitCount(before, digit);
    start += digitCount(total, digit);
  }
  for (var k = 0u; k < 4u; k++) {
    let digit = (key[k] >> shift) & 3u;
    let to = next[digit];
    next[digit] = to + 1u;
    wKey[to] = key[k];
    wTag[to] = tag[k];
  }
  workgroupBarrier();
}
