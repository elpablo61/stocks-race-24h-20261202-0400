// Stocks Race 24H — per-asset swing bot.
//
// Idea: 1-minute bars on tokenized stocks are mostly noise — a full round trip
// costs ~42 bps (10 bps fee + 5 bps slippage each way + pool impact) while a
// typical 1-minute move is 1-9 bps, so every kit baseline that trades the
// 1-minute scale loses money on the dev window (momentum -$36.40, ema-cross
// -$64.77, adx-momentum -$54.51, rsi-bollinger -$31.87). This bot trades the
// multi-hour scale instead, with a different rule per asset (from conditional
// forward-return analysis of the dev window):
//   - TSLAX: 240-bar momentum (ret240 >= +40 bps), 30% of equity, hold <= 300 bars.
//   - QQQX:  240-bar dip (ret240 <= -10 bps, floored at -80 bps), 25%, hold <= 240.
//   - NVDAX: 180-bar momentum (ret180 >= +80 bps), 25%, hold <= 120.
//   - SPYX:  30-bar dip (ret30 <= -20 bps), 20%, hold <= 60.
// Every position exits on take-profit (+120 bps, +60 for SPYX), stop-loss
// (-100 bps, -60 for SPYX), an 80 bps trailing stop from its peak value, a
// 60-bar momentum turn (ret60 <= -40 bps), or the max hold. A 60-bar cooldown
// after each exit keeps it from whipsawing. One position per asset, long only,
// no leverage. All comparisons are exact bigint cross-multiplications — no
// floats, no clock, no randomness — so two runs are byte-identical.
//
// Dev window (1,440 1-min bars, 2026-12-01T04:00Z -> 2026-12-02T04:00Z),
// grade-local: net PnL +$8.46, 25 trades, max drawdown 0.50%, 13 round trips,
// 54% win rate — vs buy-and-hold +$1.96 (4 trades) and every active baseline
// negative. The race guardrail needs >= 20 trades and drawdown <= 25%.

import { runBars, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';
import { createBot2, type Params2 } from './strategy.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];

const PARAMS: Params2 = {
  mode: 'signal',
  turnLookback: 60,
  turnBps: -40,
  trailBps: 80,
  cooldownBars: 60,
  maxSlippageBps: 200,
  minHistoryBars: 0,
  dipLookback: 30,
  dipBps: -40,
  dipFloorBps: -200,
  dipFracBps: 1000,
  dipHoldMax: 120,
  dipTpBps: 150,
  dipSlBps: 150,
  rules: {
    TSLAX: { mode: 'mom', lookback: 240, bps: 40, fracBps: 3000, holdMax: 300, tpBps: 120, slBps: 100 },
    QQQX: { mode: 'dip', lookback: 240, bps: -10, floorBps: -80, fracBps: 2500, holdMax: 240, tpBps: 120, slBps: 100 },
    NVDAX: { mode: 'mom', lookback: 180, bps: 80, fracBps: 2500, holdMax: 120, tpBps: 120, slBps: 100 },
    SPYX: { mode: 'dip', lookback: 30, bps: -20, fracBps: 2000, holdMax: 60, tpBps: 60, slBps: 60 },
  },
};

const bot = createBot2(PARAMS, SYMBOLS);

await runBars({
  onBatch(state, batch) {
    const closes = new Map<string, bigint>();
    const positions = new Map<string, { qty: bigint; cost: bigint }>();
    for (const { symbol } of state.hello.symbols) {
      const c = state.close(symbol);
      if (c !== null) closes.set(symbol, c);
    }
    for (const [symbol, p] of state.positions) positions.set(symbol, p);
    const view = {
      seq: batch.seq,
      cash: state.cash,
      equity: state.equity,
      closes,
      positions,
      minNotional: BigInt(state.hello.fees.min_notional_quote_units),
      maxWeightBps: state.hello.caps.max_weight_bps,
    };
    const orders: OrderInput[] = bot.onBatch(view, batch.t).map((o) =>
      o.side === 'buy'
        ? { side: 'buy', symbol: o.symbol, notional_quote_units: o.notional_quote_units, max_slippage_bps: o.max_slippage_bps } as BuyInput
        : { side: 'sell', symbol: o.symbol, qty: o.qty, max_slippage_bps: o.max_slippage_bps } as SellInput,
    );
    return orders;
  },
});
