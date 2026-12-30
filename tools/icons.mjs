// Draws the icons an installed app needs from public/favicon.svg: node tools/icons.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const PAGE = '#0b0c0e';
/** Launchers cut maskable icons to any shape; only a circle of 80 % is safe. The others stand on the page as they are. */
const ICONS = [
  { file: 'icon-192.png', size: 192, share: 0.72 },
  { file: 'icon-512.png', size: 512, share: 0.72 },
  { file: 'icon-maskable-512.png', size: 512, share: 0.68 },
  { file: 'apple-touch-icon.png', size: 180, share: 0.72 },
];

const art = (await readFile('public/favicon.svg', 'utf8')).replace(/<style>.*<\/style>/, '<style>.i{stroke:#ecebe6}</style>');
const browser = await chromium.launch();
try {
  for (const { file, size, share } of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>body{margin:0;height:100vh;display:grid;place-items:center;background:${PAGE}}svg{width:${share * 100}vw}</style>${art}`);
    await writeFile(`public/${file}`, await page.screenshot());
    await page.close();
  }
} finally {
  await browser.close();
}
