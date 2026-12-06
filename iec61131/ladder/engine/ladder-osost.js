// borrell-ladder -> osoST dialect Structured Text (the subset the osoST compiler `ostc` / STLite.jar accepts:
// VAR_GLOBAL ... END_VAR + PROCEDURE name() ... END_PROCEDURE + traps). This is the deploy bridge:
//   borrell-ladder -> (this) ST -> osoST compiler -> Intel HEX (P-code) -> pcodevm runtime -> osodb.
// It lowers the COMPILED opcode list (so branch joins are already correct) and also emits the real
// osodb_bindings.cfg (<index> <tag> <mode>) that the runtime loads — closing the gap where the old
// osoLadder only printed the bindings as comments.
//
// Timing note: TON/TOF/TP use the millis() trap (the PLC's own clock), not the scan-accumulated dt of the
// JS runtime. Same contract as the previous osoST ladder path and documented in the header.

import { LadderValueKind, LadderElementType } from "./ladder-model.js";
import { Op, LadderPouKind, LadderSymbolOrigin } from "./ladder-compiled.js";
import { compile } from "./ladder-compiler.js";

const ENGINE_VERSION = "1.2.0";

export class OsoStResult {
  constructor() { this.text = null; this.bindings = ""; this.diagnostics = []; this.names = Object.create(null); }
  get success() { return this.text != null; }
}

/** A resolver that infers each host symbol's kind from its use (all readable+writable). For server-side
 *  emission where the host's tag kinds are not known up front. */
export function inferResolver(program) {
  const T = LadderElementType, kinds = new Map();
  const note = (n, k) => { if (n == null) return; const s = String(n).trim(); if (s === "") return; if (!kinds.has(s)) kinds.set(s, k); };
  const CONTACTS = [T.ContactNO, T.ContactNC, T.ContactRising, T.ContactFalling, T.Coil, T.CoilNegated, T.Set, T.Reset];
  const TC = [T.Ton, T.Tof, T.Tp, T.Ctu, T.Ctd];
  for (let pou = 0; pou < program.pouCount; pou++)
    for (const r of program.pouRungs(pou))
      for (const e of r.cells) {
        if (!e) continue;
        if (CONTACTS.includes(e.type)) note(e.operand, LadderValueKind.Bool);
        else if (e.type === T.Move) { note(e.source, LadderValueKind.Number); note(e.destination, LadderValueKind.Number); }
        else {
          if (e.type >= T.CompareEQ && e.type <= T.CompareGE) { note(e.a, LadderValueKind.Number); note(e.b, LadderValueKind.Number); }
          if (TC.includes(e.type)) note(e.preset, LadderValueKind.Number);
          if (e.type === T.Ctu || e.type === T.Ctd) note(e.resetInput, LadderValueKind.Bool);
        }
      }
  return { resolve(name) { const k = kinds.get(name); return k === undefined ? null : { kind: k, readable: true, writable: true, handle: 0 }; } };
}

/** Compiles `program` with `resolver` and emits osoST-dialect ST + the osodb_bindings.cfg. */
export function exportOsoSt(program, resolver, options = {}) {
  if (!program) throw new TypeError("program is required");
  if (!resolver || typeof resolver.resolve !== "function") throw new TypeError("resolver.resolve(name) is required");
  const res = new OsoStResult();
  const cr = compile(program, resolver);
  res.diagnostics = cr.diagnostics;
  if (!cr.success) return res;
  new Writer(program, cr.program, options, res).run();
  return res;
}

// ---- identifier sanitation ----------------------------------------------
const FOLD = "áàäâãÁÉéèíóúñÑü";
const PLAIN = "aaaaaAEeeiouNNu";
function sanitizeBase(raw) {
  let out = "";
  const s = String(raw ?? "");
  for (let i = 0; i < s.length; i++) {
    const f = FOLD.indexOf(s[i]);
    const ch = f >= 0 ? PLAIN[f] : s[i];
    out += /[A-Za-z0-9]/.test(ch) ? ch : "_";
  }
  out = out.replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (out === "") out = "v";
  if (/[0-9]/.test(out[0])) out = "v_" + out;
  return out;
}

class Writer {
  constructor(p, c, o, res) {
    this._p = p; this._c = c; this._o = o; this._res = res;
    this._used = new Set();
    this._bitName = new Array(c.bitCount);
    this._numName = new Array(c.numberCount);   // name OR {lit:"3000"} for constants
    this._timerHelp = [];   // per timer {t0, run, ipv}
    this._counterHelp = []; // per counter {prev}
    this._pouProc = new Array(c.pouList.length);
    this._globals = [];     // {decl}
    this._traps = new Set();
  }

  _uniq(base) { let id = base, k = 2; while (this._used.has(id.toLowerCase())) id = base + "_" + k++; this._used.add(id.toLowerCase()); return id; }

  run() {
    const c = this._c;
    // reserve orchestration names
    for (const r of ["main", "acc", "_FirstScan", "millis", "tag_read", "tag_write"]) this._used.add(r.toLowerCase());

    // names for symbols (bits/nums); constants become literals
    for (const s of c.symbolList) {
      if (s.origin === LadderSymbolOrigin.Constant) { this._numName[s.slot] = { lit: realLit(s.initial) }; continue; }
      const id = this._uniq(sanitizeBase(s.name));
      this._res.names[s.name] = id;
      if (s.kind === LadderValueKind.Bool) this._bitName[s.slot] = id; else this._numName[s.slot] = id;
    }
    // POU procedure names
    for (const pou of c.pouList) this._pouProc[pou.index] = pou.index === 0 ? "main" : this._uniq(sanitizeBase("sp_" + pou.name));

    // timer / counter helpers
    for (let i = 0; i < c.timerList.length; i++) {
      const t = c.timerList[i], base = sanitizeBase(t.name);
      const h = { t0: this._uniq("_t0_" + base), run: this._uniq("_run_" + base) };
      if (t.kind === LadderElementType.Tp) h.ipv = this._uniq("_ipv_" + base);
      this._timerHelp[i] = h;
      this._globals.push(h.t0 + " : DINT := 0;", h.run + " : BOOL := FALSE;");
      if (h.ipv) this._globals.push(h.ipv + " : BOOL := FALSE;");
    }
    for (let i = 0; i < c.counterList.length; i++) {
      const cc = c.counterList[i], base = sanitizeBase(cc.name);
      const h = { prev: this._uniq("_pe_" + base) };
      this._counterHelp[i] = h;
      this._globals.push(h.prev + " : BOOL := FALSE;");
    }
    // edge memories
    this._edgeName = [];
    for (let i = 0; i < c.edgeKeys.length; i++) { const id = this._uniq("_e" + (i + 1)); this._edgeName[i] = id; this._globals.push(id + " : BOOL := FALSE;"); }
    // net registers (global, reused per POU via their base ranges)
    this._netName = [];
    for (let i = 0; i < Math.max(c.netCount, 1); i++) { const id = "_n" + (i + 1); this._netName[i] = id; this._globals.push(id + " : BOOL := FALSE;"); }
    // periodic tick helpers
    this._tick = {};
    for (const pou of c.pouList) if (pou.kind === LadderPouKind.Periodic) { const id = this._uniq("_tick_" + sanitizeBase(pou.name)); this._tick[pou.index] = id; this._globals.push(id + " : DINT := 0;"); }

    // host bindings (tag_read / tag_write) and symbol declarations
    const declBool = [], declNum = [], bindings = [];
    let idx = 0;
    const inputs = [], outputs = [];
    for (const s of c.symbolList) {
      if (s.origin === LadderSymbolOrigin.Constant) continue;
      const id = s.kind === LadderValueKind.Bool ? this._bitName[s.slot] : this._numName[s.slot];
      const init = s.origin === LadderSymbolOrigin.Mark && s.initial !== 0 ? (s.kind === LadderValueKind.Bool ? " := TRUE" : " := " + realLit(s.initial)) : "";
      const ty = s.kind === LadderValueKind.Bool ? "BOOL" : "REAL";
      const line = id + " : " + ty + init + ";" + (s.origin === LadderSymbolOrigin.Host ? "" : "");
      (s.kind === LadderValueKind.Bool ? declBool : declNum).push(line);
      if (s.origin === LadderSymbolOrigin.Host) {
        const i = idx++;
        s._bindIndex = i; s._bindId = id;
        if (s.writtenByLadder) { outputs.push(s); bindings.push(i + " " + s.name + " out"); }
        else { inputs.push(s); bindings.push(i + " " + s.name + " in"); }
      }
    }
    this._inputs = inputs; this._outputs = outputs;

    // assemble the text
    const L = [];
    if (this._o.header !== false) this._header(L);
    L.push("TRAP millis() : DINT                   TRAP #12;");
    L.push("TRAP tag_read(id : DINT) : DINT        TRAP #30;");
    L.push("TRAP tag_write(id : DINT; value : DINT) TRAP #31;");
    L.push("");
    L.push("VAR_GLOBAL");
    L.push("  _FirstScan : BOOL := TRUE;");
    for (const d of declBool) L.push("  " + d);
    for (const d of declNum) L.push("  " + d);
    for (const d of this._globals) L.push("  " + d);
    L.push("END_VAR");
    L.push("");

    // subprogram PROCEDUREs
    for (const pou of c.pouList) if (pou.index !== 0) this._procedure(L, pou);
    // main
    this._mainProcedure(L);

    this._res.text = L.join("\n") + "\n";
    this._res.bindings = bindings.join("\n") + (bindings.length ? "\n" : "");
  }

  _header(L) {
    L.push("(* osoST-dialect Structured Text from borrell-ladder " + ENGINE_VERSION + " *)");
    if (this._p.name) L.push("(* Program: " + cmt(this._p.name) + " *)");
    if (this._p.description) L.push("(* " + cmt(this._p.description) + " *)");
    L.push("(* Host symbols are osodb tags via tag_read/tag_write (#30/#31); see osodb_bindings.cfg.");
    L.push("   Timers/counters use millis() (#12): the PLC clock, not the ladder scan dt. *)");
    L.push("");
  }

  _procedure(L, pou) {
    L.push("PROCEDURE " + this._pouProc[pou.index] + "()" + (pou.comment ? "  (* " + cmt(pou.comment) + " *)" : ""));
    L.push("VAR acc : BOOL; END_VAR");
    this._emitRange(L, pou.startPc, pou.endPc);
    L.push("END_PROCEDURE");
    L.push("");
  }

  _mainProcedure(L) {
    const c = this._c;
    L.push("PROCEDURE main()");
    L.push("VAR acc : BOOL; END_VAR");
    // read inputs (coerce DINT tag value -> BOOL/REAL)
    for (const s of this._inputs) {
      const rd = "tag_read(" + s._bindIndex + ")";
      L.push("  " + s._bindId + " := " + (s.kind === LadderValueKind.Bool ? "(" + rd + " <> 0)" : "TO_REAL(" + rd + ")") + ";");
    }
    // init POUs on first scan
    const inits = c.pouList.filter((p) => p.kind === LadderPouKind.FirstScan && p.enabled);
    if (inits.length) { L.push("  IF _FirstScan THEN"); for (const p of inits) L.push("    " + this._pouProc[p.index] + "();"); L.push("  END_IF;"); }
    // main's own rungs
    this._emitRange(L, c.pouList[0].startPc, c.pouList[0].endPc);
    // periodic POUs
    for (const p of c.pouList) {
      if (p.kind !== LadderPouKind.Periodic || !p.enabled) continue;
      const tk = this._tick[p.index];
      L.push("  IF _FirstScan OR (millis() - " + tk + ") >= " + p.periodMs + " THEN");
      L.push("    " + this._pouProc[p.index] + "(); " + tk + " := millis();");
      L.push("  END_IF;");
    }
    // write outputs (coerce BOOL/REAL -> DINT tag value)
    for (const s of this._outputs) {
      const val = s.kind === LadderValueKind.Bool ? s._bindId + " ? 1 : 0" : "REAL_TO_INT(" + s._bindId + ")";
      L.push("  tag_write(" + s._bindIndex + ", " + val + ");");
    }
    L.push("  _FirstScan := FALSE;");
    L.push("END_PROCEDURE");
    L.push("");
  }

  // lower the opcode range [start, end) to ST statements (one accumulator `acc` + global nets)
  _emitRange(L, start, end) {
    const c = this._c, I = "  ";
    const bn = (s) => this._bitName[s];
    const nn = (s) => { const v = this._numName[s]; return typeof v === "object" ? v.lit : v; };
    for (let pc = start; pc < end; pc++) {
      const ins = c.code[pc];
      switch (ins.op) {
        case Op.LdTrue: L.push(I + "acc := TRUE;"); break;
        case Op.Ld: L.push(I + "acc := " + bn(ins.a) + ";"); break;
        case Op.LdN: L.push(I + "acc := NOT " + bn(ins.a) + ";"); break;
        case Op.LdNet: L.push(I + "acc := " + this._netName[ins.a] + ";"); break;
        case Op.StNet: L.push(I + this._netName[ins.a] + " := acc;"); break;
        case Op.OrNet: L.push(I + this._netName[ins.a] + " := " + this._netName[ins.a] + " OR acc;"); break;
        case Op.And: L.push(I + "acc := acc AND " + bn(ins.a) + ";"); break;
        case Op.AndN: L.push(I + "acc := acc AND NOT " + bn(ins.a) + ";"); break;
        case Op.AndRise: L.push(I + "acc := acc AND (" + bn(ins.a) + " AND NOT " + this._edgeName[ins.b] + ");", I + this._edgeName[ins.b] + " := " + bn(ins.a) + ";"); break;
        case Op.AndFall: L.push(I + "acc := acc AND (NOT " + bn(ins.a) + " AND " + this._edgeName[ins.b] + ");", I + this._edgeName[ins.b] + " := " + bn(ins.a) + ";"); break;
        case Op.CmpEQ: case Op.CmpNE: case Op.CmpLT: case Op.CmpLE: case Op.CmpGT: case Op.CmpGE:
          L.push(I + "acc := acc AND (" + nn(ins.a) + " " + cmpOp(ins.op) + " " + nn(ins.b) + ");"); break;
        case Op.Out: L.push(I + bn(ins.a) + " := acc;"); break;
        case Op.OutN: L.push(I + bn(ins.a) + " := NOT acc;"); break;
        case Op.Set: L.push(I + "IF acc THEN " + bn(ins.a) + " := TRUE; END_IF;"); break;
        case Op.Rst: L.push(I + "IF acc THEN " + bn(ins.a) + " := FALSE; END_IF;"); break;
        case Op.Ton: this._timer(L, ins.a, "TON"); break;
        case Op.Tof: this._timer(L, ins.a, "TOF"); break;
        case Op.Tp: this._timer(L, ins.a, "TP"); break;
        case Op.Ctu: this._counter(L, ins.a, true); break;
        case Op.Ctd: this._counter(L, ins.a, false); break;
        case Op.RstTimer: { const t = c.timerList[ins.a], h = this._timerHelp[ins.a];
          L.push(I + "IF acc THEN " + h.run + " := FALSE; " + bn(t.qSlot) + " := FALSE; " + nn(t.etSlot) + " := 0.0; END_IF;"); break; }
        case Op.RstCounter: { const cc = c.counterList[ins.a], up = cc.kind === LadderElementType.Ctu;
          L.push(I + "IF acc THEN " + nn(cc.cvSlot) + " := 0.0; " + bn(cc.qSlot) + " := " + (up ? "(0.0 >= " + nn(cc.presetSlot) + ")" : "TRUE") + "; END_IF;"); break; }
        case Op.Move: L.push(I + "IF acc THEN " + nn(ins.a) + " := " + nn(ins.b) + "; END_IF;"); break;
        case Op.Power: break;
        case Op.Call: L.push(I + "IF acc THEN " + this._pouProc[ins.a] + "(); END_IF;"); break;
        case Op.Ret: L.push(I + "IF acc THEN RETURN; END_IF;"); break;
        case Op.End: break;
      }
    }
  }

  _timer(L, ti, kind) {
    const c = this._c, t = c.timerList[ti], h = this._timerHelp[ti], I = "  ";
    const Q = this._bitName[t.qSlot], ET = this._numName[t.etSlot], PT = (typeof this._numName[t.presetSlot] === "object" ? this._numName[t.presetSlot].lit : this._numName[t.presetSlot]);
    if (kind === "TON") {
      L.push(
        I + "IF acc THEN",
        I + "  IF NOT " + h.run + " THEN " + h.t0 + " := millis(); " + h.run + " := TRUE; END_IF;",
        I + "  " + ET + " := millis() - " + h.t0 + ";",
        I + "  IF " + ET + " >= " + PT + " THEN " + ET + " := " + PT + "; " + Q + " := TRUE; ELSE " + Q + " := FALSE; END_IF;",
        I + "ELSE " + h.run + " := FALSE; " + Q + " := FALSE; " + ET + " := 0.0; END_IF;",
        I + "acc := " + Q + ";");
    } else if (kind === "TOF") {
      L.push(
        I + "IF acc THEN " + Q + " := TRUE; " + h.run + " := FALSE; " + ET + " := 0.0;",
        I + "ELSE",
        I + "  IF NOT " + h.run + " THEN " + h.t0 + " := millis(); " + h.run + " := TRUE; END_IF;",
        I + "  " + ET + " := millis() - " + h.t0 + ";",
        I + "  IF " + ET + " >= " + PT + " THEN " + ET + " := " + PT + "; " + Q + " := FALSE; END_IF;",
        I + "END_IF;",
        I + "acc := " + Q + ";");
    } else { // TP
      L.push(
        I + "IF acc AND NOT " + h.ipv + " AND NOT " + h.run + " THEN " + h.t0 + " := millis(); " + h.run + " := TRUE; END_IF;",
        I + h.ipv + " := acc;",
        I + "IF " + h.run + " THEN " + ET + " := millis() - " + h.t0 + ";",
        I + "  IF " + ET + " < " + PT + " THEN " + Q + " := TRUE; ELSE " + Q + " := FALSE; " + h.run + " := FALSE; " + ET + " := " + PT + "; END_IF;",
        I + "ELSE " + Q + " := FALSE; END_IF;",
        I + "acc := " + Q + ";");
    }
  }

  _counter(L, ci, up) {
    const c = this._c, cc = c.counterList[ci], h = this._counterHelp[ci], I = "  ";
    const Q = this._bitName[cc.qSlot], CV = this._numName[cc.cvSlot], PV = (typeof this._numName[cc.presetSlot] === "object" ? this._numName[cc.presetSlot].lit : this._numName[cc.presetSlot]);
    const reset = cc.resetSlot >= 0 ? this._bitName[cc.resetSlot] : "FALSE";
    if (up) {
      L.push(
        I + "IF " + reset + " THEN " + CV + " := 0.0;",
        I + "ELSIF acc AND NOT " + h.prev + " THEN " + CV + " := " + CV + " + 1.0; END_IF;",
        I + h.prev + " := acc;",
        I + Q + " := (" + CV + " >= " + PV + ");",
        I + "acc := " + Q + ";");
    } else {
      L.push(
        I + "IF " + reset + " THEN " + CV + " := " + PV + ";",
        I + "ELSIF acc AND NOT " + h.prev + " THEN " + CV + " := " + CV + " - 1.0; END_IF;",
        I + h.prev + " := acc;",
        I + Q + " := (" + CV + " <= 0.0);",
        I + "acc := " + Q + ";");
    }
  }
}

function cmpOp(op) { return op === Op.CmpEQ ? "=" : op === Op.CmpNE ? "<>" : op === Op.CmpLT ? "<" : op === Op.CmpLE ? "<=" : op === Op.CmpGT ? ">" : ">="; }
function realLit(v) { if (!Number.isFinite(v)) return "0.0"; let s = String(v); if (!/[.eE]/.test(s)) s += ".0"; return s; }
function cmt(s) { return String(s).split("(*").join("( *").split("*)").join("* )").replace(/[\r\n]/g, " "); }
