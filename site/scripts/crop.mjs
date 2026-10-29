// node scripts/crop.mjs in.png out.png top height  (helper for reviewing tall screenshots)
import sharp from 'sharp';
const [i, o, top, height] = process.argv.slice(2);
const m = await sharp(i).metadata();
await sharp(i)
	.extract({ left: 0, top: +top, width: m.width, height: Math.min(+height, m.height - +top) })
	.toFile(o);
