# BTC Scalp Bot

A long-only trading bot for Coinbase Wrapped BTC (cbBTC) against USDC on
1-minute bars, built for a four hour paper-money replay window. The replay
starts it with 1,000 USDC of simulated funds and every fill is simulated
against recorded pool prices. No real trading, no real funds, no network,
no keys.

## How it trades

The bot holds two parts inside the single open position the replay
protocol allows:

- Core (870 USDC): bought on the first tradable bar and held to the end
  of the window. In a four hour window, most of the capturable move is
  the window's own drift, and churning the whole stake pays the round-trip
  cost (fees, slippage, price impact) again and again.
- Scalp sleeve (115 USDC lots): one lot at a time on top of the core,
  sized so a partial sell still clears the 100 USDC minimum order. A lot
  is tracked as the held quantity minus the core quantity, judged against
  its own fill price, so the accounting needs no trust in order
  acknowledgements: a rejected sell simply leaves the lot open and the
  exit is sent again.

Sleeve entries (decision on a bar's close, fill at the next bar's open):

- Momentum: EMA(5) above EMA(20) and the 4-bar return above 9 bps, or
- Pace: 7 bars since the last fill while the close is above EMA(90), or
  11 bars since the last fill regardless of trend, which keeps the bot
  trading at scalp pace in any tape.
- A drop of more than 18 bps over the last 4 bars blocks every entry.

Sleeve exits (the whole lot): take profit at +19 bps, stop loss at -30 bps,
a trailing stop 10 bps under the lot's peak once the peak is 10 bps over
the fill price, or 11 bars held. Every order caps slippage at 100 bps.
The post-exit cooldown is 2 bars.

The bot is deterministic: float64 EMAs seeded on the first close, no clock,
no environment reads, no randomness.

## Backtest

On a 1,440-bar development window (24 hours of 1-minute bars) the bot
finished at +10.51 USDC net on the 1,000 USDC paper start after 8.89 USDC
of fees, with 178 trades and a maximum drawdown of 3.5 percent. A second
run of the same window reproduced the result byte for byte.

## Running it

The bot speaks a bars-replay protocol through the shim in `vendor/` and
runs as-is on Node 22.18 or later (TypeScript erasable syntax only, so
Node's type stripping runs it with nothing to install):

```
node main.ts
```

## Layout

- `main.ts` — the bot (strategy, position bookkeeping, order logic)
- `vendor/makefun-bars.ts` — the bars-replay protocol shim
- `LICENSE` — MIT
