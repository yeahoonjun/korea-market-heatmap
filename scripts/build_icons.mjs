// After editing src/pwa/icon.svg, run node scripts/build_icons.mjs, then python3 scripts/build_page.py.
// Use the Sharp version already installed by npm ci --prefix worker. Daily builds only copy the assets.
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';

const sharp = createRequire(new URL('../worker/package.json', import.meta.url))('sharp');
const dir = new URL('../src/pwa/', import.meta.url);
const svg = await readFile(new URL('icon.svg', dir));
const background = JSON.parse(await readFile(new URL('manifest.webmanifest', dir), 'utf8')).background_color;

// Rasterize the 16-unit grid at the target resolution so each 1px gutter stays sharp.
function render(size, inset = 0) {
  const image = sharp(svg, { density: 72 * (size - 2 * inset) / 16 });
  if (inset) image.flatten({ background }).extend({
    top: inset, right: inset, bottom: inset, left: inset, background,
  });
  return image.png({ compressionLevel: 9 }).toBuffer();
}

// ICO directory followed by the individual PNGs, one per browser scale.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map(size => render(size)));
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
images.forEach((png, i) => {
  const at = 6 + i * 16;
  directory[at] = directory[at + 1] = sizes[i];
  directory.writeUInt16LE(1, at + 4);
  directory.writeUInt16LE(32, at + 6);
  directory.writeUInt32LE(png.length, at + 8);
  directory.writeUInt32LE(offset, at + 12);
  offset += png.length;
});
await writeFile(new URL('favicon.ico', dir), Buffer.concat([directory, ...images]));
for (const [file, size, inset] of [
  ['icon-192.png', 192, 0],
  ['icon-512.png', 512, 0],
  ['apple-touch-icon.png', 180, 14],
  // Keep the rounded tile corners inside the maskable icon's 40% safe radius.
  ['icon-maskable-512.png', 512, 96],
]) {
  await writeFile(new URL(file, dir), await render(size, inset));
}
