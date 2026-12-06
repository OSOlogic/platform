// borrell-ladder — validator + compiler (source model -> flat instruction list).
// JS port of Borrell.Ladder/LadderCompiler.cs. Faithful: same checks, same diagnostic codes, same opcode
// emission (union-find connectivity + per-POU net registers for branch joins ORB/ANB).
//
// Resolver contract (ILadderSymbolResolver): an object with
//     resolve(name) -> { kind, readable, writable, handle } | null
// where kind is LadderValueKind. It is called at compile time; names starting with "M." and timer/counter
// members are never asked.

import {
  LadderProgram, LadderSubprogram, LadderRung, LadderValueKind, LadderPouRun,
  LadderElementType, LadderElementTypes,
} from "./ladder-model.js";
import { typeName, tryParseNumber } from "./ladder-json.js";
import {
  Op, LadderPouKind, LadderSymbolOrigin, LadderSeverity,
  LadderInstruction, LadderPouInfo, LadderRungInfo, LadderSymbolInfo, LadderElementInfo,
  LadderTimerInfo, LadderCounterInfo, LadderCompiledProgram, LadderCompileResult, LadderDiagnostic,
} from "./ladder-compiled.js";

/** Largest rows/columns of a rung. */
export const MAX_GRID = 256;
/** 1.1: deepest nesting of CALLs. */
export const MAX_CALL_DEPTH = 16;

/** Validates and compiles. On errors result.program is null. */
export function compile(program, resolver) {
  if (!program) throw new TypeError("program is required");
  if (!resolver || typeof resolver.resolve !== "function") throw new TypeError("resolver.resolve(name) is required");
  return new Builder(program, resolver).run();
}

/** Validation only (same checks as compile). Returns the diagnostics array. */
export function validate(program, resolver) { return compile(program, resolver).diagnostics; }

// ---- helpers ------------------------------------------------------------

function isLetter(ch) { return /\p{L}/u.test(ch); }
function isLetterOrDigit(ch) { return /[\p{L}\p{Nd}]/u.test(ch); }
function isIdentifier(s) {
  const cps = [...s];
  if (cps.length === 0) return false;
  if (!(isLetter(cps[0]) || cps[0] === "_")) return false;
  for (const c of cps) if (!(isLetterOrDigit(c) || c === "_")) return false;
  return true;
}
function isMarkName(name) { return name.length > 2 && name.startsWith("M."); }
function kindText(k) { return k === LadderValueKind.Bool ? "bit" : "number"; }
/** Constant name, like C# double.ToString("R"). */
function numR(n) { return String(n); }

// one element's compiled code once its operands are resolved
class ElemCode { constructor() { this.op = Op.Power; this.a = 0; this.b = 0; this.ok = true; } }

class RungWork {
  constructor() {
    this.pou = 0; this.local = 0; this.rung = null; this.nets = 0;
    this.elements = [];      // LadderElement[]
    this.codes = [];         // ElemCode[]
    this.elementIndex = [];  // int[]
    this.structOk = true;
  }
}

class Builder {
  constructor(p, resolver) {
    this._p = p;
    this._resolver = resolver;
    this._diags = [];
    this._out = new LadderCompiledProgram();
    this._constants = new Map();        // number -> LadderSymbolInfo
    this._unresolved = new Set();       // string
    this._timers = new Map();           // name -> LadderTimerInfo
    this._counters = new Map();         // name -> LadderCounterInfo
    this._declaredMarks = new Set();
    this._hostReads = [];               // {sym, rung, row, col}
    this._coilPous = new Map();         // name -> int[]
    this._pouByName = new Map();        // name -> pou index
    this._rungs = [];                   // RungWork[]
    this._calls = [];                   // {from, to, gi, row, col}
    this._pouNetBase = [];
    this._edgeOccurrence = new Map();
    this._edgeKeys = [];
    this._edgeSlots = [];
    this._code = [];                    // LadderInstruction[]
    this._errors = false;
    this._bits = 0; this._nums = 0; this._maxNets = 0;
  }

  // 'rung' = global rung index (-1 = program)
  _make(sev, code, msg, rung, row, col, subject) {
    if (rung < 0) return new LadderDiagnostic(sev, code, msg, -1, null, -1, -1, -1, subject);
    const w = this._rungs[rung];
    return new LadderDiagnostic(sev, code, msg, w.pou, this._p.pouName(w.pou), w.local, row, col, subject);
  }
  _error(code, msg, rung, row, col, subject = null) {
    this._errors = true;
    this._diags.push(this._make(LadderSeverity.Error, code, msg, rung, row, col, subject));
  }
  _warn(code, msg, rung, row, col, subject = null) {
    this._diags.push(this._make(LadderSeverity.Warning, code, msg, rung, row, col, subject));
  }
  _pouDiag(sev, code, msg, pou, subject) {
    if (sev === LadderSeverity.Error) this._errors = true;
    this._diags.push(new LadderDiagnostic(sev, code, msg, pou, this._p.pouName(pou), -1, -1, -1, subject));
  }

  run() {
    this._declareMarks();
    this._declarePous();
    for (let pou = 0; pou < this._p.pouCount; pou++) {
      const list = this._p.pouRungs(pou);
      for (let r = 0; r < list.length; r++) {
        const w = new RungWork();
        w.pou = pou; w.local = r; w.rung = list[r] ?? new LadderRung();
        this._rungs.push(w);
        this._checkGrid(this._rungs.length - 1, w);
      }
    }
    for (let r = 0; r < this._rungs.length; r++) this._declareInstances(r, this._rungs[r]);
    for (let r = 0; r < this._rungs.length; r++) this._resolveOperands(r, this._rungs[r]);
    for (const hr of this._hostReads)
      if (!hr.sym.host.readable && !hr.sym.writtenByLadder)
        this._error("LDR023", "Operand '" + hr.sym.name + "' cannot be read (the host does not allow it and the ladder does not write it).", hr.rung, hr.row, hr.col, hr.sym.name);
    for (let r = 0; r < this._rungs.length; r++) this._compileRung(r, this._rungs[r], false);
    this._checkCallGraph();

    // stable order: source order (POU, rung, row, col), program/rung-level messages first
    const order = new Map();
    for (let i = 0; i < this._diags.length; i++) order.set(this._diags[i], i);
    this._diags.sort((x, y) => {
      let c = x.pou !== y.pou ? x.pou - y.pou : x.rung !== y.rung ? x.rung - y.rung
        : x.row !== y.row ? x.row - y.row : x.column - y.column;
      return c !== 0 ? c : order.get(x) - order.get(y);
    });

    if (this._errors) return new LadderCompileResult(this._diags, null);
    this._finishRetain();
    this._out.name = this._p.name;

    // net registers: each POU has its own range (a CALL never clobbers the caller's nets)
    this._pouNetBase = new Array(this._p.pouCount).fill(0);
    const pouNets = new Array(this._p.pouCount).fill(0);
    for (const w of this._rungs) pouNets[w.pou] = Math.max(pouNets[w.pou], w.nets);
    let netTotal = 0;
    for (let pou = 0; pou < this._p.pouCount; pou++) { this._pouNetBase[pou] = netTotal; netTotal += pouNets[pou]; }
    this._maxNets = netTotal;

    let gi = 0;
    for (let pou = 0; pou < this._p.pouCount; pou++) {
      const info = this._out.pouList[pou];
      info.startPc = this._code.length;
      for (; gi < this._rungs.length && this._rungs[gi].pou === pou; gi++) {
        const ri = new LadderRungInfo(); ri.pou = pou; ri.rung = this._rungs[gi].local; ri.firstInstruction = this._code.length;
        this._out.rungList.push(ri);
        this._compileRung(gi, this._rungs[gi], true);
      }
      this._code.push(new LadderInstruction(Op.End, pou, 0, -1));
      info.endPc = this._code.length;
    }
    this._out.code = this._code;
    this._out.bitCount = this._bits;
    this._out.numberCount = this._nums;
    this._out.netCount = Math.max(this._maxNets, 1);
    const cv = [], cs = [];
    for (const [k, v] of this._constants) { cv.push(k); cs.push(v.slot); }
    this._out.constantValues = cv;
    this._out.constantSlots = cs;
    this._out.edgeKeys = this._edgeKeys;
    this._out.edgeBitSlots = this._edgeSlots;
    return new LadderCompileResult(this._diags, this._out);
  }

  // ---- POUs -------------------------------------------------------------

  _declarePous() {
    const main = new LadderPouInfo();
    main.index = 0; main.name = LadderSubprogram.MainName; main.kind = LadderPouKind.Main; main.enabled = true;
    this._out.pouList.push(main);
    const seen = new Set([LadderSubprogram.MainName.toLowerCase()]);
    for (let i = 0; i < this._p.subprograms.length; i++) {
      const pou = i + 1;
      const sp = this._p.subprograms[i] ?? new LadderSubprogram();
      const name = (sp.name ?? "").trim();
      const kind = sp.run === LadderPouRun.Periodic ? LadderPouKind.Periodic
        : sp.run === LadderPouRun.FirstScan ? LadderPouKind.FirstScan : LadderPouKind.Called;
      const info = new LadderPouInfo();
      info.index = pou; info.name = name; info.comment = sp.comment; info.kind = kind; info.enabled = sp.enabled;
      info.periodMs = kind === LadderPouKind.Periodic ? sp.periodMs : 0;
      this._out.pouList.push(info);
      if (!isIdentifier(name) || name.toLowerCase() === LadderSubprogram.MainName.toLowerCase()) {
        this._pouDiag(LadderSeverity.Error, "LDR040", "Invalid subprogram name '" + name + "' (letters, digits and _, not starting with a digit; 'main' is reserved).", pou, name);
        continue;
      }
      if (seen.has(name.toLowerCase())) { this._pouDiag(LadderSeverity.Error, "LDR041", "Subprogram '" + name + "' is declared twice (names are compared ignoring case).", pou, name); continue; }
      seen.add(name.toLowerCase());
      this._pouByName.set(name, pou);
      if (kind === LadderPouKind.Periodic && sp.periodMs <= 0)
        this._pouDiag(LadderSeverity.Error, "LDR047", "Periodic subprogram '" + name + "' needs a period > 0 ms.", pou, name);
      if (sp.rungs.length === 0) this._pouDiag(LadderSeverity.Warning, "LDR049", "Subprogram '" + name + "' has no rungs.", pou, name);
    }
  }

  _checkCallGraph() {
    const n = this._p.pouCount;
    const edges = Array.from({ length: n }, () => []);
    for (const c of this._calls) edges[c.from].push({ to: c.to, gi: c.gi, row: c.row, col: c.col });

    const state = new Array(n).fill(0);  // 0 new, 1 on stack, 2 done
    const depth = new Array(n).fill(0);
    const cyclic = new Array(n).fill(false);
    const visit = (u) => {
      state[u] = 1;
      for (const e of edges[u]) {
        if (state[e.to] === 1) {
          cyclic[e.to] = true;
          this._error("LDR043", "Recursive CALL: '" + this._p.pouName(e.to) + "' is already running in this chain of calls (" +
            this._p.pouName(u) + " → " + this._p.pouName(e.to) + ").", e.gi, e.row, e.col, this._p.pouName(e.to));
          continue;
        }
        if (state[e.to] === 0) visit(e.to);
        if (!cyclic[e.to]) depth[u] = Math.max(depth[u], depth[e.to] + 1);
      }
      state[u] = 2;
    };
    for (let u = 0; u < n; u++) if (state[u] === 0) visit(u);

    const roots = [0];
    for (let u = 1; u < n; u++) if (this._out.pouList[u].kind !== LadderPouKind.Called) roots.push(u);
    for (const r of roots)
      if (depth[r] > MAX_CALL_DEPTH)
        this._pouDiag(LadderSeverity.Error, "LDR044", "Too many nested CALLs from '" + this._p.pouName(r) + "' (" + depth[r] + ", at most " + MAX_CALL_DEPTH + ").", r, this._p.pouName(r));

    // reachable from main / periodic / init (only through enabled subprograms)
    const reach = new Array(n).fill(false);
    const stack = [];
    for (const r of roots) if (r === 0 || this._out.pouList[r].enabled) { reach[r] = true; stack.push(r); }
    while (stack.length > 0) {
      const u = stack.pop();
      for (const e of edges[u]) if (!reach[e.to] && this._out.pouList[e.to].enabled) { reach[e.to] = true; stack.push(e.to); }
    }
    for (let u = 1; u < n; u++) {
      const info = this._out.pouList[u];
      if (info.kind === LadderPouKind.Called && info.enabled && !reach[u] && this._pouByName.has(info.name))
        this._pouDiag(LadderSeverity.Warning, "LDR045", "Subprogram '" + info.name + "' is never called.", u, info.name);
    }
    for (const c of this._calls)
      if (!this._out.pouList[c.to].enabled)
        this._warn("LDR046", "CALL to the disabled subprogram '" + this._p.pouName(c.to) + "' (it does nothing while disabled).", c.gi, c.row, c.col, this._p.pouName(c.to));
  }

  // ---- marks ------------------------------------------------------------

  _declareMarks() {
    for (const m of this._p.marks) {
      const name = (m.name ?? "").trim();
      if (!isMarkName(name)) { this._error("LDR027", "Invalid mark name '" + name + "' (it must start with 'M.').", -1, -1, -1, name); continue; }
      if (this._declaredMarks.has(name)) { this._error("LDR028", "Mark '" + name + "' is declared twice.", -1, -1, -1, name); continue; }
      this._declaredMarks.add(name);
      const s = this._addSymbol(name, m.kind, LadderSymbolOrigin.Mark, m.initial);
      s.declRetain = m.retain;
    }
  }

  _addSymbol(name, kind, origin, initial) {
    const s = new LadderSymbolInfo();
    s.name = name; s.kind = kind; s.origin = origin; s.initial = initial;
    s.slot = kind === LadderValueKind.Bool ? this._bits++ : this._nums++;
    this._out.symbolList.push(s);
    if (origin !== LadderSymbolOrigin.Constant) this._out.symbolByName.set(name, s);
    return s;
  }

  // ---- grid -------------------------------------------------------------

  _checkGrid(ri, w) {
    const rung = w.rung;
    if (rung.rows < 1 || rung.columns < 1 || rung.rows > MAX_GRID || rung.columns > MAX_GRID) {
      this._error("LDR001", "Invalid rung size " + rung.rows + "×" + rung.columns + " (1…" + MAX_GRID + ").", ri, -1, -1);
      w.structOk = false; return;
    }
    const used = new Set();
    for (const e of rung.cells) {
      if (e == null) continue;
      if (e.row < 0 || e.row >= rung.rows || e.column < 0 || e.column >= rung.columns) {
        this._error("LDR002", "Cell (" + (e.row + 1) + "," + (e.column + 1) + ") is outside the " + rung.rows + "×" + rung.columns + " grid.", ri, e.row, e.column);
        w.structOk = false; continue;
      }
      const key = e.row * (rung.columns + 1) + e.column;
      if (used.has(key)) { this._error("LDR003", "Two elements in the same cell.", ri, e.row, e.column); w.structOk = false; continue; }
      used.add(key);
      w.elements.push(e);
    }
    for (const l of rung.links) {
      if (l.row < 0 || l.row >= rung.rows - 1 || l.column < 0 || l.column > rung.columns) {
        this._error("LDR004", "Vertical link at row " + (l.row + 1) + ", node column " + l.column + " is outside the grid.", ri, l.row, l.column);
        w.structOk = false;
      }
    }
    // stable evaluation order: by column, then row
    w.elements.sort((a, b) => a.column !== b.column ? a.column - b.column : a.row - b.row);
    if (w.elements.length === 0) this._warn("LDR013", "Empty rung.", ri, -1, -1);
  }

  // ---- instances --------------------------------------------------------

  _declareInstances(ri, w) {
    for (const e of w.elements) {
      const timer = LadderElementTypes.isTimer(e.type), counter = LadderElementTypes.isCounter(e.type);
      if (!timer && !counter) continue;
      const name = (e.instance ?? "").trim();
      if (name.length === 0) { this._error("LDR005", typeName(e.type) + " needs an instance name.", ri, e.row, e.column); continue; }
      if (!isIdentifier(name) || name === "M") { this._error("LDR024", "Invalid instance name '" + name + "' (letters, digits and _, not starting with a digit).", ri, e.row, e.column, name); continue; }
      if (this._timers.has(name) || this._counters.has(name)) { this._error("LDR025", "Instance '" + name + "' is used by more than one timer/counter.", ri, e.row, e.column, name); continue; }
      if (e.preset == null || String(e.preset).trim() === "") { this._error("LDR005", typeName(e.type) + " '" + name + "' needs a preset.", ri, e.row, e.column, name); continue; }
      const preset = this._resolve(e.preset, LadderValueKind.Number, false, ri, e.row, e.column);
      if (preset == null) continue;
      if (timer) {
        const t = new LadderTimerInfo();
        t.name = name; t.kind = e.type; t.presetSlot = preset.slot; t.retain = e.retain ?? false;
        t.qSlot = this._addSymbol(name + ".Q", LadderValueKind.Bool, LadderSymbolOrigin.TimerMember, 0).slot;
        t.etSlot = this._addSymbol(name + ".ET", LadderValueKind.Number, LadderSymbolOrigin.TimerMember, 0).slot;
        this._out.symbolByName.set(name + ".PT", preset);
        this._timers.set(name, t);
        this._out.timerList.push(t);
      } else {
        const c = new LadderCounterInfo();
        c.name = name; c.kind = e.type; c.presetSlot = preset.slot; c.retain = e.retain ?? true;
        c.qSlot = this._addSymbol(name + ".Q", LadderValueKind.Bool, LadderSymbolOrigin.CounterMember, 0).slot;
        c.cvSlot = this._addSymbol(name + ".CV", LadderValueKind.Number, LadderSymbolOrigin.CounterMember, 0).slot;
        this._out.symbolByName.set(name + ".PV", preset);
        this._counters.set(name, c);
        this._out.counterList.push(c);
      }
    }
  }

  // ---- operands ---------------------------------------------------------

  _resolve(raw, kind, write, ri, row, col) {
    const name = String(raw).trim();
    if (name.length === 0) { this._error("LDR005", "Missing operand.", ri, row, col); return null; }

    const num = tryParseNumber(name);
    if (num != null) {
      if (kind !== LadderValueKind.Number) { this._error("LDR021", "A number ('" + name + "') cannot be used as a bit.", ri, row, col, name); return null; }
      if (write) { this._error("LDR022", "A constant cannot be written.", ri, row, col, name); return null; }
      let cs = this._constants.get(num);
      if (cs == null) { cs = this._addSymbol(numR(num), LadderValueKind.Number, LadderSymbolOrigin.Constant, num); this._constants.set(num, cs); }
      return cs;
    }

    let s;
    const known = this._out.symbolByName.get(name);
    if (known != null) s = known;
    else if (isMarkName(name)) s = this._addSymbol(name, kind, LadderSymbolOrigin.Mark, 0);  // undeclared mark: type from first use
    else {
      const mem = this._memberName(name);
      if (mem != null) { this._error("LDR020", "Unknown member '" + mem + "' of '" + name.substring(0, name.length - mem.length - 1) + "'.", ri, row, col, name); return null; }
      let host = null;
      if (!this._unresolved.has(name)) host = this._resolver.resolve(name);
      if (this._unresolved.has(name) || host == null) {
        this._unresolved.add(name);
        this._error("LDR020", "Unresolved operand '" + name + "'.", ri, row, col, name);
        return null;
      }
      s = this._addSymbol(name, host.kind, LadderSymbolOrigin.Host, 0);
      s.host = host;
    }

    if (s.kind !== kind) { this._error("LDR021", "Operand '" + name + "' is a " + kindText(s.kind) + ", a " + kindText(kind) + " is expected here.", ri, row, col, name); return null; }
    if (write) {
      const ok = s.origin === LadderSymbolOrigin.Mark || (s.origin === LadderSymbolOrigin.Host && s.host.writable);
      if (!ok) { this._error("LDR022", "Operand '" + name + "' cannot be written.", ri, row, col, name); return null; }
      s.writtenByLadder = true;
    } else if (s.origin === LadderSymbolOrigin.Host) this._hostReads.push({ sym: s, rung: ri, row, col });
    return s;
  }

  // 'T1.XX' where T1 is a known timer/counter instance -> returns the member ("XX"), else null
  _memberName(name) {
    const dot = name.lastIndexOf(".");
    const member = dot >= 0 ? name.substring(dot + 1) : "";
    if (dot <= 0) return null;
    const inst = name.substring(0, dot);
    return (this._timers.has(inst) || this._counters.has(inst)) ? member : null;
  }

  _need(operand, field, kind, write, ri, e) {
    if (operand == null || String(operand).trim() === "") {
      this._error("LDR005", typeName(e.type) + " needs '" + field + "'.", ri, e.row, e.column);
      return null;
    }
    return this._resolve(operand, kind, write, ri, e.row, e.column);
  }

  _resolveOperands(ri, w) {
    for (const e of w.elements) {
      const code = new ElemCode();
      const info = new LadderElementInfo();
      info.pou = w.pou; info.rung = w.local; info.row = e.row; info.column = e.column; info.type = e.type;
      const row = e.row, col = e.column;
      let s, s2;
      const T = LadderElementType;
      switch (e.type) {
        case T.Wire:
          code.op = Op.Power;
          break;
        case T.ContactNO: case T.ContactNC: case T.ContactRising: case T.ContactFalling:
          s = this._need(e.operand, "op", LadderValueKind.Bool, false, ri, e);
          if (s == null) { code.ok = false; break; }
          info.bitSlot = s.slot; code.a = s.slot;
          if (e.type === T.ContactNO) code.op = Op.And;
          else if (e.type === T.ContactNC) code.op = Op.AndN;
          else {
            code.op = e.type === T.ContactRising ? Op.AndRise : Op.AndFall;
            const k = (e.type === T.ContactRising ? "P|" : "N|") + s.name + (w.pou === 0 ? "" : "|@" + this._p.pouName(w.pou));
            const nOcc = this._edgeOccurrence.get(k) ?? 0;
            this._edgeOccurrence.set(k, nOcc + 1);
            code.b = this._edgeKeys.length;
            this._edgeKeys.push(k + "|" + nOcc);
            this._edgeSlots.push(s.slot);
          }
          break;
        case T.Coil: case T.CoilNegated: case T.Set: case T.Reset:
          if (e.type === T.Reset && e.operand != null) {
            const inst = e.operand.trim();
            const ti = this._timers.get(inst);
            if (ti != null) {
              code.op = Op.RstTimer; code.a = this._out.timerList.indexOf(ti);
              info.timer = code.a; info.numberSlotA = ti.etSlot; info.numberSlotB = ti.presetSlot;
              break;
            }
            const ci = this._counters.get(inst);
            if (ci != null) {
              code.op = Op.RstCounter; code.a = this._out.counterList.indexOf(ci);
              info.counter = code.a; info.numberSlotA = ci.cvSlot; info.numberSlotB = ci.presetSlot;
              break;
            }
          }
          s = this._need(e.operand, "op", LadderValueKind.Bool, true, ri, e);
          if (s == null) { code.ok = false; break; }
          info.bitSlot = s.slot; code.a = s.slot;
          noteRetain(s, e);
          if (e.type === T.Set || e.type === T.Reset) s.bySetReset = true;
          code.op = e.type === T.Coil ? Op.Out : e.type === T.CoilNegated ? Op.OutN : e.type === T.Set ? Op.Set : Op.Rst;
          if (e.type === T.Coil || e.type === T.CoilNegated) {
            let pous = this._coilPous.get(s.name);
            if (pous == null) { pous = []; this._coilPous.set(s.name, pous); }
            if (pous.includes(w.pou))
              this._warn("LDR030", "Double coil: '" + s.name + "' is already written by another coil (the last one wins).", ri, row, col, s.name);
            else if (pous.length > 0)
              this._warn("LDR031", "Double coil between POUs: '" + s.name + "' is also written by a coil in '" + this._p.pouName(pous[0]) +
                "' (the last one executed wins; it may be intended with a conditional CALL).", ri, row, col, s.name);
            if (!pous.includes(w.pou)) pous.push(w.pou);
          }
          break;
        case T.Ton: case T.Tof: case T.Tp: {
          const t = e.instance != null ? this._timers.get(e.instance.trim()) : undefined;
          if (t == null) { code.ok = false; break; }
          code.op = e.type === T.Ton ? Op.Ton : e.type === T.Tof ? Op.Tof : Op.Tp;
          code.a = this._out.timerList.indexOf(t);
          info.timer = code.a; info.numberSlotA = t.etSlot; info.numberSlotB = t.presetSlot; info.bitSlot = t.qSlot;
          break;
        }
        case T.Ctu: case T.Ctd: {
          const c = e.instance != null ? this._counters.get(e.instance.trim()) : undefined;
          if (c == null) { code.ok = false; break; }
          if (e.resetInput != null && String(e.resetInput).trim() !== "") {
            s = this._resolve(e.resetInput, LadderValueKind.Bool, false, ri, row, col);
            if (s == null) { code.ok = false; break; }
            c.resetSlot = s.slot;
          }
          code.op = e.type === T.Ctu ? Op.Ctu : Op.Ctd;
          code.a = this._out.counterList.indexOf(c);
          info.counter = code.a; info.numberSlotA = c.cvSlot; info.numberSlotB = c.presetSlot; info.bitSlot = c.qSlot;
          break;
        }
        case T.Call: {
          const target = (e.operand ?? "").trim();
          if (target.length === 0) { this._error("LDR005", "CALL needs the name of a subprogram ('op').", ri, row, col); code.ok = false; break; }
          const to = this._pouByName.get(target);
          if (to == null) {
            this._error("LDR042", target.toLowerCase() === LadderSubprogram.MainName.toLowerCase()
              ? "'main' cannot be called." : "CALL to an unknown subprogram '" + target + "'.", ri, row, col, target);
            code.ok = false; break;
          }
          if (to === w.pou) { this._error("LDR043", "Recursive CALL: '" + target + "' calls itself.", ri, row, col, target); code.ok = false; break; }
          code.op = Op.Call; code.a = to; info.calledPou = to;
          this._calls.push({ from: w.pou, to, gi: ri, row, col });
          break;
        }
        case T.Return:
          code.op = Op.Ret; code.a = w.pou; code.b = w.local;
          break;
        case T.Move:
          s = this._need(e.destination, "dst", LadderValueKind.Number, true, ri, e);
          s2 = this._need(e.source, "src", LadderValueKind.Number, false, ri, e);
          if (s == null || s2 == null) { code.ok = false; break; }
          noteRetain(s, e);
          code.op = Op.Move; code.a = s.slot; code.b = s2.slot;
          info.numberSlotA = s.slot; info.numberSlotB = s2.slot;
          break;
        default:
          if (!LadderElementTypes.isCompare(e.type)) { this._error("LDR006", "Unknown element type.", ri, row, col); code.ok = false; break; }
          s = this._need(e.a, "a", LadderValueKind.Number, false, ri, e);
          s2 = this._need(e.b, "b", LadderValueKind.Number, false, ri, e);
          if (s == null || s2 == null) { code.ok = false; break; }
          code.op = Op.CmpEQ + (e.type - T.CompareEQ);
          code.a = s.slot; code.b = s2.slot;
          info.numberSlotA = s.slot; info.numberSlotB = s2.slot;
          break;
      }
      if (e.retain != null && !retainApplies(e, info))
        this._warn("LDR050", "'retain' has no effect on " + typeName(e.type) + " (only timers, counters, coils, SET/RESET and MOVE).", ri, row, col);
      w.codes.push(code);
      w.elementIndex.push(this._out.elementList.length);
      this._out.elementList.push(info);
    }
  }

  _finishRetain() {
    for (const s of this._out.symbolList) {
      if (s.origin === LadderSymbolOrigin.Mark)
        s.retain = s.declRetain != null ? s.declRetain : (s.elemRetainTrue || (!s.elemRetainFalse && s.bySetReset));
      else if (s.origin === LadderSymbolOrigin.Host)
        s.retain = s.writtenByLadder && s.elemRetainTrue;
    }
  }

  // ---- connectivity + code ---------------------------------------------

  _compileRung(ri, w, emit) {
    if (!w.structOk || w.elements.length === 0) return;
    const rung = w.rung;
    const stride = rung.columns + 1;
    const nodes = rung.rows * stride;
    const parent = new Array(nodes);
    for (let i = 0; i < nodes; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
    for (let r = 1; r < rung.rows; r++) union(0, r * stride);        // left rail
    for (const l of rung.links) union(l.row * stride + l.column, (l.row + 1) * stride + l.column);

    // compact net numbers
    const netOf = new Array(nodes);
    const map = new Map();
    let rail = -1;
    for (let i = 0; i < nodes; i++) {
      const root = find(i);
      let nn = map.get(root);
      if (nn === undefined) { nn = map.size; map.set(root, nn); }
      netOf[i] = nn;
      if (i === 0) rail = nn;
    }
    const nets = map.size;
    const count = w.elements.length;
    const inNet = new Array(count), outNet = new Array(count);
    const drivers = Array.from({ length: nets }, () => []);
    const consumers = Array.from({ length: nets }, () => []);
    for (let i = 0; i < count; i++) {
      const e = w.elements[i];
      inNet[i] = netOf[e.row * stride + e.column];
      outNet[i] = netOf[e.row * stride + e.column + 1];
      drivers[outNet[i]].push(i);
      consumers[inNet[i]].push(i);
    }

    if (!emit) {
      // reachability from the rail, column by column
      const reach = new Array(nets).fill(false);
      reach[rail] = true;
      let anyOutput = false;
      for (let i = 0; i < count; i++) {
        const e = w.elements[i];
        if (reach[inNet[i]]) reach[outNet[i]] = true;
        else if (e.type === LadderElementType.Call)
          this._error("LDR010", "CALL '" + (e.operand ?? "").trim() + "' is not connected to the left rail (it can never receive power).", ri, e.row, e.column, (e.operand ?? "").trim());
        else this._error("LDR010", "The element is not connected to the left rail (no power can reach it).", ri, e.row, e.column);
        if (e.isOutput) anyOutput = true;
        else if (consumers[outNet[i]].length === 0)
          this._warn("LDR011", "Branch that leads nowhere (no coil or box after this element).", ri, e.row, e.column);
      }
      if (!anyOutput) this._warn("LDR012", "Rung without any output (coil, timer, counter, MOVE, CALL or RET).", ri, -1, -1);
      w.nets = nets;
      return;
    }

    const nb = this._pouNetBase[w.pou];
    const stored = new Array(nets).fill(false);
    const pending = new Array(nets);
    for (let nn = 0; nn < nets; nn++) pending[nn] = drivers[nn].length;
    const ready = [rail];
    let head = 0;
    const self = this;
    let pendingTrue = false;

    function add(op, a, b, el) {
      if (pendingTrue) {
        pendingTrue = false;
        if (op === Op.And) op = Op.Ld;
        else if (op === Op.AndN) op = Op.LdN;
        else self._code.push(new LadderInstruction(Op.LdTrue, 0, 0, -1));
      }
      self._code.push(new LadderInstruction(op, a, b, el));
    }

    function chain(i) {
      while (true) {
        const c = w.codes[i];
        add(c.op, c.a, c.b, w.elementIndex[i]);
        const m = outNet[i];
        if (consumers[m].length === 0) return;
        if (drivers[m].length === 1 && consumers[m].length === 1) { i = consumers[m][0]; continue; }  // series: keep acc
        add(stored[m] ? Op.OrNet : Op.StNet, nb + m, 0, -1);
        stored[m] = true;
        if (--pending[m] === 0) ready.push(m);
        return;
      }
    }

    while (head < ready.length) {
      const nn = ready[head++];
      for (const i of consumers[nn]) {
        if (nn === rail) pendingTrue = true;
        else { pendingTrue = false; self._code.push(new LadderInstruction(Op.LdNet, nb + nn, 0, -1)); }
        chain(i);
      }
    }
  }
}

function noteRetain(s, e) {
  if (e.retain === true) s.elemRetainTrue = true;
  else if (e.retain === false) s.elemRetainFalse = true;
}

// retain on a RESET of a timer/counter instance does nothing (the instance is retained by its own box)
function retainApplies(e, info) {
  const T = LadderElementType;
  return LadderElementTypes.isTimer(e.type) || LadderElementTypes.isCounter(e.type) || e.type === T.Move ||
    ((e.type === T.Coil || e.type === T.CoilNegated || e.type === T.Set || e.type === T.Reset) && info.timer < 0 && info.counter < 0);
}
