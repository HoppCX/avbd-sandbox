// Element count known only to the GPU: derives the size of every level and its indirect dispatch.

struct Config { offset: u32, capacity: u32, word: u32, levels: u32 }

@group(0) @binding(0) var<uniform> config: Config;
@group(0) @binding(1) var<storage, read> counts: array<u32>;
/// One Range per level, 64 words (256 bytes, the uniform offset alignment) apart.
@group(0) @binding(2) var<storage, read_write> ranges: array<u32>;
@group(0) @binding(3) var<storage, read_write> args: array<vec4u>;

@compute @workgroup_size(1)
fn main() {
  var count = min(counts[config.word], config.capacity);
  for (var level = 0u; level < config.levels; level++) {
    let blocks = (count + 1023u) / 1024u;
    ranges[level * 64u] = select(0u, config.offset, level == 0u);
    ranges[level * 64u + 1u] = count;
    args[level] = vec4u(blocks, 1u, 1u, count);
    count = blocks;
  }
}
