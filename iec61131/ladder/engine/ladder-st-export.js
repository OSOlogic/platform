// borrell-ladder -> IEC 61131-3 Structured Text.
// JS port of Borrell.Ladder/LadderStExport.cs. Compiles first (errors abort), then writes:
// one FUNCTION_BLOCK per subprogram (SP_name + a global instance), main as the PROGRAM (init POUs on the
// first scan, then main's rungs, then the periodic POUs), and a CONFIGURATION with the globals and a cyclic
// TASK. This is the bridge to the osoST toolchain (ST -> HEX -> P-code runtime).

import {
  LadderSubprogram, LadderValueKind, LadderElementType, LadderElementTypes, LadderPouRun,
} from "./ladder-model.js";
import { typeName, tryParseNumber } from "./ladder-json.js";
import { LadderSymbolOrigin } from "./ladder-compiled.js";
import { compile } from "./ladder-compiler.js";

const ENGINE_VERSION = "1.2.0";

/** Options of the ST export. */
export class LadderStOptions {
  constructor(init = {}) {
    this.programName = init.programName ?? null;  // null = program.name, else "Ladder"
    this.scanMs = init.scanMs ?? 100;             // TASK interval (ms)
    this.header = init.header ?? true;            // write the explanatory header comment
  }
}

/** Result of the ST export: { text|null, diagnostics, notes[], names{}, success }. */
export class LadderStResult {
  constructor() { this.text = null; this.diagnostics = []; this.notes = []; this.names = Object.create(null); }
  get success() { return this.text != null; }
}

/** Compiles with `resolver` (or an inferring one) and exports. */
export function exportSt(program, resolver = null, options = null) {
  if (!program) throw new TypeError("program is required");
  const res = new LadderStResult();
  const rslv = resolver ?? new InferringResolver(program);
  const cr = compile(program, rslv);
  res.diagnostics = cr.diagnostics;
  if (!cr.success) return res;
  new Writer(program, cr.program, options ?? new LadderStOptions(), res).run();
  return res;
}

// ---- resolver inferred from the usage -----------------------------------

class InferringResolver {
  constructor(p) {
    this._kind = new Map();
    const T = LadderElementType;
    for (let pou = 0; pou < p.pouCount; pou++)
      for (const r of p.pouRungs(pou))
        for (const e of (r?.cells ?? [])) {
          if (!e) continue;
          switch (e.type) {
            case T.ContactNO: case T.ContactNC: case T.ContactRising: case T.ContactFalling:
            case T.Coil: case T.CoilNegated: case T.Set: case T.Reset:
              this._note(e.operand, LadderValueKind.Bool); break;
            case T.Move: this._note(e.source, LadderValueKind.Number); this._note(e.destination, LadderValueKind.Number); break;
            default:
              if (LadderElementTypes.isCompare(e.type)) { this._note(e.a, LadderValueKind.Number); this._note(e.b, LadderValueKind.Number); }
              if (LadderElementTypes.isTimer(e.type) || LadderElementTypes.isCounter(e.type)) this._note(e.preset, LadderValueKind.Number);
              if (LadderElementTypes.isCounter(e.type)) this._note(e.resetInput, LadderValueKind.Bool);
              break;
          }
        }
  }
  _note(name, k) { if (name == null || String(name).trim() === "") return; const n = String(name).trim(); if (!this._kind.has(n)) this._kind.set(n, k); }
  resolve(name) { const k = this._kind.get(name); return k === undefined ? null : { kind: k, readable: true, writable: true, handle: 0 }; }
}

// ---- names --------------------------------------------------------------

const KEYWORDS = new Set([
  "ABS", "ACTION", "AND", "ANY", "ARRAY", "AT", "BOOL", "BY", "BYTE", "CASE", "CLASS", "CONFIGURATION", "CONSTANT",
  "CTD", "CTU", "CTUD", "DATE", "DATE_AND_TIME", "DINT", "DO", "DT", "DWORD", "ELSE", "ELSIF", "EN", "END_ACTION",
  "END_CASE", "END_CONFIGURATION", "END_FOR", "END_FUNCTION", "END_FUNCTION_BLOCK", "END_IF", "END_PROGRAM",
  "END_REPEAT", "END_RESOURCE", "END_STEP", "END_STRUCT", "END_TRANSITION", "END_TYPE", "END_VAR", "END_WHILE", "ENO",
  "EXIT", "FALSE", "F_EDGE", "F_TRIG", "FOR", "FROM", "FUNCTION", "FUNCTION_BLOCK", "IF", "INITIAL_STEP", "INT",
  "INTERVAL", "LINT", "LREAL", "LWORD", "MAX", "MIN", "MOD", "MOVE", "NOT", "OF", "ON", "OR", "PRIORITY", "PROGRAM",
  "R_EDGE", "R_TRIG", "READ_ONLY", "READ_WRITE", "REAL", "REPEAT", "RESOURCE", "RETAIN", "NON_RETAIN", "RETURN", "RS",
  "SEL", "SINGLE", "SINT", "SR", "STEP", "STRING", "STRUCT", "TASK", "THEN", "TIME", "TIME_OF_DAY", "TO", "TOD", "TOF",
  "TON", "TP", "TRANSITION", "TRUE", "TYPE", "UDINT", "UINT", "ULINT", "UNTIL", "USINT", "VAR", "VAR_ACCESS",
  "VAR_CONFIG", "VAR_EXTERNAL", "VAR_GLOBAL", "VAR_IN_OUT", "VAR_INPUT", "VAR_OUTPUT", "VAR_TEMP", "WHILE", "WITH",
  "WORD", "WSTRING", "XOR", "Q", "IN", "PT", "ET", "CV", "PV", "R", "S", "LD", "CU", "CLK", "PLC",
]);
const FOLD = "áàäâãåÁÀÄÂÃÅéèëêÉÈËÊíìïîÍÌÏÎóòöôõÓÒÖÔÕúùüûÚÙÜÛñÑçÇ";
const PLAIN = "aaaaaaAAAAAAeeeeEEEEiiiiIIIIoooooOOOOOuuuuUUUUnNcC";

class Names {
  constructor() { this._used = new Set(); }  // uppercased
  reserve(id) { this._used.add(id.toUpperCase()); }
  make(raw, prefix = "") {
    let sb = "";
    const s = raw == null ? "" : String(raw);
    for (let i = 0; i < s.length; i++) {
      const ch0 = s[i];
      const fold = FOLD.indexOf(ch0);
      const ch = fold >= 0 ? PLAIN[fold] : ch0;
      const ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
      const c = ok ? ch : "_";
      if (c === "_" && (sb.length === 0 || sb[sb.length - 1] === "_")) continue;  // no leading/double _
      sb += c;
    }
    while (sb.length > 0 && sb[sb.length - 1] === "_") sb = sb.slice(0, -1);
    let id = prefix + sb;
    if (id.length === 0) id = "v";
    if (id[0] >= "0" && id[0] <= "9") id = "v_" + id;
    if (KEYWORDS.has(id.toUpperCase())) id += "_v";
    const baseId = id;
    for (let k = 2; this._used.has(id.toUpperCase()); k++) id = baseId + "_" + k;
    this._used.add(id.toUpperCase());
    return id;
  }
}

// small string builder with a char-length (mirrors StringBuilder.Length checks)
class Sb {
  constructor() { this.parts = []; this.len = 0; }
  append(x) { x = String(x); this.parts.push(x); this.len += x.length; return this; }
  get length() { return this.len; }
  toString() { return this.parts.join(""); }
}

class Global { constructor() { this.id = ""; this.type = ""; this.comment = ""; this.init = ""; this.retain = false; } }

class PouCtx {
  constructor() {
    this.body = new Sb();
    this.externals = [];          // global ids in order of first use
    this.externalSet = new Set();
    this.edges = [];              // [id, comment]
    this.nets = 0;
    this.usesPwr = false;
    this.indent = "    ";
  }
}

const ID_KEY = "\u0001";  // prefix for the id-keyed entries of _globals

class Writer {
  constructor(p, c, o, res) {
    this._p = p; this._c = c; this._o = o; this._res = res;
    this._names = new Names();
    this._globals = new Map();     // by ladder name, and by ID_KEY+id
    this._globalOrder = [];
    this._instances = new Map();   // instance name -> element
    this._pouType = new Array(p.pouCount);
    this._pouInst = new Array(p.pouCount);
    this._notes = new Set();
    this._ctx = new PouCtx();
    this._edgeCounter = 0;
  }

  _note(text) { if (!this._notes.has(text)) { this._notes.add(text); this._res.notes.push(text); } }

  run() {
    for (const r of ["_pwr", "_FirstScan", "Config", "Res1", "MainTask", "MainInstance", "main_rungs"]) this._names.reserve(r);
    const progName = this._names.make(this._o.programName ?? this._p.name ?? "Ladder");
    this._res.names[LadderSubprogram.MainName] = progName;

    // instances first, then subprograms, then operands
    for (let pou = 0; pou < this._p.pouCount; pou++)
      for (const r of this._p.pouRungs(pou))
        for (const e of r.cells)
          if (e && (LadderElementTypes.isTimer(e.type) || LadderElementTypes.isCounter(e.type))) {
            const name = e.instance.trim();
            this._instances.set(name, e);
            const g = this._addGlobal(name, typeName(e.type), typeName(e.type) + " instance '" + name + "'");
            g.retain = LadderElementTypes.isTimer(e.type) ? (findByName(this._c.timerList, name)?.retain === true) : (findByName(this._c.counterList, name)?.retain === true);
          }
    for (let pou = 1; pou < this._p.pouCount; pou++) {
      const sp = this._p.subprograms[pou - 1];
      this._pouType[pou] = this._names.make(sp.name, "SP_");
      this._pouInst[pou] = this._names.make(sp.name);
      this._res.names[sp.name] = this._pouInst[pou];
      this._addGlobalId(this._pouInst[pou], this._pouType[pou], "subprogram '" + sp.name + "' (" + this._runText(pou) + ")");
    }
    for (const s of this._c.symbolList) {
      if (s.origin === LadderSymbolOrigin.Mark) {
        const g = this._addGlobal(s.name, s.kind === LadderValueKind.Bool ? "BOOL" : "LREAL", "mark " + s.name);
        g.retain = s.retain;
        if (s.initial !== 0) g.init = s.kind === LadderValueKind.Bool ? "TRUE" : this._real(s.initial);
      } else if (s.origin === LadderSymbolOrigin.Host) {
        const g = this._addGlobal(s.name, s.kind === LadderValueKind.Bool ? "BOOL" : "LREAL",
          "host " + s.name + (s.writtenByLadder ? " (output of the ladder)" : " (input)"));
        g.retain = s.retain;
      }
    }

    const sb = new Sb();
    if (this._o.header) this._header(sb);
    const mainHasRet = this._hasRet(0);
    for (let pou = 1; pou < this._p.pouCount; pou++) this._fb(sb, pou);
    let mainFb = null;
    if (mainHasRet) {
      mainFb = this._names.make(progName + "_MAIN");
      this._fbCore(sb, 0, mainFb, "The rungs of main (a FUNCTION_BLOCK because main has RET: RETURN ends only this block).");
    }
    this._program(sb, progName, mainFb);
    this._configuration(sb, progName);
    if (this._res.notes.length > 0) {
      sb.append("\n(* Export notes:\n");
      for (const n of this._res.notes) sb.append("   - ").append(cmt(n)).append("\n");
      sb.append("*)\n");
    }
    this._res.text = sb.toString();
  }

  _runText(pou) {
    const sp = this._p.subprograms[pou - 1];
    const run = sp.run === LadderPouRun.Periodic ? "periodic, every " + sp.periodMs + " ms"
      : sp.run === LadderPouRun.FirstScan ? "init, first scan" : "called with CALL";
    return run + (sp.enabled ? "" : ", disabled");
  }

  _addGlobal(ladderName, type, comment) {
    const existing = this._globals.get(ladderName);
    if (existing) return existing;
    const g = this._addGlobalId(this._names.make(ladderName), type, comment);
    this._globals.set(ladderName, g);
    this._res.names[ladderName] = g.id;
    return g;
  }
  _addGlobalId(id, type, comment) {
    const g = new Global(); g.id = id; g.type = type; g.comment = comment;
    this._globalOrder.push(g);
    this._globals.set(ID_KEY + id, g);
    return g;
  }
  _ext(g) { if (!this._ctx.externalSet.has(g.id)) { this._ctx.externalSet.add(g.id); this._ctx.externals.push(g.id); } return g.id; }
  _byId(id) { return this._globals.get(ID_KEY + id); }

  _hasRet(pou) {
    for (const r of this._p.pouRungs(pou)) for (const e of r.cells) if (e && e.type === LadderElementType.Return) return true;
    return false;
  }

  // ---- header / blocks --------------------------------------------------

  _header(sb) {
    sb.append("(* IEC 61131-3 Structured Text exported by Borrell.Ladder ").append(ENGINE_VERSION).append(" from borrell-ladder *)\n");
    if (this._p.name) sb.append("(* Program: ").append(cmt(this._p.name)).append(" *)\n");
    if (this._p.description) sb.append("(* ").append(cmt(this._p.description)).append(" *)\n");
    sb.append("(* Notes:\n");
    sb.append("   - Host symbols are VAR_GLOBAL of the CONFIGURATION: bind them to the I/O of the target (AT %I / %Q).\n");
    sb.append("   - Numbers are LREAL; timer presets and ET are in ms (LREAL_TO_TIME / TIME_TO_LREAL: ms, check the target).\n");
    sb.append("   - TON/TOF/TP/CTU/CTD are the standard function blocks; the ladder runtime measures the scan time, the PLC its own clock.\n");
    sb.append("   - P/N contacts use explicit edge memories (_eN), as the ladder runtime (no edge on the first scan for N).\n");
    sb.append("   - Retained marks, counters and timers (ladder 'retain') are in VAR_GLOBAL RETAIN.\n");
    sb.append("   - A subprogram not called is not executed: its outputs keep their value and its timers freeze, as in the ladder.\n");
    sb.append("   - Periodic subprograms are scheduled with a free running TON in the PROGRAM (alternative: a TASK with INTERVAL).\n");
    sb.append("*)\n\n");
  }

  _fb(sb, pou) {
    const sp = this._p.subprograms[pou - 1];
    const text = "Subprogram '" + sp.name + "' (" + this._runText(pou) + ")" + (!sp.comment ? "" : ": " + sp.comment);
    this._fbCore(sb, pou, this._pouType[pou], text);
  }

  _fbCore(sb, pou, type, comment) {
    this._ctx = new PouCtx();
    this._rungs(pou);
    if (this._ctx.body.length === 0) this._ctx.body.append("    ; (* no rungs *)\n");
    sb.append("FUNCTION_BLOCK ").append(type).append("\n");
    sb.append("(* ").append(cmt(comment)).append(" *)\n");
    this._decls(sb, null);
    sb.append(this._ctx.body.toString());
    sb.append("END_FUNCTION_BLOCK\n\n");
  }

  _decls(sb, extraLocals) {
    if (this._ctx.externals.length > 0) {
      sb.append("VAR_EXTERNAL\n");
      for (const id of this._ctx.externals) {
        const g = this._byId(id);
        sb.append("    ").append(g.id).append(" : ").append(g.type).append("; (* ").append(cmt(g.comment)).append(" *)\n");
      }
      sb.append("END_VAR\n");
    }
    const locals = [];
    if (extraLocals) locals.push(...extraLocals);
    if (this._ctx.usesPwr) locals.push("_pwr : BOOL; (* power of the rung being evaluated *)");
    for (let i = 1; i <= this._ctx.nets; i++) locals.push("_n" + i + " : BOOL; (* node where branches join *)");
    for (const [id, c] of this._ctx.edges) locals.push(id + " : BOOL; (* edge memory: " + cmt(c) + " *)");
    if (locals.length > 0) {
      sb.append("VAR\n");
      for (const l of locals) sb.append("    ").append(l).append("\n");
      sb.append("END_VAR\n");
    }
  }

  _program(sb, name, mainFb) {
    this._ctx = new PouCtx();
    const extra = ["_FirstScan : BOOL := TRUE; (* first scan after a (re)start: the init subprograms *)"];
    const body = this._ctx.body;
    let anyInit = false;
    for (let pou = 1; pou < this._p.pouCount; pou++) {
      const sp = this._p.subprograms[pou - 1];
      if (sp.run !== LadderPouRun.FirstScan) continue;
      if (!anyInit) { body.append("    (* init subprograms: first scan after a cold start, before main *)\n    IF _FirstScan THEN\n"); anyInit = true; }
      if (!sp.enabled) { body.append("        (* ").append(cmt(sp.name)).append(": disabled *)\n"); continue; }
      body.append("        ").append(this._ext(this._byId(this._pouInst[pou]))).append("();\n");
    }
    if (anyInit) body.append("    END_IF;\n");
    if (mainFb != null) {
      extra.push("main_rungs : " + mainFb + "; (* the rungs of main *)");
      body.append("    (* main *)\n    main_rungs();\n");
    } else this._rungs(0);
    let anyPeriodic = false;
    for (let pou = 1; pou < this._p.pouCount; pou++) {
      const sp = this._p.subprograms[pou - 1];
      if (sp.run !== LadderPouRun.Periodic) continue;
      if (!anyPeriodic) { body.append("    (* periodic subprograms, after main *)\n"); anyPeriodic = true; }
      if (!sp.enabled) { body.append("    (* ").append(cmt(sp.name)).append(": disabled *)\n"); continue; }
      const tick = this._names.make("_tick_" + sp.name);
      extra.push(tick + " : TON; (* schedule of '" + cmt(sp.name) + "', every " + sp.periodMs + " ms *)");
      body.append("    ").append(tick).append("(IN := NOT ").append(tick).append(".Q, PT := ").append(time(sp.periodMs)).append(");\n");
      body.append("    IF _FirstScan OR ").append(tick).append(".Q THEN\n        ").append(this._ext(this._byId(this._pouInst[pou]))).append("();\n    END_IF;\n");
    }
    body.append("    _FirstScan := FALSE;\n");
    sb.append("PROGRAM ").append(name).append("\n");
    sb.append("(* main: runs on every scan").append(!this._p.description ? "" : ". " + cmt(this._p.description)).append(" *)\n");
    this._decls(sb, extra);
    sb.append(body.toString());
    sb.append("END_PROGRAM\n\n");
  }

  _configuration(sb, prog) {
    sb.append("CONFIGURATION Config\n");
    const block = (retain) => {
      let any = false;
      for (const g of this._globalOrder) {
        if (g.retain !== retain) continue;
        if (!any) { sb.append(retain ? "    VAR_GLOBAL RETAIN\n" : "    VAR_GLOBAL\n"); any = true; }
        sb.append("        ").append(g.id).append(" : ").append(g.type);
        if (g.init.length > 0) sb.append(" := ").append(g.init);
        sb.append("; (* ").append(cmt(g.comment)).append(" *)\n");
      }
      if (any) sb.append("    END_VAR\n");
    };
    block(false);
    block(true);
    sb.append("    RESOURCE Res1 ON PLC\n");
    sb.append("        TASK MainTask(INTERVAL := ").append(time(Math.max(1, this._o.scanMs))).append(", PRIORITY := 1);\n");
    sb.append("        PROGRAM MainInstance WITH MainTask : ").append(prog).append(";\n");
    sb.append("    END_RESOURCE\n");
    sb.append("END_CONFIGURATION\n");
  }

  // ---- rungs ------------------------------------------------------------

  _rungs(pou) {
    const list = this._p.pouRungs(pou);
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.section) this._ctx.body.append("    (* ===== ").append(cmt(r.section)).append(" ===== *)\n");
      this._ctx.body.append("    (* Rung ").append(i + 1).append(!r.comment ? "" : ": " + cmt(r.comment)).append(" *)\n");
      this._rung(pou, r);
    }
  }

  _rung(pou, rung) {
    const els = [];
    for (const e of rung.cells) if (e) els.push(e);
    els.sort((a, b) => a.column !== b.column ? a.column - b.column : a.row - b.row);
    if (els.length === 0) { this._ctx.body.append("    ;\n"); return; }
    const stride = rung.columns + 1, nodes = rung.rows * stride;
    const parent = new Array(nodes); for (let i = 0; i < nodes; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    for (let r = 1; r < rung.rows; r++) union(0, r * stride);
    for (const l of rung.links) union(l.row * stride + l.column, (l.row + 1) * stride + l.column);
    const netOf = new Array(nodes); const map = new Map();
    for (let i = 0; i < nodes; i++) { const root = find(i); let n = map.get(root); if (n === undefined) { n = map.size; map.set(root, n); } netOf[i] = n; }
    const rail = netOf[0], nets = map.size, count = els.length;
    const inNet = new Array(count), outNet = new Array(count);
    const drivers = Array.from({ length: nets }, () => []);
    const consumers = Array.from({ length: nets }, () => []);
    for (let i = 0; i < count; i++) {
      inNet[i] = netOf[els[i].row * stride + els[i].column];
      outNet[i] = netOf[els[i].row * stride + els[i].column + 1];
      drivers[outNet[i]].push(i);
      consumers[inNet[i]].push(i);
    }
    const netVar = new Array(nets).fill(null);
    let used = 0;
    const pending = new Array(nets); for (let n = 0; n < nets; n++) pending[n] = drivers[n].length;
    const ready = [rail]; let head = 0;
    while (head < ready.length) {
      const n = ready[head++];
      for (const first of consumers[n]) {
        let acc = n === rail ? "TRUE" : netVar[n];
        let i = first;
        while (true) {
          const m = outNet[i];
          acc = this._element(pou, els[i], acc, consumers[m].length === 0);
          if (consumers[m].length === 0) break;
          if (drivers[m].length === 1 && consumers[m].length === 1) { i = consumers[m][0]; continue; }
          if (netVar[m] == null) { netVar[m] = "_n" + (++used); this._line(netVar[m] + " := " + acc + ";"); }
          else this._line(netVar[m] + " := " + netVar[m] + " OR " + paren(acc) + ";");
          if (--pending[m] === 0) ready.push(m);
          break;
        }
      }
    }
    this._ctx.nets = Math.max(this._ctx.nets, used);
  }

  _line(s) { this._ctx.body.append(this._ctx.indent).append(s).append("\n"); }

  _keep(acc, last) {
    if (last || acc === "TRUE" || acc === "_pwr") return acc;
    this._ctx.usesPwr = true;
    this._line("_pwr := " + acc + ";");
    return "_pwr";
  }
  _if(acc, statement) { if (acc === "TRUE") this._line(statement); else this._line("IF " + acc + " THEN " + statement + " END_IF;"); }

  _element(pou, e, acc, last) {
    const T = LadderElementType;
    switch (e.type) {
      case T.Wire: return acc;
      case T.ContactNO: return and(acc, this._bit(e.operand));
      case T.ContactNC: return and(acc, "NOT " + this._bit(e.operand));
      case T.ContactRising: case T.ContactFalling: {
        const rise = e.type === T.ContactRising;
        const x = this._bit(e.operand);
        const m = "_e" + (++this._edgeCounter);
        this._ctx.edges.push([m, (rise ? "P " : "N ") + e.operand.trim()]);
        this._ctx.usesPwr = true;
        this._line("_pwr := " + and(acc, rise ? x + " AND NOT " + m : "NOT " + x + " AND " + m) + "; (* " + (rise ? "rising" : "falling") + " edge of " + cmt(e.operand.trim()) + " *)");
        this._line(m + " := " + x + ";");
        return "_pwr";
      }
      case T.Coil: acc = this._keep(acc, last); this._line(this._bit(e.operand) + " := " + acc + ";"); return acc;
      case T.CoilNegated: acc = this._keep(acc, last); this._line(this._bit(e.operand) + " := NOT " + paren(acc) + ";"); return acc;
      case T.Set: acc = this._keep(acc, last); this._if(acc, this._bit(e.operand) + " := TRUE;"); return acc;
      case T.Reset: {
        acc = this._keep(acc, last);
        const name = (e.operand ?? "").trim();
        const inst = this._instances.get(name);
        if (inst) {
          const id = this._ext(this._globals.get(name));
          if (LadderElementTypes.isTimer(inst.type)) {
            this._if(acc, id + "(IN := FALSE);");
            if (inst.type !== T.Ton)
              this._note("RESET of the " + typeName(inst.type) + " '" + name + "' is written as IN := FALSE: a " + typeName(inst.type) +
                " of the standard does not stop at once (the ladder sets Q = 0 and ET = 0).");
          } else if (inst.type === T.Ctu) this._if(acc, id + "(R := TRUE);");
          else this._if(acc, id + "(LD := TRUE, PV := 0); (* the ladder RESET sets CV = 0 *)");
          return acc;
        }
        this._if(acc, this._bit(e.operand) + " := FALSE;");
        return acc;
      }
      case T.Ton: case T.Tof: case T.Tp: {
        const name = e.instance.trim();
        this._line(this._ext(this._globals.get(name)) + "(IN := " + acc + ", PT := " + this._pt(e.preset) + ");");
        return this._globals.get(name).id + ".Q";
      }
      case T.Ctu: case T.Ctd: {
        const name = e.instance.trim();
        const id = this._ext(this._globals.get(name));
        const reset = (e.resetInput == null || String(e.resetInput).trim() === "") ? "FALSE" : this._bit(e.resetInput);
        this._line(e.type === T.Ctu
          ? id + "(CU := " + acc + ", R := " + reset + ", PV := " + this._pv(e.preset) + ");"
          : id + "(CD := " + acc + ", LD := " + reset + ", PV := " + this._pv(e.preset) + ");");
        return id + ".Q";
      }
      case T.Move: acc = this._keep(acc, last); this._if(acc, this._num(e.destination) + " := " + this._num(e.source) + ";"); return acc;
      case T.Call: {
        acc = this._keep(acc, last);
        const to = this._c.findPou((e.operand ?? "").trim());
        if (to <= 0 || !this._p.subprograms[to - 1].enabled) { this._line("(* CALL " + cmt((e.operand ?? "").trim()) + ": disabled, it does nothing *)"); return acc; }
        this._if(acc, this._ext(this._byId(this._pouInst[to])) + "();");
        return acc;
      }
      case T.Return: this._if(acc, "RETURN;"); return acc;
      default: {
        const op = e.type === T.CompareEQ ? " = " : e.type === T.CompareNE ? " <> " : e.type === T.CompareLT ? " < "
          : e.type === T.CompareLE ? " <= " : e.type === T.CompareGT ? " > " : " >= ";
        return and(acc, "(" + this._num(e.a) + op + this._num(e.b) + ")");
      }
    }
  }

  // ---- operands ---------------------------------------------------------

  _bit(raw) {
    const name = (raw ?? "").trim();
    const g = this._globals.get(name);
    if (g) return this._ext(g);
    const dot = name.lastIndexOf(".");
    if (dot > 0 && this._instances.has(name.substring(0, dot))) return this._ext(this._globals.get(name.substring(0, dot))) + "." + name.substring(dot + 1);
    return name;
  }

  _num(raw) {
    const name = (raw ?? "").trim();
    const v = tryParseNumber(name);
    if (v != null) return this._real(v);
    const g = this._globals.get(name);
    if (g) return this._ext(g);
    const dot = name.lastIndexOf(".");
    if (dot > 0) {
      const inst = this._instances.get(name.substring(0, dot));
      if (inst) {
        const id = this._ext(this._globals.get(name.substring(0, dot)));
        const member = name.substring(dot + 1);
        if (member === "ET") return "TIME_TO_LREAL(" + id + ".ET)";
        if (member === "CV") return "INT_TO_LREAL(" + id + ".CV)";
        return this._num(inst.preset);   // PT / PV
      }
    }
    return name;
  }

  _pt(preset) {
    const p = String(preset).trim();
    const v = tryParseNumber(p);
    return v != null ? time(v) : "LREAL_TO_TIME(" + this._num(p) + ")";
  }
  _pv(preset) {
    const p = String(preset).trim();
    const v = tryParseNumber(p);
    if (v != null) {
      const r = roundHalfEven(v);
      if (r > 32767 || r < -32768) this._note("Counter preset " + p + " does not fit in the INT of the standard counters.");
      return String(Math.max(Math.min(r, 32767), -32768));
    }
    return "LREAL_TO_INT(" + this._num(p) + ")";
  }

  _real(v) {
    if (Number.isNaN(v) || !Number.isFinite(v)) { this._note("A constant that is not a finite number is written as 0.0."); return "0.0"; }
    let s = String(Math.abs(v));
    const e = s.search(/[Ee]/);
    let mant = e >= 0 ? s.substring(0, e) : s;
    const exp = e >= 0 ? "E" + s.substring(e + 1) : "";
    if (mant.indexOf(".") < 0) mant += ".0";
    s = mant + exp;
    return v < 0 ? "(-" + s + ")" : s;
  }
}

function findByName(list, n) { for (const x of list) if (x.name === n) return x; return null; }
function atomic(e) { for (const ch of e) if (ch === " " || ch === "(") return false; return true; }
function paren(e) { return atomic(e) ? e : "(" + e + ")"; }
function and(acc, term) { return acc === "TRUE" ? term : acc + " AND " + term; }
function roundHalfEven(v) {
  const fl = Math.floor(v), diff = v - fl;
  if (diff < 0.5) return fl; if (diff > 0.5) return fl + 1; return (fl % 2 === 0) ? fl : fl + 1;
}
function time(ms) {
  if (!(ms > 0)) return "T#0ms";
  const whole = ms === Math.floor(ms) && ms < 1e15;
  return "T#" + (whole ? String(Math.trunc(ms)) : trim3(ms)) + "ms";
}
function trim3(ms) { let s = ms.toFixed(3); s = s.replace(/0+$/, "").replace(/\.$/, ""); return s; }
/** Text for inside a comment: no comment delimiters, one line. */
function cmt(s) { return String(s).split("(*").join("( *").split("*)").join("* )").replace(/\r/g, " ").replace(/\n/g, " "); }
