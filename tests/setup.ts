// Tests build scenes at once. The page fetches the large ones when somebody opens them (src/scene/late.ts).
import { SCENES } from '../src/scene/catalog.ts';
import { fetchAll } from '../src/scene/late.ts';

await fetchAll(SCENES);
