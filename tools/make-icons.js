// Génère les icônes PNG de l'app à partir d'un SVG (npm run icons).
import fs from 'node:fs';
import { chromium } from 'playwright';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100%" height="100%">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#3a3a3c"/><stop offset="1" stop-color="#0d0d0e"/></linearGradient></defs>
  <rect width="100" height="100" fill="url(#g)"/>
  <circle cx="50" cy="52" r="25" fill="none" stroke="#fff" stroke-width="5.5"/>
  <path d="M38.5 52.5l8 8L62 45" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="70" cy="31" r="8.5" fill="#ff3b30" stroke="#262628" stroke-width="3"/>
</svg>`;

fs.mkdirSync('app/icons', { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${svg}</body></html>`);
  await page.screenshot({ path: `app/icons/${name}`, omitBackground: false });
}
await browser.close();
console.log('Icônes générées dans app/icons/');
