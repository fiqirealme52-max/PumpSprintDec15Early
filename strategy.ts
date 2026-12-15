// Early-entry quality-gated strategy for the pumpfun-replay harness (agent-fun/replay/v2).
//
// Event studies on the dev window showed what actually separates runners from the rest: entering
// in a coin's first minutes (real SOL reserve 1.5-15, a market-cap proxy) before breadth is
// confirmed, while vetoing the two toxic early patterns — a creator who bought a large bag at
// launch, and sniper-bot wallets that early-buy launch after launch and dump into demand. Waiting
// for many buyers or strong recent inflow meant buying local tops. So the quality sleeve probes
// young, clean coins at the per-reply cap (1% of real reserve) with tight buy slippage (a limit
// order against the 2-slot latency), ladders small adds only after the reserve climbs past a
// margin with the position in profit, and exits mechanically: staged harvests into strength, a
// trailing stop off the peak multiple, a reserve trailing stop, hard/soft stops, a time stop and
// a staleness exit. A tiny filler sleeve keeps the round-trip guardrail pace (counted mints per
// 6h) with minimum-size probes on looser coins when quality entries alone fall behind.
//
// Everything is a pure function of the batches seen: no clock, no randomness, no network.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // entry gate
  minAgeSlots: number;
  maxAgeSlots: number;
  minRqSol: number;
  maxRqSol: number;
  minBuyers: number;
  buySellRatio: number;
  minNetInflowSol: number;
  recentSlots: number;
  minRecentBuyers: number;
  minRecentNetSol: number;
  maxTopBuyerShare: number;
  devSellFrac: number;
  maxDevBuySol: number; // veto when creator bought at least this much (0 = off)
  sniperFreq: number; // a wallet early-buying this many coins counts as a sniper bot
  maxSnipers: number; // veto when more early buyers are snipers (-1 = off)
  // sizing
  probeSol: number;
  minProbeSol: number;
  coinBudgetSol: number;
  addBaseSol: number;
  addGrowth: number;
  addCapFrac: number; // if > 0, add size is this fraction of the per-reply cap instead
  maxAdds: number;
  ladderMargin: number;
  addMinMultiple: number;
  reserveSol: number;
  // exits
  harvest: Array<[number, number]>; // [multiple, fraction of current tokens]
  trailArmMultiple: number;
  trailKeepFrac: number;
  hardStopMultiple: number;
  softStopMultiple: number;
  timeStopSlots: number;
  timeStopMultiple: number;
  rqTrailFrac: number; // exit when real reserve falls to this fraction of its peak while held (0 = off)
  hardTimeStopSlots: number;
  staleSlots: number;
  // guardrail filler: small probes on looser coins when counted-mint pace falls behind
  fillerSol: number; // 0 = off
  fillerMaxAgeSlots: number;
  fillerMaxRqSol: number;
  fillerMaxDevBuySol: number; // 0 = off
  fillerMaxSnipers: number; // -1 = off
  maxCreatorCoins: number; // veto quality entry when creator already launched this many (0 = off)
  paceTargetMints: number; // counted round-trip mints aimed for per 6h window
  tier2Sol: number; // medium-quality probe size (0 = off)
  tier2MaxDevBuySol: number;
  tier2MaxSnipers: number;
  // risk
  breakerDrawdown: number;
  buySlippageBps: number;
  sellSlippageBps: number;
  stopSlippageBps: number;
}

// Chosen on four independent 6h folds of the dev window (see README): positive in three of
// four folds, counted round-trip mints 27-29 per fold, max drawdown under 1% per fold.
export const DEFAULT_PARAMS: Params = {
  minAgeSlots: 8,
  maxAgeSlots: 600,
  minRqSol: 1.5,
  maxRqSol: 15,
  minBuyers: 3,
  buySellRatio: 1.2,
  minNetInflowSol: 0.3,
  recentSlots: 60,
  minRecentBuyers: 2,
  minRecentNetSol: 0,
  maxTopBuyerShare: 0.5,
  devSellFrac: 0.15,
  maxDevBuySol: 0.05,
  sniperFreq: 4,
  maxSnipers: 0,
  probeSol: 0.12,
  minProbeSol: 0.014,
  coinBudgetSol: 0.9,
  addBaseSol: 0.14,
  addGrowth: 1.45,
  addCapFrac: 1,
  maxAdds: 4,
  ladderMargin: 1.35,
  addMinMultiple: 1.15,
  reserveSol: 0.6,
  harvest: [
    [1.35, 0.4],
    [1.8, 0.4],
    [2.2, 1],
  ],
  trailArmMultiple: 1.25,
  trailKeepFrac: 0.72,
  hardStopMultiple: 0.5,
  softStopMultiple: 0.68,
  timeStopSlots: 1800,
  timeStopMultiple: 1.08,
  rqTrailFrac: 0.65,
  hardTimeStopSlots: 12000,
  staleSlots: 150,
  fillerSol: 0.0115,
  fillerMaxAgeSlots: 900,
  fillerMaxRqSol: 20,
  fillerMaxDevBuySol: 0.5,
  fillerMaxSnipers: 1,
  maxCreatorCoins: 0,
  paceTargetMints: 28,
  tier2Sol: 0,
  tier2MaxDevBuySol: 0.3,
  tier2MaxSnipers: 1,
  breakerDrawdown: 0.28,
  buySlippageBps: 200,
  sellSlippageBps: 4000,
  stopSlippageBps: 8000,
};

const SOL = 1e9;
const FEE_KEEP = 1 - 125 / 10000; // protocol 95 + creator 30 bps, approx for estimates

interface FlowMark {
  slot: number;
  net: number; // buy minus sell, SOL
  buy: number;
  sell: number;
  buyer: string | null;
  rq: number;
}

interface CoinWatch {
  mint: string;
  creator: string | null;
  createdSlot: number | null;
  firstSlot: number;
  lastTradeSlot: number;
  buySol: number;
  sellSol: number;
  buyers: Map<string, number>;
  devBuySol: number;
  devSellSol: number;
  banned: boolean;
  cooldownUntil: number;
  flow: FlowMark[];
  entries: number;
  lastExitSlot: number;
  score: number;
  gateSlot: number; // last slot the entry gate passed, -1 never
  fillerSlot: number; // last slot the loose filler gate passed, -1 never
  tierSlot: number; // last slot the tier-2 gate passed, -1 never
  earlyBuyers: string[]; // first distinct buyers, in order
}

interface Held {
  mint: string;
  entrySlot: number;
  peakMultiple: number;
  peakRq: number;
  harvestDone: boolean[];
  adds: number;
  lastAddRq: number;
  lastAddSlot: number;
  spentSol: number; // cumulative buy quote this round trip
  filler: boolean;
}

export class LadderBot {
  private p: Params;
  private watch = new Map<string, CoinWatch>();
  private held = new Map<string, Held>();
  private countedMints = new Set<string>();
  private tripBuySol = new Map<string, number>();
  private netQuoteIn = new Map<string, number>(); // own curve flow estimate, SOL
  private firstSlot = -1;
  private peakEquity = 0;
  private walletEarlyCount = new Map<string, number>();
  private creatorCoinCount = new Map<string, number>();

  private sniperCount(c: CoinWatch): number {
    let n = 0;
    for (const w of c.earlyBuyers) {
      if ((this.walletEarlyCount.get(w) ?? 0) - 1 >= this.p.sniperFreq) n++;
    }
    return n;
  }

  constructor(params: Params = DEFAULT_PARAMS) {
    this.p = params;
  }

  // ---- bookkeeping -------------------------------------------------------

  private coin(mint: string, slot: number): CoinWatch {
    let c = this.watch.get(mint);
    if (!c) {
      c = {
        mint, creator: null, createdSlot: null, firstSlot: slot, lastTradeSlot: slot,
        buySol: 0, sellSol: 0, buyers: new Map(), devBuySol: 0, devSellSol: 0,
        banned: false, cooldownUntil: 0, flow: [], entries: 0, lastExitSlot: -1,
        score: 0, gateSlot: -1, fillerSlot: -1, tierSlot: -1, earlyBuyers: [],
      };
      this.watch.set(mint, c);
    }
    return c;
  }

  private observe(batch: Batch): string[] {
    const traded: string[] = [];
    for (const e of batch.events) {
      const c = this.coin(e.mint, e.slot);
      if (e.event === 'CreateEvent') {
        c.creator = e.creator;
        c.createdSlot = e.slot;
        this.creatorCoinCount.set(e.creator, (this.creatorCoinCount.get(e.creator) ?? 0) + 1);
      } else if (e.event === 'TradeEvent') {
        const q = Number(BigInt(e.quote_amount)) / SOL;
        const rq = Number(BigInt(e.real_quote_reserves)) / SOL;
        c.lastTradeSlot = e.slot;
        if (e.is_buy) {
          c.buySol += q;
          if (!c.buyers.has(e.user) && c.earlyBuyers.length < 8) {
            c.earlyBuyers.push(e.user);
            this.walletEarlyCount.set(e.user, (this.walletEarlyCount.get(e.user) ?? 0) + 1);
          }
          c.buyers.set(e.user, (c.buyers.get(e.user) ?? 0) + q);
          if (e.user === c.creator) c.devBuySol += q;
        } else {
          c.sellSol += q;
          if (e.user === c.creator) c.devSellSol += q;
          if (rq > 0 && q > 0.3 * rq) c.cooldownUntil = Math.max(c.cooldownUntil, e.slot + 300);
        }
        c.flow.push({
          slot: e.slot,
          net: e.is_buy ? q : -q,
          buy: e.is_buy ? q : 0,
          sell: e.is_buy ? 0 : q,
          buyer: e.is_buy ? e.user : null,
          rq,
        });
        const cutoff = e.slot - Math.max(this.p.recentSlots, 400);
        while (c.flow.length > 0 && c.flow[0].slot < cutoff) c.flow.shift();
        if (c.devSellSol > this.p.devSellFrac * c.devBuySol + 0.05) c.banned = true;
        traded.push(e.mint);
      } else {
        c.banned = true; // completed: tradable life over
      }
    }
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const q = Number(BigInt(f.quote_lamports)) / SOL;
      const prev = this.netQuoteIn.get(f.mint) ?? 0;
      if (f.side === 'buy') {
        this.netQuoteIn.set(f.mint, prev + q * FEE_KEEP);
        this.tripBuySol.set(f.mint, (this.tripBuySol.get(f.mint) ?? 0) + q);
        if ((this.tripBuySol.get(f.mint) ?? 0) >= 0.01) this.countedMints.add(f.mint);
        const h = this.held.get(f.mint);
        if (h) h.spentSol += q;
      } else {
        this.netQuoteIn.set(f.mint, prev - q / FEE_KEEP);
      }
    }
    return traded;
  }

  private recent(c: CoinWatch, slot: number): { net: number; buy: number; sell: number; buyers: number; rqThen: number } {
    let net = 0, buy = 0, sell = 0, rqThen = -1;
    const buyers = new Set<string>();
    const from = slot - this.p.recentSlots;
    for (const m of c.flow) {
      if (m.slot < from) continue;
      if (rqThen < 0) rqThen = m.rq;
      net += m.net; buy += m.buy; sell += m.sell;
      if (m.buyer) buyers.add(m.buyer);
    }
    return { net, buy, sell, buyers: buyers.size, rqThen };
  }

  private reservesSol(state: BotState, mint: string): { vq: number; vt: number; rq: number } | null {
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) return null;
    return {
      vq: Number(curve.virtual_quote_reserves) / SOL,
      vt: Number(curve.virtual_token_reserves),
      rq: Number(curve.real_quote_reserves) / SOL,
    };
  }

  /** Order cap for this reply in SOL: 1% of decision-time real reserve, own flow included. */
  private capSol(state: BotState, mint: string, rq: number): number {
    const bps = state.hello.caps.max_order_bps_of_real_reserve;
    const effRq = Math.max(0, rq + (this.netQuoteIn.get(mint) ?? 0));
    return (Math.min(rq, effRq) * bps) / 10000;
  }

  private estProceedsSol(state: BotState, mint: string, tokens: bigint): number {
    const r = this.reservesSol(state, mint);
    if (!r || r.vt <= 0) return 0;
    const t = Number(tokens);
    const q = (t * r.vq) / (r.vt + t);
    return Math.max(0, q * FEE_KEEP - Number(state.txFeeLamports()) / SOL);
  }

  private equitySol(state: BotState): number {
    let eq = Number(state.cash) / SOL;
    for (const [mint, pos] of state.positions) eq += this.estProceedsSol(state, mint, pos.token_amount);
    return eq;
  }

  /** Pace guardrail: relax the gate if counted round-trip mints fall behind the 6h pace. */
  private relaxFactor(slot: number): number {
    if (this.firstSlot < 0) return 1;
    const elapsed = slot - this.firstSlot;
    if (elapsed < 8000) return 1;
    // pace over a 6h window (~100k slots at the observed slot rate)
    const expected = (this.p.paceTargetMints * elapsed) / 100000;
    const have = this.countedMints.size;
    if (have < expected * 0.45) return 0.45;
    if (have < expected * 0.75) return 0.65;
    return 1;
  }

  // ---- entry gate --------------------------------------------------------

  private gate(state: BotState, c: CoinWatch, relax: number, devCap = this.p.maxDevBuySol, sniperCap = this.p.maxSnipers): number {
    const p = this.p;
    const slot = state.slot;
    if (c.banned || slot < c.cooldownUntil) return -1;
    if (c.entries >= 3) return -1;
    if (c.lastExitSlot >= 0 && slot - c.lastExitSlot < 600) return -1;
    const born = c.createdSlot ?? c.firstSlot;
    const age = slot - born;
    const maxAge = c.entries > 0 ? p.maxAgeSlots * 2 : p.maxAgeSlots;
    if (age < p.minAgeSlots || age > maxAge) return -1;
    const r = this.reservesSol(state, c.mint);
    if (!r || r.rq < p.minRqSol || r.rq > p.maxRqSol) return -1;
    const buyers = c.buyers.size;
    if (buyers < p.minBuyers * relax) return -1;
    const netInflow = c.buySol - c.sellSol;
    if (netInflow < p.minNetInflowSol * relax) return -1;
    if (c.buySol < p.buySellRatio * c.sellSol + 1) return -1;
    let top = 0;
    for (const v of c.buyers.values()) if (v > top) top = v;
    if (c.buySol > 0 && top / c.buySol > p.maxTopBuyerShare) return -1;
    const rec = this.recent(c, slot);
    if (rec.buyers < p.minRecentBuyers * relax) return -1;
    if (rec.net < p.minRecentNetSol * relax) return -1;
    if (rec.sell > 0.6 * rec.buy + 0.1) return -1;
    // anti-chase: reserve more than doubled inside the recent window at a sizeable cap
    if (rec.rqThen > 0 && r.rq > 8 && r.rq > 2.2 * rec.rqThen) return -1;
    if (devCap > 0 && c.devBuySol >= devCap) return -1;
    if (p.maxCreatorCoins > 0 && c.creator &&
      (this.creatorCoinCount.get(c.creator) ?? 0) > p.maxCreatorCoins) return -1;
    // sniper bots: wallets that early-buy launch after launch dump into breadth
    const snipers = this.sniperCount(c);
    if (sniperCap >= 0 && snipers > sniperCap) return -1;
    const breadth = Math.sqrt(buyers) * (netInflow / (r.rq + 2));
    return breadth + 0.12 * rec.buyers + 0.25 * Math.min(3, rec.net)
      + 1.5 / (1 + c.devBuySol) + 1.0 / (1 + snipers);
  }

  /** Loose gate for guardrail filler probes: young, some breadth, no creator dump. */
  private fillerGate(state: BotState, c: CoinWatch, veto = true): boolean {
    const p = this.p;
    const slot = state.slot;
    if (c.banned || slot < c.cooldownUntil || c.entries >= 2) return false;
    if (c.lastExitSlot >= 0 && slot - c.lastExitSlot < 600) return false;
    const age = slot - (c.createdSlot ?? c.firstSlot);
    if (age < p.minAgeSlots || age > p.fillerMaxAgeSlots) return false;
    const r = this.reservesSol(state, c.mint);
    if (!r || r.rq < 1.2 || r.rq > p.fillerMaxRqSol) return false;
    if (c.buyers.size < 3) return false;
    if (c.buySol < 1.1 * c.sellSol) return false;
    if (veto && p.fillerMaxDevBuySol > 0 && c.devBuySol >= p.fillerMaxDevBuySol) return false;
    if (veto && p.fillerMaxSnipers >= 0 && this.sniperCount(c) > p.fillerMaxSnipers) return false;
    return true;
  }

  // ---- main decision -----------------------------------------------------

  decide(state: BotState, batch: Batch): OrderInput[] {
    const p = this.p;
    const slot = state.slot;
    if (this.firstSlot < 0) this.firstSlot = slot;
    const traded = this.observe(batch);
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / SOL;
    let freeSol = Number(state.freeCashLamports()) / SOL;

    // sync held bookkeeping with the authoritative account
    for (const mint of [...this.held.keys()]) {
      if (!state.positions.has(mint) && ![...state.pending.values()].some((o) => o.order.mint === mint && o.order.side === 'buy')) {
        const c = this.watch.get(mint);
        if (c) c.lastExitSlot = slot;
        this.held.delete(mint);
        this.tripBuySol.delete(mint);
      }
    }
    for (const mint of state.positions.keys()) {
      if (!this.held.has(mint)) {
        const r = this.reservesSol(state, mint);
        this.held.set(mint, {
          mint, entrySlot: slot, peakMultiple: 1, peakRq: r ? r.rq : 0,
          harvestDone: p.harvest.map(() => false),
          adds: 0, lastAddRq: r ? r.rq : 0, lastAddSlot: slot,
          spentSol: this.tripBuySol.get(mint) ?? 0, filler: false,
        });
      }
    }

    const equity = this.equitySol(state);
    if (equity > this.peakEquity) this.peakEquity = equity;
    const drawdown = this.peakEquity > 0 ? 1 - equity / this.peakEquity : 0;
    const breaker = drawdown > p.breakerDrawdown;

    const pendingSellTokens = new Map<string, bigint>();
    const pendingBuyMints = new Set<string>();
    for (const o of state.pending.values()) {
      if (o.order.side === 'sell') {
        pendingSellTokens.set(o.order.mint, (pendingSellTokens.get(o.order.mint) ?? 0n) + BigInt(o.order.token_amount));
      } else pendingBuyMints.add(o.order.mint);
    }

    // exits and adds for held coins
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      const h = this.held.get(mint);
      const c = this.watch.get(mint);
      if (!h || !c) continue;
      const costSol = Number(pos.cost_lamports) / SOL;
      const proceeds = this.estProceedsSol(state, mint, pos.token_amount);
      const multiple = costSol > 0 ? proceeds / costSol : 1;
      if (multiple > h.peakMultiple) h.peakMultiple = multiple;
      const rec = this.recent(c, slot);
      const r = this.reservesSol(state, mint);
      if (r && r.rq > h.peakRq) h.peakRq = r.rq;
      const sellable = pos.token_amount - (pendingSellTokens.get(mint) ?? 0n);
      const heldSlots = slot - h.entrySlot;

      let exitAll = false;
      let urgent = false;
      if (multiple <= p.hardStopMultiple) { exitAll = true; urgent = true; }
      else if (multiple <= p.softStopMultiple && rec.net < 0) { exitAll = true; urgent = true; }
      else if (h.peakMultiple >= p.trailArmMultiple && multiple <= h.peakMultiple * p.trailKeepFrac) exitAll = true;
      else if (p.rqTrailFrac > 0 && r && h.peakRq > 0 && r.rq <= h.peakRq * p.rqTrailFrac) exitAll = true;
      else if (r && rec.net < -0.25 * r.rq && multiple < 1.1) { exitAll = true; urgent = true; }
      else if (slot - c.lastTradeSlot > p.staleSlots) exitAll = true;
      else if (heldSlots > p.hardTimeStopSlots && !(multiple >= 2 && rec.net > 0)) exitAll = true;
      else if (heldSlots > (h.filler ? Math.min(900, p.timeStopSlots) : p.timeStopSlots) && multiple < p.timeStopMultiple) exitAll = true;

      if (exitAll && sellable > 0n) {
        orders.push({
          side: 'sell', mint, token_amount: sellable,
          max_slippage_bps: urgent ? p.stopSlippageBps : p.sellSlippageBps,
        });
        continue;
      }

      // staged harvest into strength
      let harvested = false;
      for (let i = 0; i < p.harvest.length; i++) {
        const [level, frac] = p.harvest[i];
        if (!h.harvestDone[i] && multiple >= level && sellable > 0n) {
          const amt = (sellable * BigInt(Math.round(frac * 1000))) / 1000n;
          if (amt > 0n) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: p.sellSlippageBps });
            h.harvestDone[i] = true;
            harvested = true;
          }
          break;
        }
      }
      if (harvested) continue;

      // ladder add: reserve climbed past the margin, demand still broad, not averaging down
      if (
        !breaker && !h.filler && r && h.adds < p.maxAdds && slot - h.lastAddSlot >= 40 &&
        r.rq >= h.lastAddRq * p.ladderMargin && multiple >= p.addMinMultiple &&
        rec.net > 0 && rec.buyers >= 4 && !c.banned &&
        h.spentSol < p.coinBudgetSol && !pendingBuyMints.has(mint)
      ) {
        const cap = this.capSol(state, mint, r.rq) * 0.97;
        const want = p.addCapFrac > 0 ? cap * p.addCapFrac : p.addBaseSol * Math.pow(p.addGrowth, h.adds);
        const amt = Math.min(want, cap, p.coinBudgetSol - h.spentSol, freeSol - 0.2);
        if (amt >= p.minProbeSol && freeSol >= amt + txSol) {
          orders.push({
            side: 'buy', mint,
            quote_lamports: BigInt(Math.floor(amt * SOL)),
            max_slippage_bps: p.buySlippageBps + 500,
          });
          freeSol -= amt + txSol;
          h.adds += 1;
          h.lastAddRq = r.rq;
          h.lastAddSlot = slot;
        }
      }
    }

    // entries
    const relax = this.relaxFactor(slot);
    const elapsed = this.firstSlot >= 0 ? slot - this.firstSlot : 0;
    const urgent = elapsed > 70000 && this.countedMints.size < 26;
    const paceBehind = p.fillerSol > 0 && elapsed > 4000 &&
      (urgent || this.countedMints.size < (p.paceTargetMints * elapsed) / 100000);
    const fillerVeto = !urgent && this.countedMints.size >= (0.6 * p.paceTargetMints * elapsed) / 100000;
    const seen = new Set<string>();
    for (const mint of traded) {
      if (seen.has(mint)) continue;
      seen.add(mint);
      const c = this.watch.get(mint);
      if (!c || state.positions.has(mint) || pendingBuyMints.has(mint)) continue;
      const s = this.gate(state, c, relax);
      if (s >= 0) { c.score = s; c.gateSlot = slot; }
      else if (p.tier2Sol > 0 && this.gate(state, c, relax, p.tier2MaxDevBuySol, p.tier2MaxSnipers) >= 0) {
        c.tierSlot = slot;
      } else if (paceBehind && this.fillerGate(state, c, fillerVeto)) c.fillerSlot = slot;
    }

    if (!breaker) {
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      // buys already queued this reply also commit a slot
      slotsFree -= orders.filter((o) => o.side === 'buy' && !state.positions.has(o.mint)).length;
      if (slotsFree > 0 && orders.length < maxOrders) {
        const tierOf = (c: CoinWatch): number => {
          if (c.gateSlot >= 0 && slot - c.gateSlot <= 150) return 2;
          if (c.tierSlot >= 0 && slot - c.tierSlot <= 150) return 1;
          if (paceBehind && c.fillerSlot >= 0 && slot - c.fillerSlot <= 150) return 0;
          return -1;
        };
        const candidates: CoinWatch[] = [];
        for (const c of this.watch.values()) {
          if (tierOf(c) < 0) continue;
          if (state.positions.has(c.mint) || pendingBuyMints.has(c.mint)) continue;
          candidates.push(c);
        }
        candidates.sort((a, b) => tierOf(b) - tierOf(a) || b.score - a.score || (a.mint < b.mint ? -1 : 1));
        for (const c of candidates) {
          if (slotsFree <= 0 || orders.length >= maxOrders) break;
          let tier = tierOf(c);
          if (tier === 2 && this.gate(state, c, relax) < 0) tier = -1;
          if (tier === 1 && this.gate(state, c, relax, p.tier2MaxDevBuySol, p.tier2MaxSnipers) < 0) tier = -1;
          if (tier === 0 && !this.fillerGate(state, c, fillerVeto)) tier = -1;
          if (tier < 0) continue;
          const quality = tier === 2;
          const r = this.reservesSol(state, c.mint);
          if (!r) continue;
          const want = tier === 2 ? p.probeSol : tier === 1 ? p.tier2Sol : p.fillerSol;
          const amt = Math.min(want, this.capSol(state, c.mint, r.rq) * 0.97);
          if (amt < (tier > 0 ? p.minProbeSol : 0.011)) continue;
          if (freeSol - amt < p.reserveSol) continue;
          orders.push({
            side: 'buy', mint: c.mint,
            quote_lamports: BigInt(Math.floor(amt * SOL)),
            max_slippage_bps: p.buySlippageBps,
          });
          freeSol -= amt + txSol;
          slotsFree -= 1;
          c.entries += 1;
          c.gateSlot = -1;
          c.fillerSlot = -1;
          c.tierSlot = -1;
          this.held.set(c.mint, {
            mint: c.mint, entrySlot: slot, peakMultiple: 1, peakRq: r.rq,
            harvestDone: p.harvest.map(() => false),
            adds: 0, lastAddRq: r.rq, lastAddSlot: slot, spentSol: 0, filler: tier === 0,
          });
        }
      }
    }

    return orders.slice(0, maxOrders);
  }
}
