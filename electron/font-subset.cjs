const { readFile } = require('node:fs/promises');
const { parentPort, workerData } = require('node:worker_threads');
const subsetFont = require('subset-font');

// Keep WOFF2 decompression and shaping off the UI / file-saving thread.
// The worker exits after one export, releasing the WASM font buffers.
async function run() {
  const urls = [];
  for (const file of workerData.files) {
    const original = await readFile(file);
    const bytes = await subsetFont(original, workerData.text, { targetFormat: 'woff2', preserveNameIds: [0, 13, 14] });
    const smaller = bytes.length < original.length ? bytes : original;
    urls.push('data:font/woff2;base64,' + smaller.toString('base64'));
  }
  parentPort.postMessage(urls);
}
void run();
