/// A particle that can be seen this frame. Dust from the front of the list, sparks from DUST on.
struct Live {
  p: vec3f,
  radius: f32,
  color: vec3f,            // radiance
  alpha: f32,
  along: vec3f,            // sparks: from the head to the end of the streak
  seed: f32,
}
