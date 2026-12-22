// The list of pixels that send rays, and the bookkeeping that keeps its length within a budget.
//
// The scouts, a fixed share of all pixels, always send rays. Everyone else has to ask. When there are more requests than the budget
// allows, as when a whole pile collapses in close-up, each is granted with a certain chance, and the picture gets a little softer
// or slower to settle instead of the frame rate dropping. The chance follows from the requests of the frame before.
struct QueueInfo {
  groups: vec3u,           // indirect dispatch
  count: $COUNTER,         // pixels in the queue
  wanted: $COUNTER,        // rays asked for, times their priority
  share: f32,              // chance of a request of priority one
}
