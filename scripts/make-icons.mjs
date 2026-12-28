// Regenerates the Android and iOS icons and launch images from public/icon.svg.
// Only needed when the icon changes. Requires Playwright with Chromium.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mark = readFileSync(join(root, 'public/icon.svg'), 'utf8').match(/<g[\s\S]*<\/g>/)[0];
const NIGHT = '#05060f';

const browser = await chromium.launch();
const page = await browser.newPage();

/** `size` is how much of the shorter side the mark fills. */
async function draw(file, w, h, { size, background, round = false }) {
  const s = Math.min(w, h) * size;
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<style>*{margin:0}html{background:transparent}
    div{width:${w}px;height:${h}px;display:grid;place-items:center;overflow:hidden;
    background:${background};border-radius:${round ? '50%' : 0}}</style>
    <div><svg width="${s}" height="${s}" viewBox="11 11 42 42">${mark}</svg></div>`);
  await page.screenshot({ path: file, omitBackground: round || background === 'transparent' });
}

const res = join(root, 'android/app/src/main/res');
const density = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [name, k] of Object.entries(density)) {
  const dir = join(res, `mipmap-${name}`);
  await draw(join(dir, 'ic_launcher.png'), 48 * k, 48 * k, { size: 0.68, background: NIGHT });
  await draw(join(dir, 'ic_launcher_round.png'), 48 * k, 48 * k, { size: 0.66, background: NIGHT, round: true });
  await draw(join(dir, 'ic_launcher_foreground.png'), 108 * k, 108 * k, { size: 0.46, background: 'transparent' });
}
const pngSize = (file) => {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};
const splashes = [
  ...readdirSync(res).map((d) => join(res, d, 'splash.png')).filter(existsSync),
  ...readdirSync(join(root, 'ios/App/App/Assets.xcassets/Splash.imageset'))
    .filter((f) => f.endsWith('.png'))
    .map((f) => join(root, 'ios/App/App/Assets.xcassets/Splash.imageset', f)),
];
for (const file of splashes) await draw(file, ...pngSize(file), { size: 0.22, background: NIGHT });
const icons = join(root, 'ios/App/App/Assets.xcassets/AppIcon.appiconset');
for (const f of readdirSync(icons).filter((f) => f.endsWith('.png'))) {
  await draw(join(icons, f), ...pngSize(join(icons, f)), { size: 0.66, background: NIGHT });
}
await browser.close();
