# BTC Scalp Bot, December 1 Four Hour Race

A long-only trading bot for Coinbase Wrapped BTC (cbBTC) against USDC on
1-minute bars, built for the `bars-replay/v1` replay protocol. It runs on
paper money only. The replay starts it with 1,000 USDC of simulated funds
and every fill is simulated against recorded pool prices. No real trading,
no real funds, no network, no keys.

## How it trades

The bot holds two parts inside the single open position the protocol
allows:

- Core (870 USDC): bought on the first tradable bar and held to the end
  of the window. In a four hour window, most of the capturable move is
  the window's own drift, and churning the whole stake pays the round-trip
  cost (fees, slippage, price impact) again and again.
- Scalp sleeve (115 USDC lots): one lot at a time on top of the core,
  sized so a partial sell still clears the 100 USDC minimum order. A lot
  is tracked as the held quantity minus the core quantity, judged against
  its own fill price.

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

## Quickstart (local grade)

You need Node 22.18 or later and the competition kit (the folder with
`kit.json`, `RULES.txt` and `cli/makefun.mjs` in it). The one command, run
from inside this repository with the kit path filled in:

```
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

For example, with the kit for this competition sitting next to this repo:

```
node ../btc-race-4h-20261201-1000-kit/cli/makefun.mjs grade-local --kit ../btc-race-4h-20261201-1000-kit --bot . --driver process --worktree
```

That grades the bot on the kit's published dev window, running it twice
and checking the two runs match, and prints the score: net PnL, trade
count, fees and max drawdown.

## Local grade

Graded on the kit's published dev window (1,440 one-minute bars) with the
command above: net PnL +10.509449 USDC on the 1,000 USDC paper start, 178
trades, max drawdown 0.0354, fees 8.890029 USDC, guardrails met, and the
second execution reproduced the first byte for byte.

## Layout

- `main.ts` — the bot (strategy, position bookkeeping, order logic)
- `vendor/makefun-bars.ts` — the protocol shim, copied byte for byte from
  the competition kit (sha256
  9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8)
- `LICENSE` — MIT, added by the kit init step when the repo was anchored

The grader runs the bot as `node /bot/main.ts` with this repository mounted
at `/bot`. TypeScript is erasable syntax only, so Node's type stripping
runs it as-is with nothing to install.
