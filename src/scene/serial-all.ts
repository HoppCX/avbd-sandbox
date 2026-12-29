// Saving and opening worlds, all in one file for the browser to fetch.
export { freeze, recall, resume } from './serial-freeze.ts';
export { decodeWorld, encodeWorld, fromLinkText, inSlices, toLinkText } from './serial.ts';
