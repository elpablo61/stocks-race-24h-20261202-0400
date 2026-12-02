// strategy.ts — swing strategy for stocks-race-24h-20261202-0400.
// Per-asset momentum/dip entries with long holds, take-profit / stop-loss /
// trailing-stop / momentum-turn / time exits, and a cooldown after each exit.
// Pure, deterministic, bigint-only comparisons (no floats, no clock, no randomness).
// Modes:
//  'signal'      — per-asset momentum/dip entries (the mode this entry uses).
//  'session'     — core long per asset inside a UTC time window.
//  'session+dip' — session core + dip top-ups inside the window.

export interface PositionView { qty: bigint; cost: bigint }
export interface BotView {
  seq: number;
  cash: bigint;
  equity: bigint;
  closes: Map<string, bigint>;
  positions: Map<string, PositionView>;
  minNotional: bigint;
  maxWeightBps: number;
}

export type StrategyOrder =
  | { side: 'buy'; symbol: string; notional_quote_units: bigint; max_slippage_bps: number }
  | { side: 'sell'; symbol: string; qty: bigint; max_slippage_bps: number };

export interface AssetRule {
  mode: 'mom' | 'dip';
  lookback: number;
  bps: number;          // mom: enter when ret >= bps; dip: enter when ret <= bps (bps negative)
  floorBps?: number;    // dip: also require ret >= floorBps
  fracBps: number;      // size as fraction of equity
  holdMax: number;      // bars
  tpBps: number;
  slBps: number;
}
export interface SessionRule { buyMin: number; sellMin: number; fracBps: number }

export interface Params2 {
  mode: 'signal' | 'session' | 'session+dip';
  rules: Record<string, AssetRule>;
  sessions?: Record<string, SessionRule>;
  dipLookback: number; dipBps: number; dipFloorBps: number; dipFracBps: number;
  dipHoldMax: number; dipTpBps: number; dipSlBps: number;
  turnLookback: number; turnBps: number;
  trailBps: number;
  cooldownBars: number;
  maxSlippageBps: number;
  minHistoryBars: number;
}

const BPS = 10000n;
function valueOf(qty: bigint, price: bigint): bigint { return (qty * price) / 1000000000n; }
function retAtLeast(closes: (bigint | null)[], seq: number, lookback: number, bps: number): boolean {
  const now = closes[seq]; const then = closes[seq - lookback];
  if (now === null || now === undefined || then === null || then === undefined) return false;
  return now * BPS >= then * (BPS + BigInt(bps));
}
function retAtMost(closes: (bigint | null)[], seq: number, lookback: number, bps: number): boolean {
  const now = closes[seq]; const then = closes[seq - lookback];
  if (now === null || now === undefined || then === null || then === undefined) return false;
  return now * BPS <= then * (BPS + BigInt(bps));
}

interface AssetState {
  closes: (bigint | null)[];
  entrySeq: number;
  peakValue: bigint;
  lastExitSeq: number;
  sessionHeld: boolean;
  sessionBoughtToday: boolean;
  lastSessionDay: number;
}

export function createBot2(params: Params2, symbols: string[]) {
  const assets = new Map<string, AssetState>();
  for (const s of symbols) assets.set(s, { closes: [], entrySeq: -1, peakValue: 0n, lastExitSeq: -1000000, sessionHeld: false, sessionBoughtToday: false, lastSessionDay: -1 });

  function onBatch(view: BotView, tMs: number): StrategyOrder[] {
    const orders: StrategyOrder[] = [];
    const minuteOfDay = Math.floor((tMs % 86400000) / 60000);
    const day = Math.floor(tMs / 86400000);
    for (const symbol of symbols) {
      const st = assets.get(symbol)!;
      const close = view.closes.get(symbol);
      st.closes.push(close === undefined ? null : close);
      const pos = view.positions.get(symbol);
      const rule = params.rules[symbol];
      const sess = params.sessions?.[symbol];

      // ---- session core ----
      if (sess && (params.mode === 'session' || params.mode === 'session+dip')) {
        const inWindow = sess.buyMin <= sess.sellMin
          ? minuteOfDay >= sess.buyMin && minuteOfDay < sess.sellMin
          : minuteOfDay >= sess.buyMin || minuteOfDay < sess.sellMin;
        if (day !== st.lastSessionDay) { st.lastSessionDay = day; st.sessionBoughtToday = false; }
        if (pos === undefined && inWindow && !st.sessionBoughtToday && view.seq >= params.minHistoryBars) {
          let notional = (view.equity * BigInt(sess.fracBps)) / BPS;
          const room = (BigInt(view.maxWeightBps) * view.equity) / BPS;
          if (notional > room) notional = room;
          if (notional > view.cash) notional = view.cash;
          if (notional >= view.minNotional) {
            orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: params.maxSlippageBps });
            st.sessionBoughtToday = true; st.sessionHeld = true; st.entrySeq = view.seq; st.peakValue = 0n;
            continue;
          }
        }
        if (pos !== undefined && st.sessionHeld && !inWindow) {
          orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: params.maxSlippageBps });
          st.sessionHeld = false; st.lastExitSeq = view.seq; st.entrySeq = -1; st.peakValue = 0n;
          continue;
        }
        // session-held position: TP/SL/trail/turn exits still apply below (fall through with pos defined)
        if (pos !== undefined && st.sessionHeld && close !== undefined) {
          const val = valueOf(pos.qty, close);
          if (val > st.peakValue) st.peakValue = val;
          const cost = pos.cost;
          let exit = false;
          if (val * BPS >= cost * (BPS + BigInt(params.dipTpBps))) exit = true;
          else if (val * BPS <= cost * (BPS - BigInt(params.dipSlBps))) exit = true;
          else if (val * BPS <= st.peakValue * (BPS - BigInt(params.trailBps))) exit = true;
          else if (retAtMost(st.closes, view.seq, params.turnLookback, params.turnBps)) exit = true;
          if (exit) {
            orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: params.maxSlippageBps });
            st.sessionHeld = false; st.lastExitSeq = view.seq; st.entrySeq = -1; st.peakValue = 0n;
            continue;
          }
          // dip top-up inside the window (session+dip only)
          if (params.mode === 'session+dip' && view.seq - st.lastExitSeq >= params.cooldownBars
            && retAtMost(st.closes, view.seq, params.dipLookback, params.dipBps)
            && retAtLeast(st.closes, view.seq, params.dipLookback, params.dipFloorBps)) {
            let notional = (view.equity * BigInt(params.dipFracBps)) / BPS;
            const room = (BigInt(view.maxWeightBps) * view.equity) / BPS - val;
            if (notional > room) notional = room;
            if (notional > view.cash) notional = view.cash;
            if (notional >= view.minNotional) orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: params.maxSlippageBps });
          }
          continue;
        }
      }

      // ---- signal mode ----
      if (params.mode === 'signal' && rule) {
        if (pos !== undefined && close !== undefined) {
          const val = valueOf(pos.qty, close);
          if (val > st.peakValue) st.peakValue = val;
          const cost = pos.cost;
          let exit = false;
          if (val * BPS >= cost * (BPS + BigInt(rule.tpBps))) exit = true;
          else if (val * BPS <= cost * (BPS - BigInt(rule.slBps))) exit = true;
          else if (val * BPS <= st.peakValue * (BPS - BigInt(params.trailBps))) exit = true;
          else if (retAtMost(st.closes, view.seq, params.turnLookback, params.turnBps)) exit = true;
          else if (view.seq - st.entrySeq >= rule.holdMax) exit = true;
          if (exit) {
            orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: params.maxSlippageBps });
            st.lastExitSeq = view.seq; st.entrySeq = -1; st.peakValue = 0n;
          }
          continue;
        }
        if (view.seq < params.minHistoryBars) continue;
        if (view.seq - st.lastExitSeq < params.cooldownBars) continue;
        if (close === undefined) continue;
        let enter = false;
        if (rule.mode === 'mom') enter = retAtLeast(st.closes, view.seq, rule.lookback, rule.bps);
        else {
          enter = retAtMost(st.closes, view.seq, rule.lookback, rule.bps)
            && (rule.floorBps === undefined || retAtLeast(st.closes, view.seq, rule.lookback, rule.floorBps));
        }
        if (!enter) continue;
        let notional = (view.equity * BigInt(rule.fracBps)) / BPS;
        const room = (BigInt(view.maxWeightBps) * view.equity) / BPS;
        if (notional > room) notional = room;
        if (notional > view.cash) notional = view.cash;
        if (notional < view.minNotional) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: params.maxSlippageBps });
        st.entrySeq = view.seq; st.peakValue = 0n;
      }
    }
    return orders;
  }
  return { onBatch };
}
