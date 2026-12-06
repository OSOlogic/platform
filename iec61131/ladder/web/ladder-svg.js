// borrell-ladder — SVG renderer (pure: returns an SVG string, no DOM).
// Draws one rung of the model as a grid of cells with contacts/coils/boxes, rails and vertical links.
// Metrics follow Plc4pcNg.App/LadderRungView.cs (rail, cell, row). Energized elements (online view) are
// drawn in the "hot" colour via a per-cell power lookup.

import { LadderElementType as T } from "../engine/ladder-model.js";
import { typeName } from "../engine/ladder-json.js";

const NS = 'xmlns="http://www.w3.org/2000/svg"';

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function trunc(s, n) { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }
function line(x1, y1, x2, y2, cls) { return `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" class="${cls}"/>`; }
function rect(x, y, w, h, cls, rx = 3) { return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="${rx}" class="${cls}"/>`; }
function text(x, y, s, cls) { return `<text x="${r(x)}" y="${r(y)}" class="${cls}">${esc(s)}</text>`; }
function r(n) { return Math.round(n * 10) / 10; }

/** Default metrics. */
export const METRICS = { cellW: 116, rowH: 60, railPad: 20, railTop: 6 };

/**
 * Render one rung to an SVG string.
 * @param {LadderRung} rung
 * @param {{power?: (row:number,col:number)=>boolean, railHot?: boolean, m?: object, interactive?: boolean}} [opts]
 * @returns {{svg:string, width:number, height:number}}
 */
export function renderRung(rung, opts = {}) {
  const m = { ...METRICS, ...(opts.m || {}) };
  const power = opts.power || (() => false);
  const railHot = !!opts.railHot;
  const cols = rung.columns, rows = rung.rows;
  const x0 = m.railPad, y0 = m.railTop;
  const railR = x0 + cols * m.cellW;
  const width = railR + m.railPad;
  const height = y0 + rows * m.rowH + 6;
  const cx = (col) => x0 + col * m.cellW;         // node x of column `col`
  const cy = (row) => y0 + row * m.rowH + m.rowH / 2;
  const parts = [];

  // rails
  parts.push(line(x0, y0, x0, y0 + rows * m.rowH, railHot ? "rail hot" : "rail"));
  parts.push(line(railR, y0, railR, y0 + rows * m.rowH, railHot ? "rail hot" : "rail"));

  // vertical links
  for (const l of rung.links) parts.push(line(cx(l.column), cy(l.row), cx(l.column), cy(l.row + 1), "wire"));

  // cells
  const byCell = new Map();
  for (const e of rung.cells) if (e) byCell.set(e.row + "," + e.column, e);
  if (opts.interactive) {
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < cols; col++)
        parts.push(`<rect x="${r(cx(col))}" y="${r(y0 + row * m.rowH)}" width="${r(m.cellW)}" height="${r(m.rowH)}" class="cellhit" data-row="${row}" data-col="${col}"/>`);
  }
  for (const e of rung.cells) {
    if (!e) continue;
    const hot = power(e.row, e.column);
    parts.push(glyph(e, cx(e.column), y0 + e.row * m.rowH, m, hot));
  }

  const svg = `<svg ${NS} viewBox="0 0 ${r(width)} ${r(height)}" width="${r(width)}" height="${r(height)}" class="rung">${parts.join("")}</svg>`;
  return { svg, width, height };
}

// one element glyph, cell origin (x0,y0) top-left, spanning cellW x rowH
function glyph(e, x0, y0, m, hot) {
  const cw = m.cellW, ym = y0 + m.rowH / 2, cxm = x0 + cw / 2;
  const w = hot ? "wire hot" : "wire";
  const stub = (from, to) => line(from, ym, to, ym, w);
  const label = (s, cls = "lbl") => s ? text(cxm, ym - 20, trunc(s, 12), cls + (hot ? " hot" : "")) : "";
  const g = [];
  const ec = hot ? " hot" : "";

  switch (e.type) {
    case T.Wire:
      g.push(stub(x0, x0 + cw)); break;
    case T.ContactNO: case T.ContactNC: case T.ContactRising: case T.ContactFalling: {
      const lx = x0 + 30, rx = x0 + cw - 30, cls = "contact" + ec;
      g.push(stub(x0, lx), stub(rx, x0 + cw));
      g.push(line(lx, ym - 14, lx, ym + 14, cls), line(rx, ym - 14, rx, ym + 14, cls));
      if (e.type === T.ContactNC) g.push(line(lx + 2, ym + 12, rx - 2, ym - 12, cls));
      if (e.type === T.ContactRising) g.push(text(cxm, ym + 1, "P", "glyph" + ec));
      if (e.type === T.ContactFalling) g.push(text(cxm, ym + 1, "N", "glyph" + ec));
      g.push(label(e.operand)); break;
    }
    case T.Coil: case T.CoilNegated: case T.Set: case T.Reset: {
      // a RESET on a timer/counter is still drawn as a coil with 'R'
      const gap = 11, cls = "coil" + ec;
      g.push(stub(x0, cxm - gap), stub(cxm + gap, x0 + cw));
      g.push(`<path d="M ${r(cxm - gap)} ${r(ym - 15)} Q ${r(cxm - gap - 8)} ${r(ym)} ${r(cxm - gap)} ${r(ym + 15)}" class="${cls}" fill="none"/>`);
      g.push(`<path d="M ${r(cxm + gap)} ${r(ym - 15)} Q ${r(cxm + gap + 8)} ${r(ym)} ${r(cxm + gap)} ${r(ym + 15)}" class="${cls}" fill="none"/>`);
      if (e.type === T.CoilNegated) g.push(line(cxm - 7, ym + 8, cxm + 7, ym - 8, cls));
      else if (e.type === T.Set) g.push(text(cxm, ym + 1, "S", "glyph" + ec));
      else if (e.type === T.Reset) g.push(text(cxm, ym + 1, "R", "glyph" + ec));
      g.push(label(e.operand)); break;
    }
    case T.Ton: case T.Tof: case T.Tp:
      g.push(box(e, x0, y0, m, hot, typeName(e.type), e.instance, "PT " + (e.preset ?? ""), "timer")); break;
    case T.Ctu: case T.Ctd:
      g.push(box(e, x0, y0, m, hot, typeName(e.type), e.instance, "PV " + (e.preset ?? ""), "counter")); break;
    case T.Move:
      g.push(box(e, x0, y0, m, hot, "MOVE", null, (e.source ?? "") + " → " + (e.destination ?? ""), "move")); break;
    case T.Call:
      g.push(box(e, x0, y0, m, hot, "CALL", e.operand, null, "call")); break;
    case T.Return:
      g.push(box(e, x0, y0, m, hot, "RET", null, null, "ret")); break;
    default: { // comparators
      const op = { [T.CompareEQ]: "=", [T.CompareNE]: "≠", [T.CompareLT]: "<", [T.CompareLE]: "≤", [T.CompareGT]: ">", [T.CompareGE]: "≥" }[e.type] || "?";
      g.push(box(e, x0, y0, m, hot, (e.a ?? "") + " " + op + " " + (e.b ?? ""), null, null, "cmp")); break;
    }
  }
  return `<g class="el">${g.join("")}</g>`;
}

function box(e, x0, y0, m, hot, title, inst, sub, kind) {
  const cw = m.cellW, ym = y0 + m.rowH / 2, cxm = x0 + cw / 2;
  const bw = cw - 24, bh = 36, bx = x0 + 12, by = ym - bh / 2;
  const w = hot ? "wire hot" : "wire", ec = hot ? " hot" : "";
  const g = [];
  g.push(line(x0, ym, bx, ym, w), line(bx + bw, ym, x0 + cw, ym, w));
  g.push(rect(bx, by, bw, bh, "fb " + kind + ec));
  g.push(text(cxm, by + 13, trunc(title, 16), "fbtitle" + ec));
  if (inst) g.push(text(cxm, by + 27, trunc(inst, 16), "fbinst" + ec));
  else if (sub) g.push(text(cxm, by + 27, trunc(sub, 16), "fbsub" + ec));
  return g.join("");
}
