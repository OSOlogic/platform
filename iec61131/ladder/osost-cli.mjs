#!/usr/bin/env node
// borrell-ladder -> osoST ST + osodb_bindings.cfg (CLI for the backend / CI).
// Usage: node osost-cli.mjs <program.json> [--scan <ms>]
// Prints JSON {ok, st, bindings, names} to stdout, or {ok:false, diagnostics|error} to stderr (exit 1).

import { readFileSync } from "node:fs";
import { parse } from "./engine/ladder-json.js";
import { exportOsoSt, inferResolver } from "./engine/ladder-osost.js";

const file = process.argv[2];
if (!file) { process.stderr.write(JSON.stringify({ ok: false, error: "usage: osost-cli.mjs <program.json> [--scan ms]" })); process.exit(2); }
let scan = 100;
const si = process.argv.indexOf("--scan");
if (si > 0 && process.argv[si + 1]) scan = Number(process.argv[si + 1]) || 100;

try {
  const prog = parse(readFileSync(file, "utf8"));
  const res = exportOsoSt(prog, inferResolver(prog), { scanMs: scan });
  if (!res.success) {
    process.stderr.write(JSON.stringify({ ok: false, stage: "emit", diagnostics: res.diagnostics.map((d) => d.toString()) }));
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ ok: true, st: res.text, bindings: res.bindings, names: res.names }));
} catch (e) {
  process.stderr.write(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  process.exit(1);
}
