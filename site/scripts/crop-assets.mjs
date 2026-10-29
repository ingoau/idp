// Crops of the app screenshots (docs/screenshots) used on the landing page, so the interesting part
// fills the frame. Re-run after updating the screenshots: node scripts/crop-assets.mjs
import sharp from 'sharp';
import fs from 'node:fs';
const src = new URL('../../docs/screenshots/', import.meta.url).pathname;
const out = new URL('../src/assets/crops/', import.meta.url).pathname;
fs.mkdirSync(out, { recursive: true });
const crops = {
	'sign-in': ['01-sign-in.png', 384, 118, 512, 530],
	'step-up': ['05-step-up.png', 404, 132, 472, 664],
	palette: ['30-admin-command-palette.png', 330, 92, 620, 456],
	apps: ['10-apps.png', 0, 0, 1280, 730],
	'apps-dark': ['10-apps-dark.png', 0, 0, 1280, 730]
};
for (const [name, [file, left, top, width, height]] of Object.entries(crops)) {
	await sharp(src + file)
		.extract({ left, top, width, height })
		.toFile(`${out}${name}.png`);
	console.log(name);
}
