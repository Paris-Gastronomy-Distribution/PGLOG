/**
 * Copie dans public/ocr les fichiers de la reconnaissance de texte (tesseract.js),
 * utilisée par l'administration pour lire un sommaire fait d'images. Tout reste
 * hébergé sur le site : aucun service extérieur. Lancé avant `dev` et `build`.
 */
import { copyFile, mkdir } from "node:fs/promises";
import { basename } from "node:path";

const OUT = "public/ocr";
const FILES = [
  "tesseract.js/dist/worker.min.js",
  "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
  "tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
  "@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz",
];

await mkdir(OUT, { recursive: true });
await Promise.all(FILES.map((f) => copyFile(`node_modules/${f}`, `${OUT}/${basename(f)}`)));
