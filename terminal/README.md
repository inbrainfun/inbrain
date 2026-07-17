# inbrain — prediction terminal

> type a query. the brain answers.
> live markets · real on-chain prices · not a mockup

A self-contained, runnable interactive terminal that proves inbrain is a real
product, not a slide deck. You type a natural-language query, the brain reads a
live prediction market, charts its real on-chain price history, and lets you
build and **wallet-sign** an order on the Robinhood testnet.

Everything shown is real:

- **Live markets** — queried from Polymarket's public search API in real time.
- **Real prices** — the YES probability is the market's actual on-chain price.
- **Real price history** — the chart is Polymarket's CLOB `prices-history`.
- **Real signatures** — "place order" produces a genuine EIP-712 signature from
  your connected EVM wallet (Robinhood testnet). No real funds move.

## The Brain · Read

The left panel is intentionally honest. Backtesting across thousands of real
Polymarket data points showed that momentum-based tweaks **underperform** the
crowd price, so the terminal does not fabricate predictive "edge." Instead it
treats the crowd price as the calibrated base rate and surfaces real descriptive
signals — consensus strength, 24h flow, momentum, volatility, liquidity depth,
and time-to-resolution — plus a confidence score derived from real liquidity.

inbrain's real edge is **memory** — recall of similar past events — not
out-guessing the tape.

## Run it

Requires [Bun](https://bun.sh).

```bash
cd terminal
bun server.ts        # → http://localhost:3000
```

Set a custom port with `PORT=8080 bun server.ts`.

## Layout

```
terminal/
├── server.ts            # Bun server: static + Polymarket proxy (search / history / markets)
├── package.json
└── public/
    ├── index.html       # terminal UI
    ├── terminal.css     # Robinhood-Legend-style dark theme
    └── terminal.js      # query → market → chart → brain read → wallet-signed order
```

## API

| Route          | Description                                             |
| -------------- | ------------------------------------------------------- |
| `/api/search`  | `?q=` → live Polymarket markets matching the query      |
| `/api/history` | `?token=&interval=` → real CLOB price history for chart |
| `/api/markets` | top live markets by 24h volume                          |
| `/api/health`  | service heartbeat                                       |
