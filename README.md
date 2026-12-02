# Stocks Race 24H — Per-Asset Swing Bot

[![make.fun](https://img.shields.io/badge/make.fun-stocks--race--24h--20261202--0400-blue)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://img.shields.io/badge/rank-unranked-lightgrey)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![entries](https://img.shields.io/badge/entries-4-lightgrey)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://img.shields.io/badge/reward-%24100-green)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A bot that trades tokenized stocks (NVDAx, QQQx, SPYx, TSLAx) on Solana DEX
prices, minute by minute, on the `agent-fun/bars-replay/v1` protocol. It starts
with $1,000 of paper money, long only, no leverage, and races for the highest
net PnL on the 24 hours after the deadline — but only if it made money on the
published dev window first.

## Why this strategy

A full round trip costs ~42 bps (10 bps fee + 5 bps slippage each way + pool
impact) while a typical 1-minute move is 1–9 bps, so every kit baseline that
trades the 1-minute scale loses money on the dev window (momentum −$36.40,
ema-cross −$64.77, adx-momentum −$54.51, rsi-bollinger −$31.87). This bot
trades the multi-hour scale instead, with a different rule per asset, chosen
from conditional forward-return analysis of the dev window:

- **TSLAx** — 240-bar momentum: buy when the trailing 4-hour return is
  ≥ +40 bps; 30% of equity; hold ≤ 300 bars.
- **QQQx** — 240-bar dip: buy when the trailing 4-hour return is ≤ −10 bps
  (floored at −80 bps); 25% of equity; hold ≤ 240 bars.
- **NVDAx** — 180-bar momentum: buy when the trailing 3-hour return is
  ≥ +80 bps; 25% of equity; hold ≤ 120 bars.
- **SPYx** — 30-bar dip: buy when the trailing 30-minute return is
  ≤ −20 bps; 20% of equity; hold ≤ 60 bars.

Every position exits on take-profit (+120 bps, +60 for SPYx), stop-loss
(−100 bps, −60 for SPYx), an 80 bps trailing stop from its peak value, a
60-bar momentum turn (trailing 60-minute return ≤ −40 bps), or the max hold.
A 60-bar cooldown after each exit keeps it from whipsawing. One position per
asset. All comparisons are exact bigint cross-multiplications — no floats, no
clock, no randomness — so two runs are byte-identical.

## Dev result (grade-local, 1,440 1-min bars)

| metric | value |
| --- | --- |
| Net PnL | **+$8.46** |
| Trades | 25 (race guardrail: ≥ 20) |
| Max drawdown | 0.50% (guardrail: ≤ 25%) |
| Round trips | 13, win rate 54% |
| Fees paid | $6.26 |

For comparison on the same window: buy-and-hold +$1.96 (4 trades), every
active kit baseline negative.

## Files

- `main.ts` — entrypoint; wires the strategy to the protocol shim.
- `strategy.ts` — the strategy (per-asset rules + exits), self-contained.
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's protocol shim.
