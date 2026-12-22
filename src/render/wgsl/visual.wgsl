/// What the world wants drawn; packed by src/gpu/render-data.ts. See "Render data" in docs/ARCHITECTURE.md.
struct VisualInstance { lp: vec4f, lq: vec4f, dims: vec4f, body: u32, shape: u32, material: u32, flags: u32 }
