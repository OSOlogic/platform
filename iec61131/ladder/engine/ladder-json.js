// borrell-ladder — JSON format (read/write).
// JS port of Borrell.Ladder/LadderJson.cs. Same file as PlantManager / PLC4PC-NG.
// Version 1 = only main; version 2 (1.1) = subprograms, CALL and RET. A program that uses none is written
// as version 1. Writing is deterministic (fixed property order, empty/default values left out, 2-space
// indent, LF, trailing newline) so serialize(parse(serialize(p))) === serialize(p).

import {
  LadderProgram, LadderSubprogram, LadderMark, LadderRung, LadderLink, LadderElement,
  LadderElementType, LadderPouRun, LadderValueKind,
} from "./ladder-model.js";

/** Value of "format". */
export const FORMAT_NAME = "borrell-ladder";
/** Highest version read (and written when the program needs it). */
export const CURRENT_VERSION = 2;

/** Thrown on a structurally bad document (meaning is checked by the compiler). */
export class LadderFormatError extends Error {
  constructor(message, cause) { super(message); this.name = "LadderFormatError"; if (cause) this.cause = cause; }
}

// type <-> JSON name
const TYPE_NAMES = [
  [LadderElementType.Wire, "WIRE"], [LadderElementType.ContactNO, "NO"], [LadderElementType.ContactNC, "NC"],
  [LadderElementType.ContactRising, "P"], [LadderElementType.ContactFalling, "N"], [LadderElementType.Coil, "COIL"],
  [LadderElementType.CoilNegated, "COILN"], [LadderElementType.Set, "SET"], [LadderElementType.Reset, "RESET"],
  [LadderElementType.Ton, "TON"], [LadderElementType.Tof, "TOF"], [LadderElementType.Tp, "TP"],
  [LadderElementType.Ctu, "CTU"], [LadderElementType.Ctd, "CTD"], [LadderElementType.CompareEQ, "EQ"],
  [LadderElementType.CompareNE, "NE"], [LadderElementType.CompareLT, "LT"], [LadderElementType.CompareLE, "LE"],
  [LadderElementType.CompareGT, "GT"], [LadderElementType.CompareGE, "GE"], [LadderElementType.Move, "MOVE"],
  [LadderElementType.Call, "CALL"], [LadderElementType.Return, "RET"],
];

/** JSON name of an element type (e.g. "NO", "TON"). */
export function typeName(t) {
  for (const [type, name] of TYPE_NAMES) if (type === t) return name;
  throw new RangeError("Unknown element type " + t);
}

/** Element type from its JSON name (case-insensitive). Returns null if unknown. */
export function parseType(name) {
  const up = String(name).toUpperCase();
  for (const [type, n] of TYPE_NAMES) if (n === up) return type;
  return null;
}

function runName(r) { return r === LadderPouRun.Periodic ? "periodic" : r === LadderPouRun.FirstScan ? "init" : "call"; }

// ---------------------------------------------------------------- write

/** Program -> JSON text (2-space indent, LF, trailing newline). */
export function serialize(program) {
  if (!program) throw new TypeError("program is required");
  const o = {};
  o.format = FORMAT_NAME;
  o.version = program.needsVersion2 ? 2 : 1;
  if (program.name) o.name = program.name;
  if (program.description) o.description = program.description;
  if (program.marks.length > 0) {
    o.marks = program.marks.map((m) => {
      const mo = { name: m.name, type: m.kind === LadderValueKind.Bool ? "bool" : "number" };
      if (m.initial !== 0) mo.init = m.initial;
      if (m.retain !== null && m.retain !== undefined) mo.retain = m.retain;
      return mo;
    });
  }
  o.rungs = writeRungs(program.rungs);
  if (program.subprograms.length > 0) {
    o.subprograms = program.subprograms.map((sp) => {
      const so = { name: sp.name };
      if (sp.comment) so.comment = sp.comment;
      if (sp.run !== LadderPouRun.Called) so.run = runName(sp.run);
      if (sp.run === LadderPouRun.Periodic || sp.periodMs !== 0) so.period = sp.periodMs;
      if (!sp.enabled) so.enabled = false;
      so.rungs = writeRungs(sp.rungs);
      return so;
    });
  }
  return JSON.stringify(o, null, 2) + "\n";
}

function writeRungs(rungs) {
  return rungs.map((r) => {
    const ro = {};
    if (r.section) ro.section = r.section;
    if (r.comment) ro.comment = r.comment;
    ro.rows = r.rows;
    ro.cols = r.columns;
    ro.cells = r.cells.map((c) => {
      const co = { row: c.row, col: c.column, type: typeName(c.type) };
      if (c.operand) co.op = c.operand;
      if (c.instance) co.instance = c.instance;
      if (c.preset) co.preset = c.preset;
      if (c.resetInput) co.reset = c.resetInput;
      if (c.a) co.a = c.a;
      if (c.b) co.b = c.b;
      if (c.source) co.src = c.source;
      if (c.destination) co.dst = c.destination;
      if (c.retain !== null && c.retain !== undefined) co.retain = c.retain;
      return co;
    });
    if (r.links.length > 0) ro.links = r.links.map((l) => ({ row: l.row, col: l.column }));
    return ro;
  });
}

// ---------------------------------------------------------------- read

/** JSON text -> LadderProgram. Throws LadderFormatError on a bad document. */
export function parse(json) {
  if (json == null) throw new TypeError("json is required");
  let root;
  try { root = JSON.parse(json); }
  catch (ex) { throw new LadderFormatError("Invalid JSON: " + ex.message, ex); }
  if (root === null || typeof root !== "object" || Array.isArray(root))
    throw new LadderFormatError("The document is not a JSON object.");

  const format = getString(root, "format");
  if (format !== FORMAT_NAME)
    throw new LadderFormatError("Not a borrell-ladder document (format = '" + (format ?? "") + "').");
  const version = root.version;
  if (typeof version !== "number" || !Number.isInteger(version))
    throw new LadderFormatError("Missing or invalid 'version'.");
  if (version < 1 || version > CURRENT_VERSION)
    throw new LadderFormatError("Unsupported borrell-ladder version " + version +
      " (this library reads up to " + CURRENT_VERSION + ").");

  const p = new LadderProgram({ name: getString(root, "name"), description: getString(root, "description") });

  if (Array.isArray(root.marks)) {
    for (const m of root.marks) {
      const type = getString(m, "type") ?? "bool";
      let kind;
      if (eqi(type, "bool")) kind = LadderValueKind.Bool;
      else if (eqi(type, "number")) kind = LadderValueKind.Number;
      else throw new LadderFormatError("Mark '" + getString(m, "name") + "': unknown type '" + type + "'.");
      p.marks.push(new LadderMark({
        name: getString(m, "name") ?? "", kind, initial: getDouble(m, "init"), retain: getBool(m, "retain"),
      }));
    }
  }

  readRungs(root, p.rungs, LadderSubprogram.MainName, version);

  if (Array.isArray(root.subprograms)) {
    if (version < 2) throw new LadderFormatError("'subprograms' needs version 2.");
    for (const sj of root.subprograms) {
      if (sj === null || typeof sj !== "object" || Array.isArray(sj))
        throw new LadderFormatError("A subprogram must be an object.");
      const sp = new LadderSubprogram({
        name: getString(sj, "name") ?? "", comment: getString(sj, "comment"), periodMs: getInt(sj, "period", 0),
      });
      const run = getString(sj, "run") ?? "call";
      if (eqi(run, "call")) sp.run = LadderPouRun.Called;
      else if (eqi(run, "periodic")) sp.run = LadderPouRun.Periodic;
      else if (eqi(run, "init")) sp.run = LadderPouRun.FirstScan;
      else throw new LadderFormatError("Subprogram '" + sp.name + "': unknown run '" + run + "'.");
      if ("enabled" in sj && sj.enabled !== null) {
        if (sj.enabled === false) sp.enabled = false;
        else if (sj.enabled !== true) throw new LadderFormatError("Property 'enabled' must be true or false.");
      }
      readRungs(sj, sp.rungs, sp.name, version);
      p.subprograms.push(sp);
    }
  }
  return p;
}

function readRungs(owner, target, pou, version) {
  if (!Array.isArray(owner.rungs)) return;
  const where = pou === LadderSubprogram.MainName ? "" : "Subprogram '" + pou + "', ";
  let ri = 0;
  for (const r of owner.rungs) {
    const rung = new LadderRung({
      comment: getString(r, "comment"), section: getString(r, "section"),
      rows: getInt(r, "rows", 1), columns: getInt(r, "cols", 1),
    });
    if (Array.isArray(r.cells)) {
      for (const c of r.cells) {
        const tn = getString(c, "type") ?? "";
        const t = parseType(tn);
        if (t === null || (version < 2 && (t === LadderElementType.Call || t === LadderElementType.Return)))
          throw new LadderFormatError(where + "Rung " + (ri + 1) + ": unknown element type '" + tn + "'.");
        rung.cells.push(new LadderElement({
          row: getInt(c, "row", 0), column: getInt(c, "col", 0), type: t,
          operand: getString(c, "op"), instance: getString(c, "instance"), preset: getString(c, "preset"),
          resetInput: getString(c, "reset"), a: getString(c, "a"), b: getString(c, "b"),
          source: getString(c, "src"), destination: getString(c, "dst"), retain: getBool(c, "retain"),
        }));
      }
    }
    if (Array.isArray(r.links))
      for (const l of r.links) rung.links.push(new LadderLink(getInt(l, "row", 0), getInt(l, "col", 0)));
    target.push(rung);
    ri++;
  }
}

// ---------------------------------------------------------------- field helpers (mirror the C# getters)

function eqi(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }

function getString(e, name) {
  if (e === null || typeof e !== "object") return null;
  const v = e[name];
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number") return numToRaw(v); // a preset written as a number is kept as text
  throw new LadderFormatError("Property '" + name + "' must be a string.");
}

function getBool(e, name) {
  const v = e == null ? undefined : e[name];
  if (v === undefined || v === null) return null;
  if (v === true) return true;
  if (v === false) return false;
  throw new LadderFormatError("Property '" + name + "' must be true or false.");
}

function getInt(e, name, def) {
  const v = e == null ? undefined : e[name];
  if (v === undefined || v === null) return def;
  if (typeof v !== "number" || !Number.isInteger(v))
    throw new LadderFormatError("Property '" + name + "' must be an integer.");
  return v;
}

function getDouble(e, name) {
  const v = e == null ? undefined : e[name];
  if (v === undefined || v === null) return 0;
  if (typeof v === "number") return v;
  if (v === true) return 1;
  if (v === false) return 0;
  throw new LadderFormatError("Property '" + name + "' must be a number.");
}

/** Raw text of a JSON number the way System.Text.Json's GetRawText would render it. */
function numToRaw(n) { return String(n); }

/** Parses a numeric literal the way the compiler does ('.' decimal point). Returns null if not a number. */
export function tryParseNumber(text) {
  if (typeof text === "number") return text;
  if (typeof text !== "string") return null;
  const s = text.trim();
  if (s === "") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}
