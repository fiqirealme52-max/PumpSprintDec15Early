// Pump.fun 6H paper sprint bot: early quality-gated entries (creator/sniper vetoes), cap-margin
// ladder adds into profit, staged harvest, guardrail filler. Protocol: agent-fun/replay/v2 via
// the vendored SDK shim. Deterministic: decisions are a pure function of the hello/batch stream
// (no clock, no randomness, no network, no environment). See README.md for backtest numbers.

import { runBot } from './vendor/makefun-bot.ts';
import { DEFAULT_PARAMS, LadderBot } from './strategy.ts';

const bot = new LadderBot(DEFAULT_PARAMS);

await runBot({
  onBatch(state, batch) {
    return bot.decide(state, batch);
  },
});
