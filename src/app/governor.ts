// Keeps the picture smooth: decides how much work a frame may be, from how long the frames take.
import { FULL_QUALITY, type Quality } from '../render/types.ts';

export class Governor {
  quality: Readonly<Quality> = FULL_QUALITY;
}
