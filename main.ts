// BTC scalp race bot for a 4 hour window: a held core plus a small scalping
// sleeve, long only. Retuned for the December 1 four hour race.
//
// The bot trades one asset (CBBTC) on 1-minute bars through the
// agent-fun/bars-replay/v1 shim in vendor/. Orders decided on one bar fill at
// the next bar's open, and a round trip pays roughly 15 bps in fees, slippage
// and price impact at sleeve size (about 26 bps at full size), so the bot is
// built around two position parts inside the single open position the rules
// allow:
//
//   - Core: 870 USDC of the starting cash is bought on the first tradable
//     bar and held to the end of the window. In a four hour window the drift
//     of the window itself is still the main capturable move, and churning
//     the whole stake pays the round-trip cost again and again.
//   - Sleeve: a 115 USDC lot is scalped on top of the core. A lot is the
//     difference between the held quantity and the core quantity, so the
//     accounting needs no trust in order acknowledgements: a rejected sell
//     simply leaves the lot open and the exit is sent again.
//
// Changes from the November 29 four hour bot, retuned for a fresh 4h tape:
//   - Faster sleeve cadence: pace entry after 7 bars above trend instead of
//     9, and the any-tape floor after 11 bars instead of 13, because a 4h
//     window has only 240 bars and waiting longer leaves fills on the table.
//   - Wider momentum window: the entry momentum is judged over 4 bars
//     instead of 3, with a lower 9 bps threshold, and the fast and slow EMAs
//     are 5 and 20 instead of 4 and 16, which cuts single-bar whipsaws.
//   - Shorter trend filter: EMA(90) instead of EMA(120), so the trend line
//     is meaningful well before the halfway point of a 240 bar window.
//   - Tighter exits for a shorter race: take profit at +19 bps instead of
//     +22, stop loss at -30 bps instead of -36, trailing stop armed at
//     +10 bps and dropped 10 bps from the peak, and an 11 bar time stop
//     instead of 13, so capital recycles into the next lot sooner.
//   - Knife guard tightened to a 18 bps drop over the momentum window, and
//     the post-exit cooldown shortened to 2 bars.
//
// Sleeve entry, on a bar's close (filled at the next open), when no lot is
// open, the cooldown has passed and cash covers the lot:
//   - Momentum: EMA(5) above EMA(20) and the 4-bar return above 9 bps, or
//   - Pace: 7 bars since the last fill while the close is above EMA(90), or
//     11 bars since the last fill regardless of trend.
// Sleeve exit, the whole lot, on the first close where any of these holds:
//   - take profit at +19 bps over the lot's fill price,
//   - stop loss at -30 bps,
//   - a trailing stop 10 bps under the lot's peak close once the peak is at
//     least 10 bps over the fill price,
//   - 11 bars held (time stop).
// Every order caps slippage at 100 bps past the close it was decided on.
// All indicators are float64 EMAs seeded on the first close and updated once
// per bar, and the bot reads nothing but the bars it is sent (no clock, no
// environment, no randomness), so two runs on the same bars agree exactly.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Core stake: 870 USDC of the 1,000 USDC start, in quote units (1e-6 USDC). */
const CORE_NOTIONAL = 870_000_000n;
/** Sleeve lot: 115 USDC, so its value at exit stays over the 100 USDC minimum for a partial sell. */
const LOT_NOTIONAL = 115_000_000n;
const MIN_NOTIONAL_FALLBACK = 100_000_000n;

const FAST_SPAN = 5;
const SLOW_SPAN = 20;
const TREND_SPAN = 90;
const MOM_BARS = 4;
const MOM_MIN = 0.0009;
const KNIFE_MAX_DROP = 0.0018;
const PACE_BARS = 7;
const FLOOR_BARS = 11;
const COOLDOWN_BARS = 2;
const TAKE_PROFIT = 0.0019;
const STOP_LOSS = 0.0030;
const TRAIL_ARM = 0.0010;
const TRAIL_DROP = 0.0010;
const MAX_HOLD_BARS = 11;
const MAX_SLIPPAGE_BPS = 100;

class Ema {
  value: number | null = null;
  span: number;
  constructor(span: number) {
    this.span = span;
  }
  step(x: number): number {
    this.value = this.value === null ? x : this.value + (2 / (this.span + 1)) * (x - this.value);
    return this.value;
  }
}

const fast = new Ema(FAST_SPAN);
const slow = new Ema(SLOW_SPAN);
const trend = new Ema(TREND_SPAN);
/** Recent closes, oldest first, capped at MOM_BARS + 1. */
const closes: number[] = [];

let coreSent = false;
let coreSentSeq = -1;
let coreQty: bigint | null = null;
let sleeveEntryPrice: number | null = null;
let sleeveEntrySeq = -1;
let sleevePeak = 0;
let lastFillSeq = -1;
let lastExitSeq = -1000;
let orderCounter = 0;

function sleeveQty(state: BarsState): bigint {
  const held = state.positions.get(SYMBOL);
  if (held === undefined || coreQty === null) return 0n;
  const q = held.qty - coreQty;
  return q > 0n ? q : 0n;
}

await runBars({
  onBatch(state, batch: Batch) {
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      lastFillSeq = batch.seq;
      if (fill.client_id === 'core') coreQty = BigInt(fill.qty);
      if (fill.client_id.startsWith('lot-buy-')) {
        sleeveEntryPrice = Number(fill.price);
        sleeveEntrySeq = batch.seq;
        sleevePeak = sleeveEntryPrice;
      }
      if (fill.client_id.startsWith('lot-sell-')) {
        sleeveEntryPrice = null;
        lastExitSeq = batch.seq;
      }
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    fast.step(close);
    slow.step(close);
    trend.step(close);
    closes.push(close);
    if (closes.length > MOM_BARS + 1) closes.shift();
    if (state.warmingUp) return [];

    const orders: (BuyInput | SellInput)[] = [];

    if (coreQty === null) {
      if (!coreSent || batch.seq - coreSentSeq >= 2) {
        coreSent = true;
        coreSentSeq = batch.seq;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: CORE_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: 'core' });
      }
      return orders;
    }

    const lot = sleeveQty(state);
    if (lot > 0n) {
      if (sleeveEntryPrice === null) {
        sleeveEntryPrice = close;
        sleeveEntrySeq = batch.seq;
        sleevePeak = close;
      }
      if (sleeveEntryPrice !== null) {
        if (close > sleevePeak) sleevePeak = close;
        const ret = close / sleeveEntryPrice - 1;
        const heldBars = batch.seq - sleeveEntrySeq;
        const trailing = sleevePeak / sleeveEntryPrice - 1 >= TRAIL_ARM && close / sleevePeak - 1 <= -TRAIL_DROP;
        if (ret >= TAKE_PROFIT || ret <= -STOP_LOSS || trailing || heldBars >= MAX_HOLD_BARS) {
          const minNotional = BigInt(state.hello.fees.min_notional_quote_units || MIN_NOTIONAL_FALLBACK.toString());
          if (state.value(SYMBOL, lot) >= minNotional) {
            orders.push({ side: 'sell', symbol: SYMBOL, qty: lot, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `lot-sell-${++orderCounter}` });
          }
        }
      }
      return orders;
    }

    if (sleeveEntryPrice !== null) sleeveEntryPrice = null;
    if (state.cash < LOT_NOTIONAL) return orders;
    if (batch.seq - lastExitSeq < COOLDOWN_BARS) return orders;
    if (closes.length <= MOM_BARS) return orders;
    const mom = close / closes[0]! - 1;
    if (mom < -KNIFE_MAX_DROP) return orders;
    const momentum = fast.value !== null && slow.value !== null && fast.value > slow.value && mom > MOM_MIN;
    const sinceFill = batch.seq - lastFillSeq;
    const pace = sinceFill >= PACE_BARS && trend.value !== null && close > trend.value;
    const floor = sinceFill >= FLOOR_BARS;
    if (momentum || pace || floor) {
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: LOT_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `lot-buy-${++orderCounter}` });
    }
    return orders;
  },
});
