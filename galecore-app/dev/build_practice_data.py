"""Datos de la práctica histórica de GaleCore Trade (WS-0157): un archivo chico por rueda, sólo en esta PC.

    python dev/build_practice_data.py --source <carpeta con spy_options_*.parquet> [--from 2023-12-29] [--to 2025-12-12]

Lee los cierres históricos de opciones de SPY (un cierre por día) y escribe en `~/GaleCore-datos/dev/trade/practice`:
`days/<fecha>.csv.gz` (contratos de 0 a 62 días y strikes a menos de 20 % del precio), `spy.csv` (velas diarias) y
`manifest.json` (rango, cantidad y tamaño). No se sube a ningún lado. Tope de disco: MAX_MB; si se pasa, corta y lo dice.
"""
from __future__ import annotations

import argparse
import gzip
import json
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import pyarrow.parquet as pq

OUT = Path.home() / "GaleCore-datos" / "dev" / "trade" / "practice"
MAX_MB = 150
MAX_DTE, BAND = 62, 0.20
COLS = ["date", "expiration", "strike", "type", "bid", "ask", "implied_volatility", "delta", "gamma", "theta", "vega",
        "volume", "open_interest"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True)
    ap.add_argument("--from", dest="start", default="2023-12-29")
    ap.add_argument("--to", dest="end", default="2025-12-12")
    a = ap.parse_args()
    src = Path(a.source)
    (OUT / "days").mkdir(parents=True, exist_ok=True)
    spy = pd.read_parquet(src / "spy_underlying_prices.parquet", columns=["date", "open", "high", "low", "close", "volume"])
    spy["date"] = spy["date"].astype(str).str[:10]
    close = spy.set_index("date")["close"].to_dict()
    total, days = 0, []
    for year in range(int(a.start[:4]), int(a.end[:4]) + 1):
        pf = pq.ParquetFile(src / f"spy_options_{year}.parquet")
        carry = None
        for g in range(pf.metadata.num_row_groups):
            t = pf.read_row_group(g, columns=COLS).to_pandas()
            t["date"] = t["date"].astype(str).str[:10]
            t = t[(t["date"] >= a.start) & (t["date"] <= a.end)]
            if not len(t) and carry is None:
                continue
            spot = t["date"].map(close)
            exp = pd.to_datetime(t["expiration"].astype(str).str[:10])
            t["dte"] = (exp - pd.to_datetime(t["date"])).dt.days
            t["expiration"] = exp.dt.strftime("%Y-%m-%d")
            t = t[(t["dte"] >= 0) & (t["dte"] <= MAX_DTE) & ((t["strike"] / spot - 1).abs() <= BAND)]
            if carry is not None:
                t = pd.concat([carry, t])
            # La última fecha del grupo puede seguir en el próximo: se guarda para después, salvo en el último grupo.
            last = t["date"].max() if g < pf.metadata.num_row_groups - 1 else None
            carry = t[t["date"] == last] if last else None
            for date, d in t[t["date"] != last].groupby("date"):
                d = d.drop_duplicates(["expiration", "strike", "type"], keep="last").sort_values(["dte", "strike", "type"])
                d["type"] = d["type"].str[0].str.upper()
                path = OUT / "days" / f"{date}.csv.gz"
                with gzip.open(path, "wt", encoding="utf-8", newline="", compresslevel=6) as f:
                    d[["expiration", "strike", "type", "bid", "ask", "implied_volatility", "delta", "gamma", "theta", "vega",
                       "volume", "open_interest"]].to_csv(f, index=False, float_format="%.5g")
                total += path.stat().st_size
                days.append(date)
                if total > MAX_MB * 1e6:
                    raise SystemExit(f"tope de {MAX_MB} MB alcanzado en {date}: se corta")
    spy[spy["date"] >= "2021-01-01"].to_csv(OUT / "spy.csv", index=False)
    days = sorted(set(days))
    (OUT / "manifest.json").write_text(json.dumps({
        "from": days[0], "to": days[-1], "days": len(days), "bytes": total, "source": "cierres diarios de opciones de SPY (base local)",
        "builtAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}, indent=2), encoding="utf-8")
    print(f"{len(days)} ruedas, {days[0]} a {days[-1]}, {total/1e6:.1f} MB en {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
