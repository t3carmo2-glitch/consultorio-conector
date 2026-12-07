// Monta o Conector: junta tudo num arquivo só (dist/conector.cjs) e gera o programa do Windows (dist/Conector.exe).
// Uso: node build.mjs        (só o arquivo .cjs)
//      node build.mjs --exe  (também o .exe)
import { build } from 'esbuild';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

await build({ entryPoints: ['conector.mjs'], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: 'dist/conector.cjs', logLevel: 'warning', legalComments: 'none' });

// o núcleo do Baileys lê dois arquivos .wasm do disco: embutimos os dois no próprio arquivo
let s = fs.readFileSync('dist/conector.cjs', 'utf8');
const W = 'node_modules/@whiskeysockets/baileys-core/dist/wasm/';
const b64 = f => fs.readFileSync(W + f).toString('base64');
const antes = /var wasmLocations = \{\s*simd: new URL\("\.\/wasm\/simd\.wasm", import_meta\d*\.url\),\s*nosimd: new URL\("\.\/wasm\/nosimd\.wasm", import_meta\d*\.url\)\s*\};/;
if (!antes.test(s)) throw new Error('não achei wasmLocations no pacote');
s = s.replace(antes, `var wasmLocations = { simd: Buffer.from("${b64('simd.wasm')}", "base64"), nosimd: Buffer.from("${b64('nosimd.wasm')}", "base64") };`);
const leitura = 'function readWasm(location) {\n  try {';
if (!s.includes(leitura)) throw new Error('não achei readWasm');
s = s.replace(leitura, 'function readWasm(location) {\n  if (Buffer.isBuffer(location)) return location;\n  try {');
fs.writeFileSync('dist/conector.cjs', s);
console.log('dist/conector.cjs', (s.length / 1e6).toFixed(1), 'MB');

if (process.argv.includes('--exe')) {
  fs.writeFileSync('dist/sea.json', JSON.stringify({ main: 'dist/conector.cjs', output: 'dist/Conector.exe', disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }));
  execFileSync(process.execPath, ['--build-sea', 'dist/sea.json'], { stdio: 'inherit' });
  console.log('dist/Conector.exe', (fs.statSync('dist/Conector.exe').size / 1e6).toFixed(1), 'MB');
}
