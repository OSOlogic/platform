// borrell-ladder — simulation host (browser editor + tests).
// Implements the resolver + IO contract against an in-memory value store, inferring each host symbol's
// kind from how it is used (contacts/coils -> bool, compares/move/presets -> number). This is the stand-in
// used by the standalone editor; the real deployment binds symbols to osodb tags (L3).

import { LadderValueKind, LadderElementType as T, LadderElementTypes } from "../engine/ladder-model.js";

/** Pre-scan a program: Map(symbolName -> LadderValueKind) for every host operand. */
export function inferKinds(p) {
  const kinds = new Map();
  const note = (n, k) => { if (n == null) return; const s = String(n).trim(); if (s === "") return; if (!kinds.has(s)) kinds.set(s, k); };
  const CONTACTS = [T.ContactNO, T.ContactNC, T.ContactRising, T.ContactFalling, T.Coil, T.CoilNegated, T.Set, T.Reset];
  for (let pou = 0; pou < p.pouCount; pou++)
    for (const r of p.pouRungs(pou))
      for (const e of r.cells) {
        if (!e) continue;
        if (CONTACTS.includes(e.type)) note(e.operand, LadderValueKind.Bool);
        else if (e.type === T.Move) { note(e.source, LadderValueKind.Number); note(e.destination, LadderValueKind.Number); }
        else {
          if (LadderElementTypes.isCompare(e.type)) { note(e.a, LadderValueKind.Number); note(e.b, LadderValueKind.Number); }
          if (LadderElementTypes.isTimer(e.type) || LadderElementTypes.isCounter(e.type)) note(e.preset, LadderValueKind.Number);
          if (LadderElementTypes.isCounter(e.type)) note(e.resetInput, LadderValueKind.Bool);
        }
      }
  return kinds;
}

/** An in-memory host: resolve()/readBool/readNumber/writeBool/writeNumber + set()/get() for the UI. */
export class SimHost {
  constructor(kinds) { this.kinds = kinds; this.byName = new Map(); this.vals = []; this.meta = []; }
  resolve(name) {
    const k = this.kinds.get(name);
    if (k === undefined) return null;
    let h = this.byName.get(name);
    if (h === undefined) { h = this.vals.length; this.vals.push(0); this.meta.push({ name, kind: k }); this.byName.set(name, h); }
    return { kind: k, readable: true, writable: true, handle: h };
  }
  readBool(h) { return !!this.vals[h]; }
  readNumber(h) { return +this.vals[h]; }
  writeBool(h, v) { this.vals[h] = v ? 1 : 0; }
  writeNumber(h, v) { this.vals[h] = v; }
  set(name, v) { const h = this.byName.get(name); if (h !== undefined) this.vals[h] = v; }
  get(name) { const h = this.byName.get(name); return h === undefined ? 0 : this.vals[h]; }
}
