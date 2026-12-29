// rayHull() for whoever has no hulls to hit, and need not compile what it takes. See raycast.wgsl.
#import "raycast"

fn rayHull(c: Collider, o: vec3f, d: vec3f) -> vec4f { return RAY_MISS; }
