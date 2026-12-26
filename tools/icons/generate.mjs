/**
 * One-off PNG icon generator using sharp to render committed PWA and iOS touch icons from icon.svg.
 * Not executed during Render production builds; outputs directly into client/public/icons.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgPath = path.join(__dirname, 'icon.svg');
const outDir = path.resolve(__dirname, '..', '..', 'client', 'public', 'icons');

fs.mkdirSync(outDir, { recursive: true });
const svgBuf = fs.readFileSync(svgPath);

await sharp(svgBuf).resize(192, 192).png().toFile(path.join(outDir, 'icon-192.png'));
await sharp(svgBuf).resize(512, 512).png().toFile(path.join(outDir, 'icon-512.png'));
await sharp(svgBuf).resize(180, 180).png().toFile(path.join(outDir, 'apple-touch-icon-180.png'));

// Maskable variant places the emblem inside the central ~76% safe zone on a full-bleed background.
const innerPng = await sharp(svgBuf).resize(388, 388).png().toBuffer();
await sharp({
  create: {
    width: 512,
    height: 512,
    channels: 4,
    background: '#0b7a4b'
  }
})
  .composite([{ input: innerPng, gravity: 'center' }])
  .png()
  .toFile(path.join(outDir, 'icon-maskable-512.png'));

console.log(`Generated PWA icons in ${outDir}`);
