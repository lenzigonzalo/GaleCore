// Receta real de prueba (proyecto mercado, Dev) para los tests de LabBoard (WS-0107).
export const QQQ_BOARD = {
  "schema": "galecore.board/1",
  "title": "QQQ",
  "about": [
    "QQQ"
  ],
  "from_chat": null,
  "serves": null,
  "pieces": [
    {
      "id": "precio",
      "title": "Precio 3 meses",
      "shape": "candles",
      "capability": "market_data.candles",
      "params": {
        "symbol": "QQQ",
        "interval": "1d",
        "fromTime": "-90d"
      },
      "refresh": "live",
      "request": {
        "path": "/Data/Tastytrade/MarketData/Candle",
        "query": {
          "symbol": "QQQ",
          "interval": "1d",
          "fromTime": "-90d"
        },
        "relative": [
          "fromTime"
        ]
      }
    },
    {
      "id": "top",
      "title": "5 strikes con más gamma",
      "shape": "table",
      "capability": "compute.gex_analysis",
      "params": {
        "symbol": "QQQ"
      },
      "rows": "gex.global.strikes",
      "sort": {
        "by": "netGEX",
        "abs": true,
        "desc": true
      },
      "limit": 5,
      "fields": [
        {
          "path": "strike",
          "label": "Strike",
          "format": "price"
        },
        {
          "path": "netGEX",
          "label": "Gamma neta",
          "unit": "musd",
          "format": "compact"
        }
      ],
      "refresh": "5m",
      "request": {
        "path": "/App/Gex/Analysis",
        "query": {
          "symbol": "QQQ"
        }
      }
    },
    {
      "id": "muros",
      "title": "Muros de gamma",
      "shape": "numbers",
      "capability": "compute.gex_analysis",
      "params": {
        "symbol": "QQQ"
      },
      "fields": [
        {
          "path": "gex.global.callWall",
          "label": "Call wall",
          "format": "price"
        },
        {
          "path": "gex.global.putWall",
          "label": "Put wall",
          "format": "price"
        }
      ],
      "refresh": "5m",
      "request": {
        "path": "/App/Gex/Analysis",
        "query": {
          "symbol": "QQQ"
        }
      }
    },
    {
      "id": "vix",
      "title": "VIX diario",
      "shape": "line",
      "capability": "history.index_daily",
      "params": {
        "Index": "VIX",
        "From": "-90d"
      },
      "rows": "data",
      "series": {
        "x": "date",
        "y": "close"
      },
      "refresh": "1d",
      "request": {
        "path": "/Data/Cboe/IndexHistory",
        "query": {
          "Index": "VIX",
          "From": "-90d"
        },
        "relative": [
          "From"
        ]
      }
    }
  ],
  "version": 6,
  "updated_at": "2026-12-02T19:14:42+00:00"
};
