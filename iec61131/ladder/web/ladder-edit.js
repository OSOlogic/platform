// borrell-ladder — model editing operations (pure, mutate the model in place).
// Used by the web editor; kept separate so they can be unit-tested without a DOM.

import { LadderRung, LadderElement, LadderLink, LadderElementType as T, LadderElementTypes } from "../engine/ladder-model.js";

/** Fields a given element type needs (for the editor's operand prompts). */
export function fieldsFor(type) {
  if ([T.ContactNO, T.ContactNC, T.ContactRising, T.ContactFalling, T.Coil, T.CoilNegated, T.Set].includes(type)) return ["operand"];
  if (type === T.Reset) return ["operand"];
  if (LadderElementTypes.isTimer(type)) return ["instance", "preset"];
  if (LadderElementTypes.isCounter(type)) return ["instance", "preset", "resetInput"];
  if (LadderElementTypes.isCompare(type)) return ["a", "b"];
  if (type === T.Move) return ["source", "destination"];
  if (type === T.Call) return ["operand"];
  return []; // Wire, Return
}

/** The element at (row,col) in a rung, or null. */
export function cellAt(rung, row, col) {
  for (const e of rung.cells) if (e && e.row === row && e.column === col) return e;
  return null;
}

/** Place (or replace) an element at (row,col). `fields` carries operand/instance/preset/a/b/src/dst. */
export function placeElement(rung, row, col, type, fields = {}) {
  if (row < 0 || row >= rung.rows || col < 0 || col >= rung.columns) throw new RangeError("cell outside grid");
  clearCell(rung, row, col);
  rung.cells.push(new LadderElement({
    row, column: col, type,
    operand: fields.operand ?? null, instance: fields.instance ?? null, preset: fields.preset ?? null,
    resetInput: fields.resetInput ?? null, a: fields.a ?? null, b: fields.b ?? null,
    source: fields.source ?? null, destination: fields.destination ?? null,
  }));
  return cellAt(rung, row, col);
}

/** Remove the element at (row,col) if any. */
export function clearCell(rung, row, col) {
  const i = rung.cells.findIndex((e) => e && e.row === row && e.column === col);
  if (i >= 0) rung.cells.splice(i, 1);
}

/** Add a vertical link between (row,col) and (row+1,col), or remove it if present. */
export function toggleLink(rung, row, col) {
  if (row < 0 || row >= rung.rows - 1 || col < 0 || col > rung.columns) throw new RangeError("link outside grid");
  const i = rung.links.findIndex((l) => l.row === row && l.column === col);
  if (i >= 0) rung.links.splice(i, 1);
  else rung.links.push(new LadderLink(row, col));
}

export function addRow(rung) { rung.rows++; }
export function removeRow(rung) {
  if (rung.rows <= 1) return;
  const last = rung.rows - 1;
  rung.cells = rung.cells.filter((e) => !e || e.row < last);
  rung.rows = last;
  rung.links = rung.links.filter((l) => l.row <= rung.rows - 2); // valid link rows are 0..rows-2
}
export function addColumn(rung) { rung.columns++; }
export function removeColumn(rung) {
  if (rung.columns <= 1) return;
  const last = rung.columns - 1;
  rung.cells = rung.cells.filter((e) => !e || e.column < last);
  rung.columns = last;
  rung.links = rung.links.filter((l) => l.column <= rung.columns); // node columns are 0..columns
}

/** Insert a new rung into a POU's rung list at `at` (default end). Returns it. */
export function addRung(rungList, at = rungList.length, rows = 1, cols = 3) {
  const r = new LadderRung({ rows, columns: cols });
  rungList.splice(Math.max(0, Math.min(at, rungList.length)), 0, r);
  return r;
}
export function deleteRung(rungList, index) {
  if (index >= 0 && index < rungList.length) rungList.splice(index, 1);
}
