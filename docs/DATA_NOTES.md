# Data Folder Discovery Notes (`XauUsd bot\data`)

> **Read-Only Audit (Phase 0):** Inspected `C:\Users\hp\Desktop\XauUsd bot\data` without modifying, moving, renaming, or importing any files. No data import occurs in Phase 0 (planned for Phase 1).

## 1. Summary Inventory

- **Source directory:** `C:\Users\hp\Desktop\XauUsd bot\data` (inside `C:\Users\hp\Desktop\XauUsd bot`)
- **Total files:** **50** (`45` `.csv` files + `5` `.txt` status reports)
- **Total size:** **212,134,325 bytes** (~202.31 MiB / 212.13 MB)
- **Data type:** **OHLCV bar data** across all 45 CSV files (NO raw tick files present; the 5 `.txt` files are HistData.com tick-interval gap summary reports).

### Source Families Overview

| Family | Files | Format / Delimiter | Decimal | Apparent Timezone | Coverage |
|---|---|---|---|---|---|
| `HISTDATA_COM_ASCII_XAUUSD_M1*` | 5 `.csv` + 5 `.txt` | Headerless CSV, `;` delimiter (`YYYYMMDD HHMMSS;O;H;L;C;V`) | Dot (`.`) | Naive local timestamp; cross-check shows **US Eastern (`EST`/`EDT`, DST-adjusted)** (`America/New_York`), NOT UTC | XAUUSD `1m`, `2016-01-03` to `2020-12-31` |
| `exness_XAUUSD_*.csv` | 4 `.csv` | Headered CSV, `,` delimiter (`timestamp,open,high,low,close,ask_open,ask_high,ask_low,ask_close,volume`) | Dot (`.`) | Explicit UTC (`+00:00`) | XAUUSD `M5`/`M15`/`H1`/`H4`, `2020-01-07` to `2026-11-27` |
| `mt5_exness_XAUUSD_*.csv` | 3 `.csv` | Headered CSV, `,` delimiter (`timestamp,open,high,low,close,volume,spread`) | Dot (`.`) | Explicit UTC (`+00:00`) | XAUUSD mixed Daily -> `M15`/`H1`/`H4`, `2016-11-22` to `2026-11-27` |
| `PAXGUSDT_*.csv`, `BTCUSDT_*.csv`, `ETHUSDT_*.csv`, `SOLUSDT_*.csv` | 22 `.csv` | Headered CSV, `,` delimiter (`timestamp,open,high,low,close,volume`) | Dot (`.`) | Explicit UTC (`+00:00`) | Crypto `5m`/`15m`/`1h`/`4h`/`1d`, `2020-08-28` to `2026-11-28` |
| `yf_*.csv` (Yahoo Finance) | 11 `.csv` | Headered CSV, `,` delimiter (`timestamp,open,high,low,close,volume`) | Dot (`.`) | Explicit UTC (`+00:00`) | FX, Metals futures (`GC=F`, `SI=F`), ETF (`GLD`), `2000-08-30` to `2026-11-27` |

---

## 2. Complete File Listing (50 Files)

| Relative Path | Size (Bytes) | Lines | Date Range (First -> Last Timestamp) |
|---|---:|---:|---|
| `HISTDATA_COM_ASCII_XAUUSD_M12016\DAT_ASCII_XAUUSD_M1_2016.csv` | 23,325,390 | 353,415 | `20160103 180100` -> `20161230 164800` |
| `HISTDATA_COM_ASCII_XAUUSD_M12016\DAT_ASCII_XAUUSD_M1_2016.txt` | 57,875 | 958 | Gap report for 2016 M1 CSV |
| `HISTDATA_COM_ASCII_XAUUSD_M12017\DAT_ASCII_XAUUSD_M1_2017.csv` | 23,255,760 | 352,360 | `20170102 180100` -> `20171229 165800` |
| `HISTDATA_COM_ASCII_XAUUSD_M12017\DAT_ASCII_XAUUSD_M1_2017.txt` | 32,924 | 543 | Gap report for 2017 M1 CSV |
| `HISTDATA_COM_ASCII_XAUUSD_M12018\DAT_ASCII_XAUUSD_M1_2018.csv` | 23,349,348 | 353,778 | `20180101 180100` -> `20181231 165800` |
| `HISTDATA_COM_ASCII_XAUUSD_M12018\DAT_ASCII_XAUUSD_M1_2018.txt` | 44,819 | 742 | Gap report for 2018 M1 CSV |
| `HISTDATA_COM_ASCII_XAUUSD_M12019\DAT_ASCII_XAUUSD_M1_2019.csv` | 23,277,408 | 352,688 | `20190101 180000` -> `20191231 165800` |
| `HISTDATA_COM_ASCII_XAUUSD_M12019\DAT_ASCII_XAUUSD_M1_2019.txt` | 102,274 | 1,696 | Gap report for 2019 M1 CSV |
| `HISTDATA_COM_ASCII_XAUUSD_M12020\DAT_ASCII_XAUUSD_M1_2020.csv` | 23,387,166 | 354,351 | `20200101 180000` -> `20201231 165800` |
| `HISTDATA_COM_ASCII_XAUUSD_M12020\DAT_ASCII_XAUUSD_M1_2020.txt` | 22,017 | 363 | Gap report for 2020 M1 CSV |
| `exness_XAUUSD_M5_180d.csv` | 4,140,663 | 35,433 | `2026-06-01 20:00:00+00:00` -> `2026-11-27 19:40:00+00:00` |
| `exness_XAUUSD_M15.csv` | 11,666,433 | 108,308 | `2022-05-01 22:00:00+00:00` -> `2026-11-27 19:30:00+00:00` |
| `exness_XAUUSD_H1.csv` | 4,373,381 | 40,772 | `2020-01-07 11:00:00+00:00` -> `2026-11-27 19:00:00+00:00` |
| `exness_XAUUSD_H4.csv` | 1,190,781 | 11,032 | `2020-01-07 08:00:00+00:00` -> `2026-11-27 16:00:00+00:00` |
| `mt5_exness_XAUUSD_M15.csv` | 9,105,227 | 131,136 | `2016-11-22 00:00:00+00:00` -> `2026-11-27 19:30:00+00:00` |
| `mt5_exness_XAUUSD_H1.csv` | 2,470,649 | 35,300 | `2016-11-22 00:00:00+00:00` -> `2026-11-27 19:00:00+00:00` |
| `mt5_exness_XAUUSD_H4.csv` | 742,502 | 10,515 | `2016-11-22 00:00:00+00:00` -> `2026-11-27 16:00:00+00:00` |
| `BTCUSDT_15m_180d.csv` | 1,233,316 | 17,281 | `2026-06-01 13:45:00+00:00` -> `2026-11-28 13:30:00+00:00` |
| `BTCUSDT_1h_365d.csv` | 631,518 | 8,761 | `2025-11-28 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `BTCUSDT_1h_1460d.csv` | 2,556,606 | 35,040 | `2022-11-29 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `BTCUSDT_4h_730d.csv` | 324,336 | 4,381 | `2024-11-28 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `BTCUSDT_4h_1460d.csv` | 644,407 | 8,761 | `2022-11-29 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `ETHUSDT_15m_180d.csv` | 1,177,986 | 17,281 | `2026-06-01 13:45:00+00:00` -> `2026-11-28 13:30:00+00:00` |
| `ETHUSDT_1h_365d.csv` | 602,416 | 8,761 | `2025-11-28 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `ETHUSDT_1h_1460d.csv` | 2,408,427 | 35,040 | `2022-11-29 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `ETHUSDT_4h_730d.csv` | 303,939 | 4,381 | `2024-11-28 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `ETHUSDT_4h_1460d.csv` | 606,973 | 8,761 | `2022-11-29 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `PAXGUSDT_5m_180d.csv` | 3,404,819 | 51,841 | `2026-06-01 14:25:00+00:00` -> `2026-11-28 14:20:00+00:00` |
| `PAXGUSDT_5m_365d.csv` | 6,911,439 | 105,121 | `2025-11-28 14:30:00+00:00` -> `2026-11-28 14:25:00+00:00` |
| `PAXGUSDT_15m_180d.csv` | 1,142,236 | 17,281 | `2026-06-01 13:45:00+00:00` -> `2026-11-28 13:30:00+00:00` |
| `PAXGUSDT_15m_2300d.csv` | 14,039,487 | 219,084 | `2020-08-28 12:00:00+00:00` -> `2026-11-28 14:00:00+00:00` |
| `PAXGUSDT_1h_365d.csv` | 585,761 | 8,761 | `2025-11-28 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `PAXGUSDT_1h_1460d.csv` | 2,256,153 | 35,040 | `2022-11-29 14:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `PAXGUSDT_1h_2300d.csv` | 3,545,144 | 54,775 | `2020-08-28 12:00:00+00:00` -> `2026-11-28 13:00:00+00:00` |
| `PAXGUSDT_4h_730d.csv` | 291,865 | 4,381 | `2024-11-28 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `PAXGUSDT_4h_1460d.csv` | 569,882 | 8,761 | `2022-11-29 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `PAXGUSDT_4h_2300d.csv` | 895,581 | 13,700 | `2020-08-28 12:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `PAXGUSDT_1d_2300d.csv` | 151,230 | 2,285 | `2020-08-28 00:00:00+00:00` -> `2026-11-28 00:00:00+00:00` |
| `SOLUSDT_4h_1460d.csv` | 555,548 | 8,761 | `2022-11-29 16:00:00+00:00` -> `2026-11-28 12:00:00+00:00` |
| `yf_AUDUSD_X_1h_730d.csv` | 1,848,929 | 17,364 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 23:00:00+00:00` |
| `yf_EURJPY_X_1h_730d.csv` | 1,815,551 | 17,302 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 22:00:00+00:00` |
| `yf_EURUSD_X_1h_730d.csv` | 1,833,216 | 17,296 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 22:00:00+00:00` |
| `yf_GBPJPY_X_1h_730d.csv` | 1,816,140 | 17,304 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 22:00:00+00:00` |
| `yf_GBPUSD_X_1h_730d.csv` | 1,832,914 | 17,298 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 22:00:00+00:00` |
| `yf_USDCAD_X_1h_730d.csv` | 1,840,879 | 17,372 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 23:00:00+00:00` |
| `yf_USDJPY_X_1h_730d.csv` | 1,803,459 | 17,185 | `2024-02-12 00:00:00+00:00` -> `2026-11-27 22:00:00+00:00` |
| `yf_GC_F_1d_max.csv` | 616,980 | 6,588 | `2000-08-30 04:00:00+00:00` -> `2026-11-27 14:30:00+00:00` |
| `yf_GC_F_1h_730d.csv` | 1,292,106 | 13,800 | `2024-07-08 04:00:00+00:00` -> `2026-11-27 18:00:00+00:00` |
| `yf_GLD_1d_max.csv` | 604,450 | 5,542 | `2004-11-18 14:30:00+00:00` -> `2026-11-27 14:30:00+00:00` |
| `yf_SI_F_1h_730d.csv` | 1,446,015 | 13,796 | `2024-07-08 04:00:00+00:00` -> `2026-11-27 18:00:00+00:00` |

---

## 3. Sample Structure & Column Details

### A) HistData M1 (`DAT_ASCII_XAUUSD_M1_YYYY.csv`)
- **No header row.** 6 positional fields separated by `;`:
  `<YYYYMMDD HHMMSS>;<open>;<high>;<low>;<close>;<volume>`
- Example (`2016`): `20160103 180100;1066.300000;1066.310000;1064.300000;1064.420000;0`
- Example (`2020`): `20200101 180000;1518.768000;1520.675000;1518.768000;1519.895000;0`
- Decimal format: 6 fixed decimal places with `.`, volume is always `0`.
- Accompanying `.txt` file logs tick intervals > 60s (`HistData.com (c) 2012 ... Average tick interval ...`).

### B) Exness API Exports (`exness_XAUUSD_*.csv`)
- **Columns:** `timestamp,open,high,low,close,ask_open,ask_high,ask_low,ask_close,volume`
- Bid OHLC (`open..close`) + Ask OHLC (`ask_open..ask_close`) + tick volume (`volume`, float).
- Notice floating-point binary rounding artifacts in some strings (e.g. `3650.8360000000002`, `3645.4880000000003`).

### C) MT5 Exness Exports (`mt5_exness_XAUUSD_*.csv`)
- **Columns:** `timestamp,open,high,low,close,volume,spread`
- Integer `volume` (tick volume) and integer `spread` (points).

### D) Crypto & Yahoo Finance (`PAXGUSDT_*`, `BTCUSDT_*`, `ETHUSDT_*`, `SOLUSDT_*`, `yf_*`)
- **Columns:** `timestamp,open,high,low,close,volume`

---

## 4. Timezone Findings & Empirical Verification

Cross-checking `DAT_ASCII_XAUUSD_M1_2020.csv` against explicit-UTC `exness_XAUUSD_H1.csv` (`+00:00`):
- **Winter (`2020-01-08 12:00:00+00:00`):** Exness H1 (`O=1577.338, H=1580.089, L=1573.631, C=1575.401`) aligns with HistData `20200108 07:00..07:59` (`O=1577.175, H=1580.015, L=1573.415, C=1575.315`), indicating **UTC-5 (EST)**.
- **Summer (`2020-07-08 12:00:00+00:00`):** Exness H1 (`O=1804.605, H=1804.833, L=1802.046, C=1803.786`) aligns with HistData `20200708 08:00..08:59` (`O=1804.385, H=1804.748, L=1801.835, C=1803.685`), indicating **UTC-4 (EDT)** rather than fixed UTC-5!
- In both January and July, HistData daily rollover gaps occur around `16:59 -> 18:00` on the wall clock (5:00 PM – 6:00 PM New York time).
- **Phase 1 action:** Do **not** assume fixed UTC-5 blindly for naive HistData timestamps. Provide explicit timezone selection (`America/New_York` vs fixed `EST`) and automated overlap/DST sanity checks during import.

---

## 5. Observed Anomalies & Data Quality Issues (Important for Phase 1)

1. **`mt5_exness_XAUUSD_*` contains mixed timeframes inside each file:**
   - Rows `1..1324` (`2016-11-22` through `2021-03-02`) in **all three** files (`M15`, `H1`, and `H4`) are actually **Daily (`1D`) bars** (`00:00:00+00:00`, `86400s` delta, identical OHLCV across all three files!).
   - Intraday bars (`M15`/`H1`/`H4`) start only at row `1325` (`2021-03-02T21:00:00+00:00` for M15/H1, `2021-03-02T20:00:00+00:00` for H4).
   - Importers must check timestamp deltas and reject or split mismatched-timeframe segments instead of blindly ingesting them as `15m`/`1H`/`4H`.
2. **Missing `1m` XAUUSD source data for 2021–2026:**
   - True `1m` XAUUSD data exists only for `2016–2020` (HistData). For `2021–2026`, the folder only contains `M5`, `M15`, `H1`, and `H4` files. Per Project Rule #3 (`1m` is source of truth), Phase 1 must either fetch/import `1m` data for 2021–2026 or explicitly label higher-TF-only imported datasets if supported later.
3. **Zero `spread` prefix in `mt5_exness_XAUUSD_*`:**
   - `spread` is `0` for rows `1..3313` in `M15` (before `2021-07-02 10:15:00+00:00`) and rows `1..3322` in `H1` / `1..1863` in `H4` (before `2021-07-02 20:00:00+00:00`), then switches to `20`/`60`. Treat `0` vs `NULL` carefully in spread analytics.
4. **Zero volume in HistData and Yahoo FX files:**
   - HistData `XAUUSD` sets `volume=0` on all rows; `yf_*` FX pairs (`EURUSD`, `GBPUSD`, `USDJPY`, `AUDUSD`, `EURJPY`, `GBPJPY`, `USDCAD`) have `volume=0.0` on all rows; `yf_GC_F` / `yf_SI_F` have `0.0` volume on some hourly bars.
5. **Precision artifacts:**
   - `exness_XAUUSD_*` exhibits float64 rounding tails (`3650.8360000000002`); `yf_*` exhibits float32 precision tails (`1.0800302028656006`, `2391.199951171875`). Phase 1 should normalize/round only if configured or store clean `float64` while keeping instrument `digits` for display.
6. **Symbol naming variants across sources:**
   - Yahoo exports use `yf_EURUSD_X_*`, `yf_GC_F_*` (gold futures), `yf_GLD_*` (ETF), Binance uses `PAXGUSDT`, `BTCUSDT`. Phase 1 importer must map via `InstrumentRegistry` / `broker_aliases` or prompt the user cleanly—never hardcode symbol parsing.
