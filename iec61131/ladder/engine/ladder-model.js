// borrell-ladder — source model.
// JS port of Borrell.Ladder/LadderModel.cs (net8, PlantManager 3.3 + PLC4PC-NG).
// The editor edits this model; ladder-json.js reads/writes it; ladder-compiler.js turns it into a runnable program.

/**
 * Kind of a ladder element. Numeric values match the C# enum order (ladder-compiler relies on the
 * CompareEQ..CompareGE range). The JSON name of each type lives in ladder-json.js.
 * @readonly @enum {number}
 */
export const LadderElementType = Object.freeze({
  Wire: 0,            // horizontal wire: passes the power unchanged
  ContactNO: 1,       // -| |-  closed when the bit is 1
  ContactNC: 2,       // -|/|-  closed when the bit is 0
  ContactRising: 3,   // -|P|-  closed during the scan the bit goes 0->1
  ContactFalling: 4,  // -|N|-  closed during the scan the bit goes 1->0
  Coil: 5,            // -( )-  bit = power
  CoilNegated: 6,     // -(/)-  bit = not power
  Set: 7,             // -(S)-  bit = 1 while there is power
  Reset: 8,           // -(R)-  bit = 0 while there is power; on a timer/counter name it resets it
  Ton: 9,             // on-delay timer (IEC TON); output power = Q
  Tof: 10,            // off-delay timer (IEC TOF); output power = Q
  Tp: 11,             // pulse timer (IEC TP); output power = Q
  Ctu: 12,            // up counter (IEC CTU); Q = CV >= PV
  Ctd: 13,            // down counter (IEC CTD); Q = CV <= 0
  CompareEQ: 14,      // series comparator: power out = power in AND a == b
  CompareNE: 15,
  CompareLT: 16,
  CompareLE: 17,
  CompareGT: 18,
  CompareGE: 19,
  Move: 20,           // with power: dst = src; passes the power
  Call: 21,           // 1.1: with power, run the named subprogram (JSR) and go on; passes the power
  Return: 22,         // 1.1: with power, end the current POU this scan; passes the power
});

/** When a subprogram runs by itself (besides CALL). @readonly @enum {number} */
export const LadderPouRun = Object.freeze({ Called: 0, Periodic: 1, FirstScan: 2 });

/** Type of a value: bit or number. @readonly @enum {number} */
export const LadderValueKind = Object.freeze({ Bool: 0, Number: 1 });

/** Helpers on LadderElementType (port of LadderElementTypes). */
export const LadderElementTypes = Object.freeze({
  /** True for coils, timers, counters, MOVE, CALL and RET. */
  isOutput(t) {
    const T = LadderElementType;
    return t === T.Coil || t === T.CoilNegated || t === T.Set || t === T.Reset ||
      LadderElementTypes.isTimer(t) || LadderElementTypes.isCounter(t) ||
      t === T.Move || t === T.Call || t === T.Return;
  },
  /** TON, TOF, TP. */
  isTimer(t) { const T = LadderElementType; return t === T.Ton || t === T.Tof || t === T.Tp; },
  /** CTU, CTD. */
  isCounter(t) { const T = LadderElementType; return t === T.Ctu || t === T.Ctd; },
  /** The six comparators. */
  isCompare(t) { const T = LadderElementType; return t >= T.CompareEQ && t <= T.CompareGE; },
});

/**
 * An element in a cell. Operands are symbolic strings: `M.name` = internal mark, `T1.Q`/`T1.ET`/`T1.PT`
 * and `C1.Q`/`C1.CV`/`C1.PV` = members of a timer/counter instance, a bare number = constant,
 * anything else = a host symbol (resolved by the IO bridge).
 */
export class LadderElement {
  constructor(init = {}) {
    /** @type {number} row of the cell */
    this.row = init.row ?? 0;
    /** @type {number} column of the cell */
    this.column = init.column ?? 0;
    /** @type {number} LadderElementType */
    this.type = init.type ?? LadderElementType.Wire;
    /** @type {?string} bit of contacts/coils; RESET target; CALL subprogram name */
    this.operand = init.operand ?? null;
    /** @type {?string} timer/counter instance name */
    this.instance = init.instance ?? null;
    /** @type {?string} timer preset (ms) or counter preset (PV): number or numeric operand */
    this.preset = init.preset ?? null;
    /** @type {?string} counter reset input (bit operand) */
    this.resetInput = init.resetInput ?? null;
    /** @type {?string} comparator left operand */
    this.a = init.a ?? null;
    /** @type {?string} comparator right operand */
    this.b = init.b ?? null;
    /** @type {?string} MOVE source (number or numeric operand) */
    this.source = init.source ?? null;
    /** @type {?string} MOVE destination (numeric operand) */
    this.destination = init.destination ?? null;
    /** @type {?boolean} 1.2 retain flag (null = default policy) */
    this.retain = init.retain ?? null;
  }
  /** True for the elements that act on something. */
  get isOutput() { return LadderElementTypes.isOutput(this.type); }
}

/** A vertical link between the node (row, column) and (row + 1, column). */
export class LadderLink {
  constructor(row = 0, column = 0) {
    /** @type {number} upper row of the link */
    this.row = row;
    /** @type {number} node column (0 .. columns) */
    this.column = column;
  }
}

/** A rung: a grid of rows x columns cells, with vertical links between rows. */
export class LadderRung {
  constructor(init = {}) {
    /** @type {?string} */
    this.comment = init.comment ?? null;
    /** @type {?string} 1.1 page / section title (visual only) */
    this.section = init.section ?? null;
    /** @type {number} number of rows (branches), >= 1 */
    this.rows = init.rows ?? 1;
    /** @type {number} number of columns, >= 1 */
    this.columns = init.columns ?? 1;
    /** @type {LadderElement[]} at most one per cell */
    this.cells = init.cells ?? [];
    /** @type {LadderLink[]} */
    this.links = init.links ?? [];
  }
}

/** Declaration of an internal mark (M.*). */
export class LadderMark {
  constructor(init = {}) {
    /** @type {string} e.g. "M.Running" */
    this.name = init.name ?? "";
    /** @type {number} LadderValueKind */
    this.kind = init.kind ?? LadderValueKind.Bool;
    /** @type {number} initial value (bool: != 0 => 1) */
    this.initial = init.initial ?? 0;
    /** @type {?boolean} 1.2 retain on warm start (null = default policy) */
    this.retain = init.retain ?? null;
  }
}

/**
 * 1.1: a subprogram (POU besides main). Marks, timers and counters are global by name. A subprogram not
 * executed in a scan writes nothing: its coils keep their value and its timers/counters/edges are frozen.
 */
export class LadderSubprogram {
  constructor(init = {}) {
    /** @type {string} identifier; not "main"; used by CALL */
    this.name = init.name ?? "";
    /** @type {?string} */
    this.comment = init.comment ?? null;
    /** @type {number} LadderPouRun (default Called) */
    this.run = init.run ?? LadderPouRun.Called;
    /** @type {number} period in ms for Periodic */
    this.periodMs = init.periodMs ?? 0;
    /** @type {boolean} false = disabled (not executed; CALL does nothing; outputs keep value) */
    this.enabled = init.enabled ?? true;
    /** @type {LadderRung[]} */
    this.rungs = init.rungs ?? [];
  }
}
/** Reserved name of the main POU. */
LadderSubprogram.MainName = "main";

/**
 * A ladder program: the rungs of main, optional subprograms (1.1) and optional mark declarations.
 * This is the "source" model the editor edits.
 */
export class LadderProgram {
  constructor(init = {}) {
    /** @type {?string} */
    this.name = init.name ?? null;
    /** @type {?string} */
    this.description = init.description ?? null;
    /** @type {LadderMark[]} */
    this.marks = init.marks ?? [];
    /** @type {LadderRung[]} rungs of the main POU, evaluated in order */
    this.rungs = init.rungs ?? [];
    /** @type {LadderSubprogram[]} POU index = position + 1 (0 = main) */
    this.subprograms = init.subprograms ?? [];
  }

  /** Number of POUs (main + subprograms). */
  get pouCount() { return 1 + this.subprograms.length; }

  /** Rungs of a POU (0 = main, i = subprograms[i-1]). */
  pouRungs(pou) { return pou === 0 ? this.rungs : this.subprograms[pou - 1].rungs; }

  /** Name of a POU (0 = "main"). */
  pouName(pou) { return pou === 0 ? LadderSubprogram.MainName : this.subprograms[pou - 1].name; }

  /** True when the program needs JSON format version 2 (some subprogram, CALL or RET). */
  get needsVersion2() {
    if (this.subprograms.length > 0) return true;
    for (const r of this.rungs)
      for (const c of r.cells)
        if (c && (c.type === LadderElementType.Call || c.type === LadderElementType.Return)) return true;
    return false;
  }
}
