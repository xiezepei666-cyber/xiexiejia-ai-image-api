const { readFileSync } = require('node:fs');

async function main() {
  let sharp;
  try { sharp = require(process.argv[2]); }
  catch { return {ok:false, code:'runtime'}; }
  sharp.cache(false);
  sharp.concurrency(1);
  try {
    // Match the existing browser upload limit, including generated images that
    // bypass that browser check. Do not resize: all original pixels must decode.
    const image = sharp(process.argv[4] ?? readFileSync(0), {failOn:'warning', limitInputPixels:50000000});
    const metadata = await image.metadata();
    const expected=process.argv[3];
    if (expected==='upload'?!['png','jpeg','webp'].includes(metadata.format):metadata.format!==expected)return {ok:false, code:'invalid'};
    if (metadata.width * metadata.height > 50000000) return {ok:false, code:'pixels'};
    await image.raw().toBuffer();
    const rotated=[5,6,7,8].includes(metadata.orientation);
    return {ok:true,width:rotated?metadata.height:metadata.width,height:rotated?metadata.width:metadata.height};
  } catch (error) {
    return {ok:false, code:/pixel limit/i.test(error.message) ? 'pixels' : 'invalid'};
  }
}

main().then(report => {
  process.stdout.write(JSON.stringify(report));
  process.exitCode = report.ok ? 0 : 1;
}).catch(() => {
  process.stdout.write(JSON.stringify({ok:false, code:'runtime'}));
  process.exitCode = 1;
});
