// Links that gave way since the last tick that looked at them (impacts.wgsl): a count, then one entry each. Uses the global `breaks`.

const LOG_SPRING: u32 = 0x80000000u;

fn logBreak(entry: u32) {
  let at = atomicAdd(&breaks[0], 1u) + 1u;
  if (at < arrayLength(&breaks)) { atomicStore(&breaks[at], entry); }
}
