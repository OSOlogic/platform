// borrell-ladder — compiled program (opcodes + immutable code/layout).
// JS port of Borrell.Ladder/LadderCompiledProgram.cs.
// Execution model: one boolean accumulator (power/RLO) + per-rung "net" registers (where branches join/split,
// the equivalent of ORB/ANB). Operands are slots in the bit image and the number image (constants included).

import { LadderValueKind } from "./ladder-model.js";

/** Instruction set. Numeric values are the opcode ids. @readonly @enum {number} */
export const Op = Object.freeze({
  LdTrue: 0,   // acc = 1 (left rail)
  Ld: 1,       // acc = Bits[A]
  LdN: 2,      // acc = not Bits[A]
  LdNet: 3,    // acc = Net[A]
  StNet: 4,    // Net[A] = acc (first branch reaching the node)
  OrNet: 5,    // Net[A] = Net[A] or acc (other branches)
  And: 6,      // acc = acc and Bits[A]
  AndN: 7,     // acc = acc and not Bits[A]
  AndRise: 8,  // acc = acc and rising edge of Bits[A] (edge memory B)
  AndFall: 9,  // acc = acc and falling edge of Bits[A] (edge memory B)
  CmpEQ: 10, CmpNE: 11, CmpLT: 12, CmpLE: 13, CmpGT: 14, CmpGE: 15, // acc = acc and Numbers[A] <op> Numbers[B]
  Out: 16,     // Bits[A] = acc
  OutN: 17,    // Bits[A] = not acc
  Set: 18,     // if acc: Bits[A] = 1
  Rst: 19,     // if acc: Bits[A] = 0
  Ton: 20,     // timer A (TON) IN = acc; acc = Q
  Tof: 21,     // timer A (TOF); acc = Q
  Tp: 22,      // timer A (TP); acc = Q
  Ctu: 23,     // counter A (CTU) counts rising edges of acc; acc = Q
  Ctd: 24,     // counter A (CTD); acc = Q
  RstTimer: 25,    // if acc: reset timer A
  RstCounter: 26,  // if acc: reset counter A
  Move: 27,    // if acc: Numbers[A] = Numbers[B]
  Power: 28,   // no-op (wire): records the power of its element
  Call: 29,    // 1.1: if acc and POU A enabled: run POU A, then continue with the same acc
  Ret: 30,     // 1.1: if acc: return from POU A (B = rung, for the online view)
  End: 31,     // 1.1: end of POU A
});

const OP_NAME = [
  "LDTRUE", "LD", "LDN", "LDNET", "STNET", "ORNET", "AND", "ANDN", "ANDRISE", "ANDFALL",
  "CMPEQ", "CMPNE", "CMPLT", "CMPLE", "CMPGT", "CMPGE", "OUT", "OUTN", "SET", "RST",
  "TON", "TOF", "TP", "CTU", "CTD", "RSTTIMER", "RSTCOUNTER", "MOVE", "POWER", "CALL", "RET", "END",
];

/** 1.1: role of a POU. @readonly @enum {number} */
export const LadderPouKind = Object.freeze({ Main: 0, Called: 1, Periodic: 2, FirstScan: 3 });

/** Where a symbol lives. @readonly @enum {number} */
export const LadderSymbolOrigin = Object.freeze({ Host: 0, Mark: 1, TimerMember: 2, CounterMember: 3, Constant: 4 });

/** Severity of a diagnostic. @readonly @enum {number} */
export const LadderSeverity = Object.freeze({ Warning: 0, Error: 1 });

/** One instruction. `element` = index into LadderCompiledProgram.elements whose power is recorded (-1 = none). */
export class LadderInstruction {
  constructor(op, a = 0, b = 0, element = -1) { this.op = op; this.a = a; this.b = b; this.element = element; }
}

/** 1.1: a POU of a compiled program (index 0 = main). */
export class LadderPouInfo {
  constructor() {
    this.index = 0; this.name = ""; this.comment = null; this.kind = LadderPouKind.Main;
    this.periodMs = 0; this.enabled = true; this.startPc = 0; this.endPc = 0;
  }
}

/** 1.1: where the code of a rung starts. */
export class LadderRungInfo {
  constructor() { this.pou = 0; this.rung = 0; this.firstInstruction = 0; }
}

/** A symbol of a compiled program (watch, forcing, online view). */
export class LadderSymbolInfo {
  constructor() {
    this.name = ""; this.kind = LadderValueKind.Bool; this.origin = LadderSymbolOrigin.Host; this.slot = 0;
    this.host = null;             // {kind, readable, writable, handle} for Host symbols
    this.writtenByLadder = false; this.initial = 0; this.retain = false;
    this.declRetain = null;       // bool|null
    this.elemRetainTrue = false; this.elemRetainFalse = false; this.bySetReset = false;
  }
  /** Host symbols and marks can be forced; members and constants cannot. */
  get canForce() { return this.origin === LadderSymbolOrigin.Host || this.origin === LadderSymbolOrigin.Mark; }
}

/** Where an element of the source is, and which slots it uses (online view). */
export class LadderElementInfo {
  constructor() {
    this.pou = 0; this.calledPou = -1; this.rung = 0; this.row = 0; this.column = 0; this.type = 0;
    this.bitSlot = -1; this.numberSlotA = -1; this.numberSlotB = -1; this.timer = -1; this.counter = -1;
  }
}

/** A timer instance. */
export class LadderTimerInfo {
  constructor() { this.name = ""; this.kind = 0; this.presetSlot = 0; this.qSlot = 0; this.etSlot = 0; this.retain = false; }
}

/** A counter instance. */
export class LadderCounterInfo {
  constructor() { this.name = ""; this.kind = 0; this.presetSlot = 0; this.resetSlot = -1; this.qSlot = 0; this.cvSlot = 0; this.retain = false; }
}

/** Result of LadderCompiler.compile: immutable code + memory layout (no runtime state). */
export class LadderCompiledProgram {
  constructor() {
    this.code = [];            // LadderInstruction[]
    this.bitCount = 0;
    this.numberCount = 0;
    this.netCount = 0;
    this.constantValues = [];  // double[]
    this.constantSlots = [];   // int[]
    this.edgeKeys = [];        // string[]
    this.edgeBitSlots = [];    // int[]
    this.symbolList = [];      // LadderSymbolInfo[]
    this.symbolByName = new Map();
    this.elementList = [];     // LadderElementInfo[]
    this.timerList = [];       // LadderTimerInfo[]
    this.counterList = [];     // LadderCounterInfo[]
    this.pouList = [];         // LadderPouInfo[]
    this.rungList = [];        // LadderRungInfo[]
    this.name = null;
  }

  get pous() { return this.pouList; }
  get rungs() { return this.rungList; }
  get instructions() { return this.code; }
  get symbols() { return this.symbolList; }
  get elements() { return this.elementList; }
  get timers() { return this.timerList; }
  get counters() { return this.counterList; }
  get bitImageSize() { return this.bitCount; }
  get numberImageSize() { return this.numberCount; }

  /** 1.1: index of a POU by name (-1 = none). */
  findPou(name) { for (const p of this.pouList) if (p.name === name) return p.index; return -1; }

  /** Finds a symbol by name (constants are not listed by name). Returns the LadderSymbolInfo or null. */
  getSymbol(name) { return this.symbolByName.get(name) ?? null; }

  /** Text listing of the code (one instruction per line), for debugging and tests. */
  disassemble() {
    const bitName = new Array(this.bitCount).fill(undefined);
    const numName = new Array(this.numberCount).fill(undefined);
    for (const s of this.symbolList) {
      if (s.kind === LadderValueKind.Bool) bitName[s.slot] = s.name; else numName[s.slot] = s.name;
    }
    let out = "";
    for (let i = 0; i < this.code.length; i++) {
      const ins = this.code[i];
      let args;
      switch (ins.op) {
        case Op.LdTrue: args = ""; break;
        case Op.LdNet: case Op.StNet: case Op.OrNet: args = "N" + ins.a; break;
        case Op.Ld: case Op.LdN: case Op.And: case Op.AndN: case Op.AndRise: case Op.AndFall:
        case Op.Out: case Op.OutN: case Op.Set: case Op.Rst:
          args = bitName[ins.a] ?? ("B" + ins.a); break;
        case Op.Ton: case Op.Tof: case Op.Tp: case Op.RstTimer:
          args = this.timerList[ins.a].name; break;
        case Op.Ctu: case Op.Ctd: case Op.RstCounter:
          args = this.counterList[ins.a].name; break;
        case Op.Power: args = ""; break;
        case Op.Call: case Op.Ret: case Op.End: args = this.pouList[ins.a].name; break;
        default:
          args = (numName[ins.a] ?? ("R" + ins.a)) + ", " + (numName[ins.b] ?? ("R" + ins.b)); break;
      }
      out += String(i).padStart(4, "0") + "  " + OP_NAME[ins.op];
      if (args.length > 0) out += " " + args;
      out += "\n";
    }
    return out;
  }
}

/** Result of a compilation: { diagnostics, program|null, success }. */
export class LadderCompileResult {
  constructor(diagnostics, program) { this.diagnostics = diagnostics; this.program = program; }
  get success() { return this.program != null; }
}

/** A validator message (stable `code`, 0-based positions; toString shows them 1-based). */
export class LadderDiagnostic {
  /** (severity, code, message, pou, pouName, rung, row, column, subject) */
  constructor(severity, code, message, pou, pouName, rung, row, column, subject) {
    this.severity = severity; this.code = code; this.message = message;
    this.pou = pou; this.pouName = pouName; this.rung = rung; this.row = row; this.column = column; this.subject = subject ?? null;
  }
  toString() {
    let where = this.rung < 0 ? (this.pou > 0 ? "subprogram '" + this.pouName + "'" : "program")
      : this.row < 0 ? "rung " + (this.rung + 1) : "rung " + (this.rung + 1) + " cell (" + (this.row + 1) + "," + (this.column + 1) + ")";
    if (this.pou > 0 && this.rung >= 0) where = "subprogram '" + this.pouName + "' " + where;
    return (this.severity === LadderSeverity.Error ? "error " : "warning ") + this.code + " " + where + ": " + this.message;
  }
}
