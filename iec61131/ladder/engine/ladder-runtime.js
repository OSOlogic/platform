// borrell-ladder — runtime (interpreter + scan loop).
// JS port of the core of Borrell.Ladder/LadderRuntime.cs. Used for the in-browser online simulation (green rungs)
// and for validating behaviour. The runtime creates no threads: the host calls scan(dt) from one place.
// Times are in MILLISECONDS (the C# original uses ticks; here dt, presets and ET are plain ms).
//
// The retained-state snapshot/restore (LadderState.cs / LadderRuntimeState.cs) is a separate concern
// (warm-restart persistence) and is NOT ported here yet; the hooks below are no-ops.

import { LadderValueKind, LadderElementType } from "./ladder-model.js";
import { Op, LadderPouKind, LadderSymbolOrigin } from "./ladder-compiled.js";

const INT_MAX = 2147483647, INT_MIN = -2147483648;

function presetMs(ms) { return ms > 0 ? ms : 0; } // also NaN -> 0
function toInt(v) {
  if (Number.isNaN(v)) return 0;
  if (v >= INT_MAX) return INT_MAX;
  if (v <= INT_MIN) return INT_MIN;
  const fl = Math.floor(v), diff = v - fl;              // round half to even (matches C# Math.Round)
  if (diff < 0.5) return fl;
  if (diff > 0.5) return fl + 1;
  return (fl % 2 === 0) ? fl : fl + 1;
}
function numEq(a, b) { return a === b || (Number.isNaN(a) && Number.isNaN(b)); }

/** Default monotonic clock (ms). */
const defaultClock = { get elapsedMs() { return (typeof performance !== "undefined" ? performance.now() : Date.now()); } };

export class LadderRuntime {
  /** @param {ILadderIo} io  @param {{elapsedMs:number}} [clock] */
  constructor(io, clock = null) {
    if (!io) throw new TypeError("io is required");
    this._io = io;
    this._clock = clock ?? defaultClock;
    this._lastClock = 0;
    this._clockStarted = false;

    this._program = null;
    this._pending = null;
    this._pendingKeepState = true;

    // running state
    this._code = [];
    this._bits = []; this._nums = [];
    this._bitForced = []; this._numForced = [];
    this._nets = []; this._power = []; this._edges = [];
    // POUs
    this._pouStart = []; this._pouEnabled = []; this._pouKind = [];
    this._pouPeriod = []; this._pouPhase = []; this._pouSince = [];
    this._pouExec = []; this._pouRet = [];
    this._initPending = false;
    this._callPc = new Array(17).fill(0);     // MAX_CALL_DEPTH + 1
    this._callAcc = new Array(17).fill(false);
    // timers
    this._tEt = []; this._tQ = []; this._tPrevIn = []; this._tRunning = [];
    this._tPreset = []; this._tQSlot = []; this._tEtSlot = [];
    // counters
    this._cCv = []; this._cPrevIn = []; this._cUp = [];
    this._cPreset = []; this._cReset = []; this._cQSlot = []; this._cCvSlot = [];
    // host bindings
    this._inBoolSlot = []; this._inBoolHandle = [];
    this._inNumSlot = []; this._inNumHandle = [];
    this._outBoolSlot = []; this._outBoolHandle = [];
    this._outBoolReadable = []; this._outBoolInit = []; this._outBoolWritten = []; this._outBoolLast = [];
    this._outNumSlot = []; this._outNumHandle = [];
    this._outNumReadable = []; this._outNumInit = []; this._outNumWritten = []; this._outNumLast = [];

    // forcing
    this._forces = new Map();
    this._forcesDirty = false;

    // online snapshot
    this._pubBits = []; this._pubNums = []; this._pubPower = [];
    this._pubBitForced = []; this._pubNumForced = []; this._pubPouExec = []; this._pubPouRet = [];
    this._pubProgram = null; this._pubScanCount = 0;
    this._generation = 0;
    this._scanCount = 0;
    this._lastScanUs = 0; this._maxScanUs = 0;
  }

  get program() { return this._program; }
  get scanCount() { return this._scanCount; }
  get lastScanMicroseconds() { return this._lastScanUs; }
  get maxScanMicroseconds() { return this._maxScanUs; }
  get generation() { return this._generation; }

  /** Hands a new program to install at the start of the next scan. keepState=true = hot swap. */
  replace(program, keepState = true) {
    if (!program) throw new TypeError("program is required");
    this._pending = program; this._pendingKeepState = keepState;
  }

  // ---- forcing ----------------------------------------------------------

  setForce(name, value) { this._forces.set(name, value); this._forcesDirty = true; }
  clearForce(name) { if (this._forces.delete(name)) this._forcesDirty = true; }
  clearAllForces() { if (this._forces.size > 0) { this._forces.clear(); this._forcesDirty = true; } }
  getForces() { return [...this._forces.entries()].map(([name, value]) => ({ name, value })); }

  _applyForces() {
    const p = this._program;
    if (p == null) return;
    this._forcesDirty = false;
    this._bitForced.fill(false);
    this._numForced.fill(false);
    for (const [key, value] of this._forces) {
      const s = p.symbolByName.get(key);
      if (!s || !s.canForce || s.name !== key) continue;
      if (s.kind === LadderValueKind.Bool) { this._bitForced[s.slot] = true; this._bits[s.slot] = value !== 0; }
      else { this._numForced[s.slot] = true; this._nums[s.slot] = value; }
    }
  }

  // ---- scan -------------------------------------------------------------

  /** One scan with the time measured by the clock (monotonic ms). */
  scan() {
    const now = this._clock.elapsedMs;
    const dt = this._clockStarted ? now - this._lastClock : 0;
    this._lastClock = now;
    this._clockStarted = true;
    this.scanDt(dt);
  }

  /** One scan; dtMs = ms since the previous scan (timers advance by it; negative = 0). */
  scanDt(dtMs) {
    const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
    if (this._pending != null) this._install();
    const p = this._program;
    if (p == null) return;
    if (this._forcesDirty) this._applyForces();
    const dt = dtMs < 0 ? 0 : dtMs;

    this._readInputs();
    this._runTasks(dt);
    this._writeOutputs();

    this._scanCount++;
    this._publish(p);
    const us = ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 1000;
    this._lastScanUs = us;
    if (us > this._maxScanUs) this._maxScanUs = us;
  }

  _readInputs() {
    const bits = this._bits, nums = this._nums;
    for (let i = 0; i < this._inBoolSlot.length; i++) {
      const s = this._inBoolSlot[i];
      if (!this._bitForced[s]) bits[s] = this._io.readBool(this._inBoolHandle[i]);
    }
    for (let i = 0; i < this._inNumSlot.length; i++) {
      const s = this._inNumSlot[i];
      if (!this._numForced[s]) nums[s] = this._io.readNumber(this._inNumHandle[i]);
    }
    for (let i = 0; i < this._outBoolSlot.length; i++) {
      if (!this._outBoolInit[i]) continue;
      this._outBoolInit[i] = false;
      const s = this._outBoolSlot[i];
      if (this._outBoolReadable[i] && !this._bitForced[s]) bits[s] = this._io.readBool(this._outBoolHandle[i]);
    }
    for (let i = 0; i < this._outNumSlot.length; i++) {
      if (!this._outNumInit[i]) continue;
      this._outNumInit[i] = false;
      const s = this._outNumSlot[i];
      if (this._outNumReadable[i] && !this._numForced[s]) nums[s] = this._io.readNumber(this._outNumHandle[i]);
    }
  }

  _writeOutputs() {
    for (let i = 0; i < this._outBoolSlot.length; i++) {
      const v = this._bits[this._outBoolSlot[i]];
      if (this._outBoolWritten[i] && this._outBoolLast[i] === v) continue;
      this._io.writeBool(this._outBoolHandle[i], v);
      this._outBoolWritten[i] = true; this._outBoolLast[i] = v;
    }
    for (let i = 0; i < this._outNumSlot.length; i++) {
      const v = this._nums[this._outNumSlot[i]];
      if (this._outNumWritten[i] && numEq(this._outNumLast[i], v)) continue;
      this._io.writeNumber(this._outNumHandle[i], v);
      this._outNumWritten[i] = true; this._outNumLast[i] = v;
    }
  }

  // init (first scan after a cold start) -> main -> periodic POUs
  _runTasks(dt) {
    this._pouExec.fill(false);
    const n = this._pouStart.length;
    if (this._initPending) {
      this._initPending = false;
      for (let p = 1; p < n; p++)
        if (this._pouKind[p] === LadderPouKind.FirstScan && this._pouEnabled[p]) this._execute(p, dt);
    }
    this._execute(0, dt);
    for (let p = 1; p < n; p++) {
      if (this._pouKind[p] !== LadderPouKind.Periodic) continue;
      if (!this._pouEnabled[p]) continue;
      this._pouSince[p] += dt;
      if (this._pouPhase[p] < 0) this._pouPhase[p] = 0;                 // first scan: runs now
      else {
        this._pouPhase[p] += dt;
        if (this._pouPhase[p] < this._pouPeriod[p]) continue;
        this._pouPhase[p] -= this._pouPeriod[p];
        if (this._pouPhase[p] >= this._pouPeriod[p]) this._pouPhase[p] %= this._pouPeriod[p]; // late: no burst
      }
      const since = this._pouSince[p];
      this._pouSince[p] = 0;
      this._execute(p, since);
    }
  }

  _execute(pou, dt) {
    const code = this._code, bits = this._bits, nums = this._nums, nets = this._nets, power = this._power;
    const bitForced = this._bitForced, numForced = this._numForced, edges = this._edges;
    let acc = false, sp = 0;
    this._pouExec[pou] = true; this._pouRet[pou] = -1;
    for (let pc = this._pouStart[pou]; pc < code.length; pc++) {
      const ins = code[pc];
      switch (ins.op) {
        case Op.LdTrue: acc = true; break;
        case Op.Ld: acc = bits[ins.a]; break;
        case Op.LdN: acc = !bits[ins.a]; break;
        case Op.LdNet: acc = nets[ins.a]; break;
        case Op.StNet: nets[ins.a] = acc; break;
        case Op.OrNet: nets[ins.a] = nets[ins.a] || acc; break;
        case Op.And: acc = acc && bits[ins.a]; break;
        case Op.AndN: acc = acc && !bits[ins.a]; break;
        case Op.AndRise: { const cur = bits[ins.a]; acc = acc && (cur && !edges[ins.b]); edges[ins.b] = cur; break; }
        case Op.AndFall: { const cur = bits[ins.a]; acc = acc && (!cur && edges[ins.b]); edges[ins.b] = cur; break; }
        case Op.CmpEQ: acc = acc && (nums[ins.a] === nums[ins.b]); break;
        case Op.CmpNE: acc = acc && (nums[ins.a] !== nums[ins.b]); break;
        case Op.CmpLT: acc = acc && (nums[ins.a] < nums[ins.b]); break;
        case Op.CmpLE: acc = acc && (nums[ins.a] <= nums[ins.b]); break;
        case Op.CmpGT: acc = acc && (nums[ins.a] > nums[ins.b]); break;
        case Op.CmpGE: acc = acc && (nums[ins.a] >= nums[ins.b]); break;
        case Op.Out: if (!bitForced[ins.a]) bits[ins.a] = acc; break;
        case Op.OutN: if (!bitForced[ins.a]) bits[ins.a] = !acc; break;
        case Op.Set: if (acc && !bitForced[ins.a]) bits[ins.a] = true; break;
        case Op.Rst: if (acc && !bitForced[ins.a]) bits[ins.a] = false; break;
        case Op.Ton: acc = this._ton(ins.a, acc, dt); break;
        case Op.Tof: acc = this._tof(ins.a, acc, dt); break;
        case Op.Tp: acc = this._tp(ins.a, acc, dt); break;
        case Op.Ctu: case Op.Ctd: acc = this._counter(ins.a, acc); break;
        case Op.RstTimer:
          if (acc) {
            const t = ins.a;
            this._tEt[t] = 0; this._tQ[t] = false; this._tRunning[t] = false;
            bits[this._tQSlot[t]] = false; nums[this._tEtSlot[t]] = 0;
          }
          break;
        case Op.RstCounter:
          if (acc) {
            const c = ins.a;
            this._cCv[c] = 0; nums[this._cCvSlot[c]] = 0;
            bits[this._cQSlot[c]] = this._cUp[c] ? (0 >= toInt(nums[this._cPreset[c]])) : true;
          }
          break;
        case Op.Move: if (acc && !numForced[ins.a]) nums[ins.a] = nums[ins.b]; break;
        case Op.Power: break;
        case Op.Call: {
          const to = ins.a;
          if (!acc || !this._pouEnabled[to] || sp >= this._callPc.length) break;
          if (ins.element >= 0) power[ins.element] = true;
          this._callPc[sp] = pc; this._callAcc[sp] = acc; sp++;
          this._pouExec[to] = true; this._pouRet[to] = -1;
          pc = this._pouStart[to] - 1;
          continue;
        }
        case Op.Ret:
          if (ins.element >= 0) power[ins.element] = acc;
          if (!acc) continue;
          this._pouRet[ins.a] = ins.b;
          if (sp === 0) return;
          sp--; pc = this._callPc[sp]; acc = this._callAcc[sp];
          continue;
        case Op.End:
          if (sp === 0) return;
          sp--; pc = this._callPc[sp]; acc = this._callAcc[sp];
          continue;
      }
      if (ins.element >= 0) power[ins.element] = acc;
    }
  }

  // IEC TON
  _ton(t, inp, dt) {
    const pt = presetMs(this._nums[this._tPreset[t]]);
    let et = this._tEt[t], q;
    if (inp) {
      if (this._tPrevIn[t]) et = et > pt - dt ? pt : et + dt; else et = 0;
      q = et >= pt;
    } else { et = 0; q = false; }
    return this._storeTimer(t, inp, et, q);
  }

  // IEC TOF
  _tof(t, inp, dt) {
    const pt = presetMs(this._nums[this._tPreset[t]]);
    let et = this._tEt[t], q = this._tQ[t];
    if (inp) { q = true; et = 0; }
    else if (q) {
      if (this._tPrevIn[t]) et = 0; else et = et > pt - dt ? pt : et + dt;
      if (et >= pt) { et = pt; q = false; }
    }
    return this._storeTimer(t, inp, et, q);
  }

  // IEC TP (not retriggerable)
  _tp(t, inp, dt) {
    const pt = presetMs(this._nums[this._tPreset[t]]);
    let et = this._tEt[t], q = this._tQ[t];
    if (this._tRunning[t]) {
      et = et > pt - dt ? pt : et + dt;
      if (et >= pt) { et = pt; q = false; this._tRunning[t] = false; }
    } else if (inp && !this._tPrevIn[t]) {
      et = 0; q = pt > 0; this._tRunning[t] = q;
    } else if (!inp) et = 0;
    return this._storeTimer(t, inp, et, q);
  }

  _storeTimer(t, inp, et, q) {
    this._tEt[t] = et; this._tQ[t] = q; this._tPrevIn[t] = inp;
    this._bits[this._tQSlot[t]] = q;
    this._nums[this._tEtSlot[t]] = et;     // already ms
    return q;
  }

  _counter(c, inp) {
    const rise = inp && !this._cPrevIn[c];
    this._cPrevIn[c] = inp;
    const pv = toInt(this._nums[this._cPreset[c]]);
    const reset = this._cReset[c] >= 0 && this._bits[this._cReset[c]];
    let cv = this._cCv[c], q;
    if (this._cUp[c]) {
      if (reset) cv = 0; else if (rise && cv < INT_MAX) cv++;
      q = cv >= pv;
    } else {
      if (reset) cv = pv; else if (rise && cv > INT_MIN) cv--;
      q = cv <= 0;
    }
    this._cCv[c] = cv;
    this._bits[this._cQSlot[c]] = q;
    this._nums[this._cCvSlot[c]] = cv;
    return q;
  }

  // ---- install / hot swap ----------------------------------------------

  _install() {
    const next = this._pending, keep = this._pendingKeepState;
    this._pending = null;
    this._installCore(next, keep);
  }

  _installCore(next, keep) {
    const old = this._program;
    const oldBits = this._bits, oldNums = this._nums;
    const oldTEt = this._tEt, oldTQ = this._tQ, oldTPrev = this._tPrevIn, oldTRun = this._tRunning;
    const oldCCv = this._cCv, oldCPrev = this._cPrevIn;
    const oldEdges = this._edges;
    const oldOutBoolWritten = this._outBoolWritten, oldOutBoolLast = this._outBoolLast;
    const oldOutNumWritten = this._outNumWritten, oldOutNumLast = this._outNumLast;
    const oldOutBoolIndex = new Map(), oldOutNumIndex = new Map();
    if (old != null) {
      let ib = 0, inum = 0;
      for (const s of old.symbolList) {
        if (s.origin !== LadderSymbolOrigin.Host || !s.writtenByLadder) continue;
        if (s.kind === LadderValueKind.Bool) oldOutBoolIndex.set(s.name, ib++); else oldOutNumIndex.set(s.name, inum++);
      }
    }

    this._code = next.code;
    this._bits = new Array(next.bitCount).fill(false);
    this._nums = new Array(next.numberCount).fill(0);
    this._bitForced = new Array(next.bitCount).fill(false);
    this._numForced = new Array(next.numberCount).fill(false);
    this._nets = new Array(next.netCount).fill(false);
    this._power = new Array(next.elementList.length).fill(false);
    for (let i = 0; i < next.constantSlots.length; i++) this._nums[next.constantSlots[i]] = next.constantValues[i];

    const inBS = [], inBH = [], inNS = [], inNH = [];
    const outB = [], outN = [];
    for (const s of next.symbolList) {
      if (s.origin === LadderSymbolOrigin.Mark) {
        if (s.kind === LadderValueKind.Bool) this._bits[s.slot] = s.initial !== 0; else this._nums[s.slot] = s.initial;
        if (keep && old != null) {
          const os = old.symbolByName.get(s.name);
          if (os && os.origin === LadderSymbolOrigin.Mark && os.kind === s.kind) {
            if (s.kind === LadderValueKind.Bool) this._bits[s.slot] = oldBits[os.slot]; else this._nums[s.slot] = oldNums[os.slot];
          }
        }
      } else if (s.origin === LadderSymbolOrigin.Host) {
        if (s.writtenByLadder) { if (s.kind === LadderValueKind.Bool) outB.push(s); else outN.push(s); }
        else if (s.host.readable) {
          if (s.kind === LadderValueKind.Bool) { inBS.push(s.slot); inBH.push(s.host.handle); }
          else { inNS.push(s.slot); inNH.push(s.host.handle); }
        }
      }
    }
    this._inBoolSlot = inBS; this._inBoolHandle = inBH;
    this._inNumSlot = inNS; this._inNumHandle = inNH;

    this._outBoolSlot = new Array(outB.length); this._outBoolHandle = new Array(outB.length);
    this._outBoolReadable = new Array(outB.length); this._outBoolInit = new Array(outB.length).fill(false);
    this._outBoolWritten = new Array(outB.length).fill(false); this._outBoolLast = new Array(outB.length).fill(false);
    for (let i = 0; i < outB.length; i++) {
      const s = outB[i];
      this._outBoolSlot[i] = s.slot; this._outBoolHandle[i] = s.host.handle; this._outBoolReadable[i] = s.host.readable;
      const oi = keep && old != null ? oldOutBoolIndex.get(s.name) : undefined;
      if (oi !== undefined && old.symbolByName.get(s.name).kind === s.kind) {
        this._bits[s.slot] = oldBits[old.symbolByName.get(s.name).slot];
        this._outBoolWritten[i] = oldOutBoolWritten[oi]; this._outBoolLast[i] = oldOutBoolLast[oi];
      } else this._outBoolInit[i] = true;
    }
    this._outNumSlot = new Array(outN.length); this._outNumHandle = new Array(outN.length);
    this._outNumReadable = new Array(outN.length); this._outNumInit = new Array(outN.length).fill(false);
    this._outNumWritten = new Array(outN.length).fill(false); this._outNumLast = new Array(outN.length).fill(0);
    for (let i = 0; i < outN.length; i++) {
      const s = outN[i];
      this._outNumSlot[i] = s.slot; this._outNumHandle[i] = s.host.handle; this._outNumReadable[i] = s.host.readable;
      const oi = keep && old != null ? oldOutNumIndex.get(s.name) : undefined;
      if (oi !== undefined && old.symbolByName.get(s.name).kind === s.kind) {
        this._nums[s.slot] = oldNums[old.symbolByName.get(s.name).slot];
        this._outNumWritten[i] = oldOutNumWritten[oi]; this._outNumLast[i] = oldOutNumLast[oi];
      } else this._outNumInit[i] = true;
    }

    // timers
    const nt = next.timerList.length;
    this._tEt = new Array(nt).fill(0); this._tQ = new Array(nt).fill(false);
    this._tPrevIn = new Array(nt).fill(false); this._tRunning = new Array(nt).fill(false);
    this._tPreset = new Array(nt); this._tQSlot = new Array(nt); this._tEtSlot = new Array(nt);
    for (let i = 0; i < nt; i++) {
      const t = next.timerList[i];
      this._tPreset[i] = t.presetSlot; this._tQSlot[i] = t.qSlot; this._tEtSlot[i] = t.etSlot;
      if (!keep || old == null) continue;
      const oi = old.timerList.findIndex((x) => x.name === t.name && x.kind === t.kind);
      if (oi < 0) continue;
      this._tEt[i] = oldTEt[oi]; this._tQ[i] = oldTQ[oi]; this._tPrevIn[i] = oldTPrev[oi]; this._tRunning[i] = oldTRun[oi];
      this._bits[t.qSlot] = this._tQ[i]; this._nums[t.etSlot] = this._tEt[i];
    }
    // counters
    const nc = next.counterList.length;
    this._cCv = new Array(nc).fill(0); this._cPrevIn = new Array(nc).fill(false); this._cUp = new Array(nc).fill(false);
    this._cPreset = new Array(nc); this._cReset = new Array(nc); this._cQSlot = new Array(nc); this._cCvSlot = new Array(nc);
    for (let i = 0; i < nc; i++) {
      const c = next.counterList[i];
      this._cUp[i] = c.kind === LadderElementType.Ctu;
      this._cPreset[i] = c.presetSlot; this._cReset[i] = c.resetSlot; this._cQSlot[i] = c.qSlot; this._cCvSlot[i] = c.cvSlot;
      if (!keep || old == null) continue;
      const oi = old.counterList.findIndex((x) => x.name === c.name && x.kind === c.kind);
      if (oi < 0) continue;
      this._cCv[i] = oldCCv[oi]; this._cPrevIn[i] = oldCPrev[oi];
      this._nums[c.cvSlot] = this._cCv[i];
    }
    // edge memories
    this._edges = new Array(next.edgeKeys.length).fill(false);
    for (let i = 0; i < this._edges.length; i++) {
      if (!keep || old == null) continue;
      const oi = old.edgeKeys.indexOf(next.edgeKeys[i]);
      if (oi >= 0) { this._edges[i] = oldEdges[oi]; continue; }
      const bitName = bitNameOf(next, next.edgeBitSlots[i]);
      const os = old.symbolByName.get(bitName);
      if (os && os.kind === LadderValueKind.Bool) this._edges[i] = oldBits[os.slot];
    }

    // POUs
    const np = next.pouList.length;
    const oldStart = this._pouStart, oldPhase = this._pouPhase, oldSince = this._pouSince;
    this._pouStart = new Array(np); this._pouEnabled = new Array(np); this._pouKind = new Array(np);
    this._pouPeriod = new Array(np).fill(0); this._pouPhase = new Array(np).fill(0); this._pouSince = new Array(np).fill(0);
    this._pouExec = new Array(np).fill(false); this._pouRet = new Array(np).fill(-1);
    for (let i = 0; i < np; i++) {
      const pi = next.pouList[i];
      this._pouStart[i] = pi.startPc; this._pouEnabled[i] = pi.enabled; this._pouKind[i] = pi.kind; this._pouRet[i] = -1;
      if (pi.kind !== LadderPouKind.Periodic) continue;
      this._pouPeriod[i] = Math.max(1, pi.periodMs);
      this._pouPhase[i] = -1;                                           // -1 = run on next scan
      if (!keep || old == null) continue;
      const oi = old.findPou(pi.name);
      if (oi > 0 && oi < oldStart.length && old.pouList[oi].kind === LadderPouKind.Periodic) {
        this._pouPhase[i] = oldPhase[oi] < 0 ? -1 : Math.min(oldPhase[oi], this._pouPeriod[i]);
        this._pouSince[i] = oldSince[oi];
      }
    }
    this._initPending = !keep || old == null;

    this._program = next;
    this._maxScanUs = 0;
    this._generation++;
    this._applyForces();
  }

  // ---- online state -----------------------------------------------------

  _publish(p) {
    if (this._pubProgram !== p) {
      this._pubBits = new Array(this._bits.length);
      this._pubNums = new Array(this._nums.length);
      this._pubPower = new Array(this._power.length);
      this._pubBitForced = new Array(this._bits.length);
      this._pubNumForced = new Array(this._nums.length);
      this._pubPouExec = new Array(this._pouExec.length);
      this._pubPouRet = new Array(this._pouRet.length);
      this._pubProgram = p;
    }
    copyInto(this._pubBits, this._bits);
    copyInto(this._pubNums, this._nums);
    copyInto(this._pubPower, this._power);
    copyInto(this._pubBitForced, this._bitForced);
    copyInto(this._pubNumForced, this._numForced);
    copyInto(this._pubPouExec, this._pouExec);
    copyInto(this._pubPouRet, this._pouRet);
    this._pubScanCount = this._scanCount;
  }

  /** Copies the last scan's state into `target` (a LadderOnlineState). False = no scan done yet. */
  copyOnlineState(target) {
    if (!target) throw new TypeError("target is required");
    if (this._pubProgram == null) return false;
    target.program = this._pubProgram;
    target.scanCount = this._pubScanCount;
    target.generation = this._generation;
    target.lastScanMicroseconds = this._lastScanUs;
    target.bits = cloneArr(target.bits, this._pubBits);
    target.numbers = cloneArr(target.numbers, this._pubNums);
    target.power = cloneArr(target.power, this._pubPower);
    target.bitForced = cloneArr(target.bitForced, this._pubBitForced);
    target.numberForced = cloneArr(target.numberForced, this._pubNumForced);
    target.pouExecuted = cloneArr(target.pouExecuted, this._pubPouExec);
    target.pouReturnedAtRung = cloneArr(target.pouReturnedAtRung, this._pubPouRet);
    return true;
  }
}

function copyInto(dst, src) { for (let i = 0; i < src.length; i++) dst[i] = src[i]; }
function cloneArr(dst, src) { if (!dst || dst.length !== src.length) dst = new Array(src.length); copyInto(dst, src); return dst; }
function bitNameOf(p, slot) {
  for (const s of p.symbolList) if (s.kind === LadderValueKind.Bool && s.slot === slot) return s.name;
  return "";
}

/** Copy of one scan's state for an online view (filled by LadderRuntime.copyOnlineState). */
export class LadderOnlineState {
  constructor() {
    this.program = null; this.generation = 0; this.scanCount = 0; this.lastScanMicroseconds = 0;
    this.bits = []; this.numbers = []; this.power = [];
    this.bitForced = []; this.numberForced = []; this.pouExecuted = []; this.pouReturnedAtRung = [];
  }
  /** Value of a symbol by name (bool -> 0/1). Returns null for an unknown name. */
  getValue(name) {
    if (this.program == null) return null;
    const s = this.program.symbolByName.get(name);
    if (!s) return null;
    return s.kind === LadderValueKind.Bool ? (this.bits[s.slot] ? 1 : 0) : this.numbers[s.slot];
  }
}
