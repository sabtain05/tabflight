import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(root, "dist");
mkdirSync(distDir, { recursive: true });

const esmPath = resolve(distDir, "index.mjs");
const cjsPath = resolve(distDir, "index.cjs");
const dtsPath = resolve(distDir, "index.d.ts");
const dctsPath = resolve(distDir, "index.d.cts");

const esmSource = readFileSync(esmPath, "utf8");

function toCjs(source) {
  const transformed = source
    .replace(/^export class (\w+)/gm, "class $1")
    .replace(/^export function (\w+)/gm, "function $1");
  return (
    '"use strict";\n\n' +
    transformed.trimEnd() +
    "\n\nmodule.exports = {\n" +
    "  FlightTimeoutError,\n" +
    "  FlightAbortError,\n" +
    "  createTabFlight,\n" +
    "  crossTabFlight,\n" +
    "  invalidateFlight,\n" +
    "  clearFlights\n" +
    "};\n"
  );
}

function measure(label, buf) {
  const gz = gzipSync(buf, { level: 9 }).length;
  const br = brotliCompressSync(buf).length;
  process.stdout.write(
    `${label}: raw=${buf.length}B gzip=${gz}B (${(gz / 1024).toFixed(2)} KB) brotli=${br}B (${(br / 1024).toFixed(2)} KB)\n`
  );
}

const cjsSource = toCjs(esmSource);
writeFileSync(cjsPath, cjsSource, "utf8");
copyFileSync(dtsPath, dctsPath);

measure("dist/index.mjs", Buffer.from(esmSource, "utf8"));
measure("dist/index.cjs", Buffer.from(cjsSource, "utf8"));
