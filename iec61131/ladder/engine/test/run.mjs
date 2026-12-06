// borrell-ladder engine — test runner. Run: `node test/run.mjs` (from the engine dir).
// Covers: JSON byte-exact round-trip, compiler (diagnostics + disassembly), runtime behaviour.
// Fixtures are the canonical samples from Borrell.Ladder (PlantManager / PLC4PC-NG).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parse, serialize } from "../ladder-json.js";
import { compile } from "../ladder-compiler.js";
import { LadderRuntime, LadderOnlineState } from "../ladder-runtime.js";
import { exportSt, LadderStOptions } from "../ladder-st-export.js";
import { exportOsoSt } from "../ladder-osost.js";
import { LadderValueKind } from "../ladder-model.js";

const DIR = dirname(fileURLToPath(import.meta.url));
const FX = join(DIR, "fixtures");
let fails = 0;
const ok = (c, m) => { console.log((c ? "✔ " : "✘ ") + m); if (!c) fails++; };

// A tiny host: DI.*/DO.* = bits, AI.*/AO.* = numbers; DO./AO. writable.
function makeHost() {
  const B = LadderValueKind.Bool, N = LadderValueKind.Number;
  const byName = new Map(), vals = [];
  const kindOf = (n) => (n.startsWith("DI.") || n.startsWith("DO.")) ? B : (n.startsWith("AI.") || n.startsWith("AO.")) ? N : null;
  return {
    resolve(name) {
      const k = kindOf(name); if (k == null) return null;
      let h = byName.get(name); if (h === undefined) { h = vals.length; vals.push(0); byName.set(name, h); }
      return { kind: k, readable: true, writable: name.startsWith("DO.") || name.startsWith("AO."), handle: h };
    },
    readBool(h) { return !!vals[h]; }, readNumber(h) { return +vals[h]; },
    writeBool(h, v) { vals[h] = v ? 1 : 0; }, writeNumber(h, v) { vals[h] = v; },
    set(name, v) { const h = byName.get(name); if (h === undefined) throw new Error("no " + name); vals[h] = v; },
  };
}

// ---- 1. JSON byte-exact round-trip ------------------------------------
for (const f of ["marcha_paro.json", "subprogramas.json"]) {
  const orig = readFileSync(join(FX, f), "utf8");
  ok(serialize(parse(orig)) === orig, `json: ${f} round-trip byte-exact`);
  ok(serialize(parse(serialize(parse(orig)))) === serialize(parse(orig)), `json: ${f} idempotent`);
}

// ---- 2. compiler: no diagnostics + known disassembly ------------------
{
  const host = makeHost();
  const r = compile(parse(readFileSync(join(FX, "marcha_paro.json"), "utf8")), host);
  ok(r.success && r.diagnostics.length === 0, "compile: marcha_paro no diagnostics");
  const expected =
    "0000  LD DI.Marcha\n0001  STNET N1\n0002  LD DO.Motor\n0003  ORNET N1\n0004  LDNET N1\n" +
    "0005  ANDN DI.Paro\n0006  ANDN DI.Termico\n0007  OUT DO.Motor\n0008  LD DO.Motor\n" +
    "0009  TON T_Arranque\n0010  OUT DO.Piloto\n0011  END main\n";
  ok(r.program.disassemble() === expected, "compile: marcha_paro disassembly (seal-in ORB resolved)");
}
{
  const host = makeHost();
  const r = compile(parse(readFileSync(join(FX, "subprogramas.json"), "utf8")), host);
  ok(r.success && r.diagnostics.length === 0, "compile: subprogramas no diagnostics");
  ok(r.program.pous.length === 5 && r.program.timers.length === 2, "compile: subprogramas 5 POUs, 2 timers");
}

// ---- 2b. ST export == golden (byte-identical to the C# Borrell.Ladder) --
for (const f of ["marcha_paro", "subprogramas"]) {
  const prog = parse(readFileSync(join(FX, f + ".json"), "utf8"));
  const golden = readFileSync(join(FX, f + ".st"), "utf8");
  const res = exportSt(prog, null, new LadderStOptions({ scanMs: 100 }));
  ok(res.success && res.text === golden, `st-export: ${f} byte-identical to C# golden`);
}

// ---- 2c. osoST-dialect export + bindings == golden (compiles with ostc) -
for (const f of ["marcha_paro", "subprogramas"]) {
  const prog = parse(readFileSync(join(FX, f + ".json"), "utf8"));
  const golden = readFileSync(join(FX, f + ".osost.st"), "utf8");
  const bgold = readFileSync(join(FX, f + ".osodb_bindings.cfg"), "utf8");
  const r = exportOsoSt(prog, makeHost(), {});
  ok(r.success && r.text === golden, `osost: ${f} ST == golden (lowered for the osoST compiler)`);
  ok(r.bindings === bgold, `osost: ${f} osodb_bindings.cfg == golden`);
}

// ---- 3. runtime behaviour ---------------------------------------------
{
  const host = makeHost();
  const prog = compile(parse(readFileSync(join(FX, "marcha_paro.json"), "utf8")), host).program;
  const rt = new LadderRuntime(host); rt.replace(prog, false);
  const st = new LadderOnlineState();
  const V = (n) => { rt.copyOnlineState(st); return st.getValue(n); };
  rt.scanDt(100); ok(V("DO.Motor") === 0, "run: motor off initially");
  host.set("DI.Marcha", 1); rt.scanDt(100); ok(V("DO.Motor") === 1, "run: start -> motor on");
  host.set("DI.Marcha", 0); rt.scanDt(100); ok(V("DO.Motor") === 1, "run: seal-in holds motor");
  for (let i = 0; i < 40; i++) rt.scanDt(100);
  ok(V("DO.Piloto") === 1 && V("T_Arranque.ET") >= 3000, "run: TON 3000 ms -> pilot on");
  host.set("DI.Paro", 1); rt.scanDt(100); ok(V("DO.Motor") === 0, "run: stop (NC) cuts the motor");
  host.set("DI.Paro", 0); rt.scanDt(100); ok(V("DO.Motor") === 0, "run: no auto-restart after stop");
}
{
  const host = makeHost();
  const prog = compile(parse(readFileSync(join(FX, "subprogramas.json"), "utf8")), host).program;
  const rt = new LadderRuntime(host); rt.replace(prog, false);
  const st = new LadderOnlineState();
  const V = (n) => { rt.copyOnlineState(st); return st.getValue(n); };
  rt.scanDt(100);
  ok(V("M.Inicializado") === 1 && V("M.Consigna") === 80, "run: init POU (SET + MOVE 80) on first scan");
  ok(V("M.Parpadeo") === 1, "run: periodic POU runs on first scan");
  host.set("DI.Termico", 1); rt.scanDt(100); ok(V("DO.Sirena") === 1, "run: termico -> alarm (via CALL alarmas)");
  host.set("DI.Termico", 0); rt.scanDt(100); ok(V("DO.Sirena") === 0, "run: alarm clears");
  host.set("AI.Nivel", 90);
  let sir = false; for (let i = 0; i < 30; i++) { rt.scanDt(100); if (V("DO.Sirena") === 1) sir = true; }
  ok(sir, "run: level>setpoint 2 s -> alarm (compare + TON in subprogram)");
  host.set("DI.Auto", 1); host.set("DI.Marcha", 1); rt.scanDt(100); ok(V("DO.Bomba1") === 1, "run: auto -> CALL arranque_bombas");
  host.set("DI.Auto", 0); rt.scanDt(100); ok(V("DO.Bomba1") === 0, "run: no auto -> pumps reset");
}

console.log(fails === 0 ? "\nALL OK" : `\n${fails} FAILURES`);
process.exit(fails ? 1 : 0);
