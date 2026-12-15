# Pump.fun 6H Paper Sprint bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/fiqirealme52-max/PumpSprintDec15Early/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/fiqirealme52-max/PumpSprintDec15Early/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

Deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`agent-fun/replay/v2`): 10 SOL paper capital, at most 5 open positions, orders capped at 1% of
a coin's real SOL reserve per reply, 2-slot fill latency, no network, no clock, no randomness.

## Strategy

Event studies on the dev window (24h, 1,222 sampled mints) drove the design. Entering after
breadth is confirmed — many buyers, strong recent inflow — systematically buys local tops.
What separated runners was entering in a coin's first minutes while avoiding two toxic early
patterns: a creator who bought a large bag at launch, and sniper-bot wallets that early-buy
launch after launch and dump into demand.

- **Quality sleeve.** Probe young coins (age ≤ 600 slots, real SOL reserve 1.5–15 SOL as a
  market-cap proxy, at least 3 buyers, buy inflow above sell outflow) only when the creator
  bought less than 0.05 SOL and none of the first 8 buyers is a repeat early-buyer (≥ 4 prior
  launches). Creator dumping, single-buyer dominance, dump cooldowns and vertical-chase vetoes
  also apply. Probe size is the per-reply cap (1% of real reserve), at most 0.12 SOL, sent with
  tight 200 bps buy slippage so the 2-slot latency cannot fill it at a chased price.
- **Ladder adds.** Only into quality positions already in profit (multiple ≥ 1.15) after the
  real reserve climbs 1.35× past the last add, sized at the cap, at most 4 adds and 0.9 SOL
  total per coin.
- **Exits.** Staged harvest (sell 40% at 1.35×, 40% at 1.8×, the rest at 2.2×), trailing stop
  off the peak multiple (arm 1.25×, keep 72%), reserve trailing stop (exit when the real reserve
  falls to 65% of its peak while held), hard stop at 0.5×, soft stop at 0.68× with negative
  recent flow, momentum-death exit, 1,800-slot time stop below 1.08×, and a staleness exit
  after 150 slots without a trade.
- **Guardrail filler.** The minimum bar is a ≥ 0.01 SOL round trip on at least 20 coins with
  max drawdown ≤ 50%. Quality entries alone are too few, so when counted-mint pace falls behind
  ~28 per 6h window the bot adds minimum-size (0.0115 SOL) probes on looser young coins, with
  looser creator/sniper vetoes that drop entirely if pace falls far behind late in the window.
  An equity breaker pauses new entries beyond a 28% drawdown.

## Backtest (dev window, local replica of the harness)

The local backtest replicates the kit harness mechanics: fills at decision slot + 2 against
recorded reserves shifted by the bot's own impact, exact-in buys, 95+30 bps curve fees, tx fee
per sent order, 2% seeded tx failures, position/order caps, slippage versus decision-time
reserves, complete/flatten closes. Parameters were chosen on four independent 6h folds of the
24h dev window, preferring consistency across folds over the best single total:

| window | net PnL (SOL) | counted mints | trips | win rate | max drawdown |
| --- | ---: | ---: | ---: | ---: | ---: |
| fold 1 (6h) | -0.003 | 28 | 29 | 24% | 0.4% |
| fold 2 (6h) | +0.067 | 29 | 30 | 13% | 1.6% |
| fold 3 (6h) | +0.029 | 28 | 28 | 18% | 0.6% |
| fold 4 (6h) | -0.081 | 27 | 27 | 7% | 0.9% |
| full 24h | -0.011 | 84 | 88 | 16% | 1.1% |
| full 24h, 2× fees | -0.055 | 84 | 88 | 13% | 1.4% |

Net PnL without the 3 best coins over the full window is -0.17 SOL: the edge is thin and
tail-driven, and one fold in four lost money. Two runs of the backtest are byte-identical.

## Run

```sh
node main.ts
```

speaks `agent-fun/replay/v2` on stdin/stdout (hello/batch/done lines in, reply lines out) via
the vendored SDK shim in `vendor/makefun-bot.ts`. Requires Node 22.18+.

Files: `main.ts` (entrypoint), `strategy.ts` (all decisions and parameters),
`vendor/makefun-bot.ts` (unmodified SDK shim from the competition kit), `LICENSE` (MIT).

## Risks

The final window is unseen data; dev-fold consistency is not a promise. Most coins die, win
rate is low, and profit depends on a few runners reaching harvest levels before dumping.
Sniper/creator vetoes rely on behavior observed inside the window, so they are weaker in the
first hour. Fees and the 2-slot latency are a constant drag; at double fees the dev result is
negative. Paper money only.
