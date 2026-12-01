# Data Folder Discovery Notes (`XauUsd bot\data` -> `TradingAstra\data`)

> **Phase 3.1 Supersession Notice:** Starting in **Phase 3.1** ([ADR-024..028](file:///c:/Users/hp/Desktop/TradingAstra/docs/DECISIONS.md)), **XAUUSD uses HistData `1m` exclusively** from the read-only git-ignored folder `C:\Users\hp\Desktop\TradingAstra\data` (`42` files). All Exness/MT5 XAUUSD files in `C:\Users\hp\Desktop\XauUsd bot\data` are retired from the app store and initial import profile (`EURUSD` and `BTCUSD` remain untouched). `C:\Users\hp\Desktop\XauUsd bot\data` remains untouched (`82/82` archived baseline SHA-256 hashes unchanged). See **Section 11** below for the complete Phase 3.1 inventory, timezone proof, Rule `2B` audit, validation report, and restore instructions.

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

## Phase 1 Verification & Initial Import Findings

### 1. Empirical Timezone Verification (`verify_source_timezone`)
Running the month-by-month verifier on `DAT_ASCII_XAUUSD_M1_2020.csv` vs `exness_XAUUSD_H1.csv` (UTC) across all 12 overlapping months of 2020 produced:
- **Recommended IANA zone:** `America/New_York` (**confidence `0.974`**, `open` convention)
- **Monthly shifts observed:** `2020-01`..`2020-03` at `UTC-05:00` (MAE `0.15..0.65`, corr `0.965..0.996`), `2020-04`..`2020-10` at `UTC-04:00` (MAE `0.21..0.61`), switching back in `2020-11`..`2020-12` to `UTC-05:00` (corr `0.995..0.998`).
- **Important Subtlety Discovered:** Across 2016–2018 HistData files opened every Sunday at `18:01`; in 2019–2020, HistData switched between `UTC-05:00` and `UTC-04:00` on **European DST transition Sundays** (`2020-03-29` spring, `2019-10-27` / `2020-10-25` fall-back) while US Gold market opened on US DST dates (`17:00` during the 2–3 week March overlap). Consequently, `America/New_York` aligns 49 of 52 weeks/year (vs `EST` being off by 1 hour for 7 months/year), while the raw fall-back hour repeat (`59` rows on `2019-10-27` and `59` rows on `2020-10-25`, totaling `118` rows) is cleanly quarantined in `quarantined_rows` rather than silently corrupting timestamps.
- Running the verifier against `mt5_exness_XAUUSD_H1.csv` yielded low confidence (`0.607`) because `mt5_exness_XAUUSD_H1.csv` contains **1D daily bars throughout all of 2020** (not switching to 1H until `2021-03-02T23:00:00Z`), confirming why `exness_XAUUSD_H1.csv` is the proper 1H UTC reference for 2020.

### 2. Multi-Regime Behavior Discovered in `mt5_exness` Files
- `mt5_exness_XAUUSD_H1.csv` & `mt5_exness_XAUUSD_H4.csv`: each contains `1,325` `1D` daily bars (`2016-11-22` .. `2021-03-02`) before switching cleanly to `1H` (`33,974` rows) / `4H` (`9,189` rows). Spread begins usable (`> 0`) on `2021-07-02T20:00:00Z`.
- `mt5_exness_XAUUSD_M15.csv`: contains **three** distinct contiguous native regimes — `1D` (`1,325` rows, `2016-11-22..2021-03-02`), then an intermediate **`1H` regime** (`1,988` rows, `2021-03-02T23:00Z..2021-07-02T10:00Z`), and finally **`15m`** (`127,822` rows, `2021-07-02T10:15:00Z..2026-11-27T19:30:00Z`) where spread becomes usable immediately at `2021-07-02T10:15:00Z`. The Phase 1 importer splits all three automatically without fabricating finer data.

### 3. Spread Representation & Derived Spread Formula
- **MT5 Exness exports (`mt5_exness_*.csv`)** store broker-reported integer **points** in column `spread` (`0` prior to `2021-07-02`, typically `12..35` points = `$0.12..$0.35` afterward, tagged `spread_unit='points'` / raw column).
- **Exness Bid/Ask exports (`exness_XAUUSD_*.csv`)** provide Bid in `open/high/low/close` and Ask in `ask_open/ask_high/ask_low/ask_close`. On import, Trading Astra populates `bid_*` & `ask_*` and computes derived `spread = round(ask_close - bid_close, instrument.digits)` in **quote-currency price units** (`$0.02` on gold, `0` when bid=ask in early 2020).

### 4. Initial Import Profile Summary (`scripts/run_initial_import.py`, Updated Phase 1.1)
- **Read-Only Check:** All 50 source files in `C:\Users\hp\Desktop\XauUsd bot\data` verified identical by SHA-256 before and after import.
- **XAUUSD** (`2,030,654` active bars, `2016-01-03T23:01:00Z .. 2026-11-27T19:40:00Z`, `14` seams, `118` quarantined rows):
  - `1m` (priority `200`): `DAT_ASCII_XAUUSD_M1_2016..2020.csv` (`353,415` + `352,360` + `353,778` + `352,628` + `354,291` active rows; scores `75.22 .. 86.48`; no spread/volume)
  - `5m` (priority `150`): `exness_XAUUSD_M5_180d.csv` (`35,432` active rows, `2026-06-01T20:00Z..2026-11-27T19:40Z`, score `93.09`, spread + volume)
  - `15m` (priority `120`): `mt5_exness_XAUUSD_M15.csv` (`127,822` active rows, `2021-07-02T10:15Z..2026-11-27T19:30Z`, score `77.30`, spread from start + volume)
  - `1H`: `mt5_exness_XAUUSD_M15.csv` `1H` sub-segment (`1,988` rows, prio `120`, `2021-03-02..2021-07-02`, score `76.61`) + `mt5_exness_XAUUSD_H1.csv` (`33,974` rows, prio `110`, `2021-03-02T23:00Z..2026-11-27T19:00Z`, score `81.45`, spread usable from `2021-07-02T20:00Z`) + **`exness_XAUUSD_H1.csv`** (`40,771` total rows, prio `95`, `2020-01-07T11:00Z..2026-11-27T19:00Z`, score `80.90`, spread usable from `2020-01-09T12:00Z`; active through `2021-03-02` and retained `is_active = FALSE` where overlapped by higher-priority MT5 `1H`)
  - `4H`: `mt5_exness_XAUUSD_H4.csv` (`9,189` rows, prio `100`, `2021-03-03T00:00Z..2026-11-27T16:00Z`, score `88.61`, spread usable from `2021-07-02T20:00Z`) + **`exness_XAUUSD_H4.csv`** (`11,031` total rows, prio `90`, `2020-01-07T08:00Z..2026-11-27T16:00Z`, score `88.60`, spread usable from `2020-01-24T04:00Z`; fills Jan–Mar 2021 `4H` hole cleanly, overlapped rows `2021-03..2026` retained `is_active = FALSE`)
  - `1D`: `1,325`-row segments (`2016-11-22..2021-03-02`, score `88.45`) from the pre-intraday head of the three `mt5_exness` files
  - **2020/2021 Transition Filled (Phase 1.1):** Adding `exness_XAUUSD_H1.csv` and `exness_XAUUSD_H4.csv` fills the previous Jan 1 – Mar 2, 2021 sub-daily hole with **`958` active `1H` bars** and **`261` active `4H` bars**.
- **EURUSD** (`17,295` rows, `2024-02-12T00:00:00Z .. 2026-11-27T22:00:00Z`, native `1H` only, score `84.24`, 0 quarantined) via `yf_EURUSD_X_1h_730d.csv`.
- **BTCUSD** (`17,280` rows, `2026-06-01T13:45:00Z .. 2026-11-28T13:30:00Z`, native `15m` only, score `80.0`, 0 quarantined) via `BTCUSDT_15m_180d.csv` (mapped by alias `BTCUSDT -> BTCUSD`).
- **Skipped non-profile files (32):** remaining crypto files (`BTCUSDT_1h/4h`, `ETHUSDT_*`, `PAXGUSDT_*`, `SOLUSDT_*`), `exness_XAUUSD_M15.csv`, and additional Yahoo Finance CSVs (`yf_*`) left untouched for optional manual import.

### 5. Automated US NFP Timezone Proof (2016–2020, Phase 1.1)
Verified via `scripts/verify_nfp_timezones.py` (`backend/app/ingestion/nfp_verifier.py` and `backend/tests/test_nfp_timezone_proof.py`) across all **60** monthly US BLS Employment Situation releases (`08:30 America/New_York` -> `13:30 UTC` winter `EST` / `12:30 UTC` summer `EDT`, incorporating 9 official BLS release-date exceptions: `2016-01-08`, `2016-07-08`, `2017-03-10`, `2017-12-08`, `2018-03-09`, `2019-03-08`, `2020-01-10`, `2020-05-08`, `2020-07-02`):
- **Overall Exact-Minute Match Rate (`peak_utc == expected_utc` within `12:00–14:00 UTC`):** **`51 / 60` (`85.00%`)**
- **Per-Year Pass Rates:**
  - **2016:** `12/12` (`100.0%`)
  - **2017:** `10/12` (`83.33%`) — `2017-03-10` peaked at `13:33 UTC` (`+3m`, `$3.67` follow-through bar slightly larger than `13:30` `$2.97`); `2017-12-08` peaked at `13:41 UTC` (`+11m`, `$4.79` vs `13:30` `$3.02`)
  - **2018:** `12/12` (`100.0%`)
  - **2019:** `10/12` (`83.33%`) — `2019-04-05` peaked at `12:29 UTC` (`-1m`, `$3.81` vs `12:30` `$2.48`); **`2019-11-01`** peaked in `12:00–14:00` at `13:00 UTC` (`$4.87`) while the true NFP spike sits at **`11:30 UTC` (`$6.89`, detected offset `-60m`)** because HistData's raw file fell back on European DST (`2019-10-27`) one week ahead of US DST (`2019-11-03`).
  - **2020:** `7/12` (`58.33%`) — `2020-03-06` (`13:29 UTC`, `-1m`), `2020-04-03` (`12:32 UTC`, `+2m`), `2020-07-02` (`12:32 UTC`, `+2m`), `2020-12-04` (`13:33 UTC`, `+3m`), and `2020-10-02` (`13:35 UTC`, `+65m`, NYSE equity open volatility `$4.73` exceeded `12:31` NFP bar `$3.43`).
- **Conclusion:** **59 of 60** months show zero 1-hour timezone offset error; **`2019-11-01`** is the sole NFP date affected by the 1-week EU-vs-US fall-back DST lag (`-60m`). Stored Parquet data remains untouched.

## How to Add Missing 1m Years Later (2021–2026)

Because Trading Astra's storage and `FileProvider` are **resolution-aware**:
1. Obtain genuine 1-minute historical files (e.g., Dukascopy, Exness tick-derived 1m, or HistData `2021..2026`) in any supported format (`CSV`, `TSV`, `TXT`, or `Parquet`). Do **not** convert or edit coarser 5m/15m/1H data.
2. Open the **Data** tab -> **Import Wizard** (or run the Python `ImportJobManager` programmatically).
3. Select the new 1m files, verify their source timezone against an overlapping UTC reference (`exness_XAUUSD_H1.csv`), and set **Overlap Priority >= 200** (higher than `150`/`120`/`110`/`100` used by coarser sources).
4. Execute the import. The importer writes native `1m` Parquet files strictly into:
   `%APPDATA%\TradingAstra\market\<SYMBOL>\timeframe_base=1m\year=YYYY\month=MM\part-<source_id>.parquet`
   while leaving existing `resolution=5m/15m/1H/4H` segments completely intact.
5. In the **Data Library**, the coverage timeline bar automatically updates to show green `1m` bars across `2016–2026`, and downstream Phase 2 resamplers / Phase 3 replay will automatically prefer genuine `1m` truth wherever available without any code changes or re-importing of existing years.

### 6. Phase 2 Real-Data Candle Engine Benchmarks (`XAUUSD`, 2.03M Active Rows)
Measured with `scripts/benchmark_candles.py` (`limit=5000` bars per timeframe, default `NY 17:00` anchor, cold cache clear vs warm Parquet cache hit):

| Timeframe | Bars Returned | Cold Latency (ms) | Warm Latency (ms) | Parquet Cache Size (KB) |
|---|---:|---:|---:|---:|
| `1m` | 5,000 | 178.6 | 94.3 | 0.0 (partition-pruned direct) |
| `5m` | 5,000 | 907.0 | 129.0 | 7,659.9 |
| `15m` | 5,000 | 1,018.4 | 81.7 | 5,615.9 |
| `1H` | 5,000 | 709.8 | 77.0 | 1,611.9 |
| `4H` | 5,000 | 699.6 | 71.3 | 445.1 |
| `1D` | 2,815 | 1,307.5 | 281.2 | 79.9 |
| `1W` | 569 | 1,269.0 | 67.8 | 18.9 |
| `1M` | 131 | 1,078.5 | 53.0 | 6.3 |

All timeframes satisfy `< 1.5 s` cold and `< 300 ms` warm targets while faithfully enforcing mixed-resolution range honesty (`1m` ends after `2020-12-31`, `2021–2024-04` finest `1H`, `2024-04–2026-08` finest `15m`, `2026-08+` finest `5m`).


---

## 9. Phase 1.2 Backfill: True 1m XAUUSD Data (2021 to Nov 2026)

In Phase 1.2, 32 newly placed files (16 HistData `1m` CSVs plus 16 companion HistData `.txt` metadata logs) were discovered in `C:\Users\hp\Desktop\XauUsd bot\data` relative to the 50-file Phase 1 baseline and hashed into [source_hashes_baseline.json](file:///c:/Users/hp/Desktop/TradingAstra/docs/source_hashes_baseline.json) (**82/82 files verified unchanged before and after import**, `mismatches=0`). All 16 CSVs were imported read-only via [run_initial_import.py](file:///c:/Users/hp/Desktop/TradingAstra/scripts/run_initial_import.py) at `priority = 190` (`America/New_York`, bar `open` convention), bumping `XAUUSD` `data_version` to `2` without re-importing any of the 13 already-loaded Phase 1/1.1 sources.

### 9.1 Discovered New Files & Import Summary

All 16 CSVs use HistData headerless `;`-delimited 6-column format (`YYYYMMDD HHMMSS;O;H;L;C;V`), empirically `60s` (`1m`) bar spacing, `open`-time convention, no `bid`/`ask`/`spread` columns (`spread = NULL`), and `0` in the volume field on `100%` of rows (`non_zero_vols = 0`, `has_volume = 0`, tick volume/unpopulated). Each `.csv` has a paired HistData gap-log `.txt` file (`16,960 B` for 2021 down to `661 B` for 2026-11; not imported).

| Source File | CSV Size (B) | TXT Size (B) | Raw Rows | Active 1m Rows | Quarantined | Quality Score | UTC Range (`open` time) |
|---|---:|---:|---:|---:|---:|---:|---|
| `DAT_ASCII_XAUUSD_M1_2021.csv` | 23,327,436 | 16,960 | 353,446 | 353,386 | 59 (+1 dup) | 77.01 | `2021-01-03T23:00Z .. 2021-12-31T21:58Z` |
| `DAT_ASCII_XAUUSD_M1_2022.csv` | 23,405,448 | 18,522 | 354,628 | 354,568 | 59 (+1 dup) | 78.56 | `2022-01-02T23:00Z .. 2022-12-30T21:57Z` |
| `DAT_ASCII_XAUUSD_M1_2023.csv` | 20,381,592 | 65,733 | 308,812 | 308,752 | 59 (+1 dup) | 69.72 | `2023-01-02T23:00Z .. 2023-12-29T21:57Z` |
| `DAT_ASCII_XAUUSD_M1_2024.csv` | 23,473,032 | 19,363 | 355,652 | 355,592 | 59 (+1 dup) | 79.48 | `2024-01-01T23:00Z .. 2024-12-31T21:57Z` |
| `DAT_ASCII_XAUUSD_M1_2025.csv` | 23,364,726 | 15,531 | 354,011 | 353,951 | 59 (+1 dup) | 79.45 | `2025-01-01T23:00Z .. 2025-12-31T21:57Z` |
| `DAT_ASCII_XAUUSD_M1_202601.csv` | 1,902,582 | 1,157 | 28,827 | 28,827 | 0 | 85.72 | `2026-01-01T23:00Z .. 2026-01-30T21:58Z` |
| `DAT_ASCII_XAUUSD_M1_202602.csv` | 1,810,314 | 1,640 | 27,429 | 27,429 | 0 | 85.61 | `2026-02-01T23:06Z .. 2026-02-27T21:58Z` |
| `DAT_ASCII_XAUUSD_M1_202603.csv` | 2,019,270 | 1,528 | 30,595 | 30,595 | 0 | 87.50 | `2026-03-01T23:00Z .. 2026-04-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202604.csv` | 1,912,416 | 1,281 | 28,976 | 28,976 | 0 | 57.50 | `2026-04-01T04:00Z .. 2026-05-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202605.csv` | 1,902,252 | 1,278 | 28,822 | 28,822 | 0 | 85.72 | `2026-05-01T04:00Z .. 2026-06-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202606.csv` | 1,989,504 | 1,282 | 30,144 | 30,118 | 26 | 82.98 | `2026-06-01T04:00Z .. 2026-07-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202607.csv` | 2,073,324 | 1,282 | 31,414 | 31,138 | 276 | 55.25 | `2026-07-01T04:00Z .. 2026-07-31T20:58Z` |
| `DAT_ASCII_XAUUSD_M1_202608.csv` | 1,942,842 | 1,280 | 29,437 | 29,339 | 98 | 74.35 | `2026-08-02T22:00Z .. 2026-09-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202609.csv` | 2,018,412 | 1,340 | 30,582 | 30,208 | 371 (+3 dup) | 49.84 | `2026-09-01T04:00Z .. 2026-10-01T03:58Z` |
| `DAT_ASCII_XAUUSD_M1_202610.csv` | 2,008,248 | 1,281 | 30,428 | 29,998 | 427 (+3 dup) | 53.00 | `2026-10-01T04:00Z .. 2026-10-30T19:58Z` |
| `DAT_ASCII_XAUUSD_M1_202611.csv` | 965,646 | 661 | 14,631 | 13,799 | 831 (+1 dup) | 53.00 | `2026-11-01T23:00Z .. 2026-11-13T21:58Z` |
| **Total (Phase 1.2)** | — | — | **2,037,834** | **2,035,498** | **2,324** (+12 dup) | — | **`2021-01-03T23:00Z .. 2026-11-13T21:58Z`** |

### 9.2 Timezone, DST, Rewind Anomalies & Seams

- **Monthly Timezone Verification (`2021-01`..`2026-11` vs Exness UTC `M15`/`H1`/`H4`/`M5`):** `America/New_York` (`open` convention) won every year (`corr = 0.968–0.994`; `0.987–0.998` outside DST transition weeks), shifting between `UTC-05:00` (Nov–Mar) and `UTC-04:00` (Apr–Oct). Just as in `2016–2020` (`ADR-012`), HistData's EST/EDT clocks switched on European DST dates (last Sunday of March and last Sunday of October), creating the `19:00..19:58` repeat (`59` `out_of_order` + `1` `duplicate_exact`) on `2021-10-31`, `2022-10-30`, `2023-10-29`, `2024-10-27`, and `2025-10-26`.
- **2026 Rewinds:** Monthly exports `202606`–`202611` contain repeated short 2-minute timestamp rewinds (`13`, `138`, `49`, `187`, `215`, `416` `out_of_order` steps paired with `13`, `138`, `49`, `184`, `212`, `415` `duplicate_conflict` rows + `7` `duplicate_exact`). All `2,029` invalid rewind rows in 2026 were quarantined in SQLite without aborting import.
- **`2020 -> 2021` Seam:** `DAT_ASCII_XAUUSD_M1_2020.csv` ends `2020-12-31T21:58:00Z` (`close = 1897.92`) and `DAT_ASCII_XAUUSD_M1_2021.csv` starts `2021-01-03T23:00:00Z` (`open = 1905.00`): direct `1m -> 1m` gap `262,920s` (`73.03h`), price delta `+$7.08`. The intervening holiday hour and all overlapping coarse sources (`exness_XAUUSD_H1`/`H4`, `mt5_exness_XAUUSD_M15`/`H1`/`H4`, `exness_XAUUSD_M5_180d`) were reconciled automatically (`30` `source_seams` total, zero price discontinuity across `1H`/`15m`/`5m` comparisons).

### 9.3 Updated XAUUSD Coverage & Resolution Distribution

- **Total XAUUSD Parquet rows:** `4,066,152` stored (`4,018,355` active + `47,797` inactive overlapped coarse rows).
- **Active `1m` coverage:** **`3,801,970` active `1m` bars** (`inactive = 0`) spanning `2016-01-03T23:01:00Z .. 2026-11-13T21:58:00Z` across all 11 years (`2016: 353,415`, `2017: 352,360`, `2018: 353,778`, `2019: 352,628`, `2020: 354,291`, `2021: 353,386`, `2022: 354,568`, `2023: 308,752`, `2024: 355,592`, `2025: 353,951`, `2026: 309,249`).
- **Remaining non-1m coverage (`16` short gaps between 1m files):** `5` holiday/year-turn breaks (`1D` for 2016–2020 New Year breaks, `1H` for 2020->2021 New Year break), `10` brief rollover/month boundaries (`15m` for 2021–2026-06, `5m` for 2026-07..2026-11), plus `2026-11-13T21:59Z .. 2026-11-27T19:45Z` served natively at `5m` by `exness_XAUUSD_M5_180d.csv`.

### 9.4 NFP Timezone Proof (2021–2026 & Full 2016–2026)

Updated [nfp_verifier.py](file:///c:/Users/hp/Desktop/TradingAstra/backend/app/ingestion/nfp_verifier.py) with official 2021–2026 BLS release exceptions (including `2025-10` shutdown cancellation, `2025-11-20`, `2026-02-11`, and `2026-07-02`):

- **`2021–2026` (through `2026-11-13`):** **`54/70` (`77.14%`)** — `2021: 10/12`, `2022: 7/12`, `2023: 7/12`, `2024: 11/12`, `2025: 10/11`, `2026: 9/11`. Every failure is explained by either the 4 Good Friday / missing market windows (`2021-04-02`, `2023-03-10`, `2023-04-07`, `2026-04-03`), the 4 known European-DST November lag Fridays (`2021-11-05`, `2022-11-04`, `2023-11-03`, `2024-11-01` peaking at `11:30 UTC`), or 8 normal `±1..69m` gold microstructure peaks.
- **`2016–2026` full span:** **`105/130` (`80.77%`)**.

### 9.5 Phase 1.2 Candle Benchmarks (5,000 Bars over Full 3.80M 1m Dataset)

| Timeframe | Bars Returned | Cold (ms) | Warm (ms) | Cache Size (KB) | Notes |
|---|---:|---:|---:|---:|---|
| `1m` | 5,000 | 147.6 | 119.2 | 0.0 | Direct partition-pruned 1m Parquet scan |
| `5m` | 5,000 | 1,723.4 | 42.0 | 15,363.5 | Sorted SNAPPY (`25k` RGs); 2.2x larger full-history `3.80M -> 764k` build (`NY 17:00` build `1,470.2 ms`) |
| `15m` | 5,000 | 1,021.3 | 35.0 | 5,405.9 | Direct constant-phase `BIGINT` grouping + PyArrow RG pruning |
| `1H` | 5,000 | 887.7 | 23.5 | 1,518.4 | Direct constant-phase (`phase=1800` for `IST 00:00`) + PyArrow RG pruning |
| `4H` | 5,000 | 956.3 | 23.5 | 405.6 | Two-stage adaptive constant-phase pre-agg + PyArrow RG pruning |
| `1D` | 3,384 | 1,010.9 | 26.2 | 84.2 | Two-stage adaptive constant-phase pre-agg + PyArrow RG pruning |
| `1W` | 569 | 996.9 | 23.0 | 16.6 | Two-stage adaptive constant-phase pre-agg + PyArrow RG pruning |
| `1M` | 131 | 1,046.7 | 25.0 | 5.7 | Two-stage adaptive constant-phase pre-agg + PyArrow RG pruning |

## 10. Phase 3 Replay Boundary Behavior & Real-Data Benchmarks

- **`XAUUSD` `1m -> 5m` transition (`2026-11-13`):** Active `1m` coverage ends with bar open `2026-11-13T21:58:00Z` (close `21:59:00Z`, `priority = 190`). Advancing `+1` step crosses the Friday-to-Sunday closure cleanly to the first active `5m` bar at `2026-11-15T23:00:00Z`, emitting both `resolution_changed` (`1m -> 5m`) and `gap_skipped` (`kind = weekend`), and disabling finer timeframes (`1m`) in UI/step logic without fabricating bars.
- **Gap taxonomy during replay:** Any positive gap `(prev_close_utc, next_open_utc)` is classified through `app.validation.gaps.classify_gap` (`weekend`, `holiday`, or `data_gap`), with minor `< 15m` gaps recorded on `state.last_gap` and major gaps surfaced as banners.
- **Observed real-data Replay benchmarks (`XAUUSD`, `3.80M` `1m` rows, `2023-06-15T12:15Z`):**
  - `ReplayEngine.create` initialization (sweep-line index + edge chunk load): `2,658.2 ms` (`~2.66 s`).
  - `1m` native `step_forward(1)` + `tail_candle` (30 steps): avg `0.19 ms`, max `0.40 ms`.
  - `1H` viewed timeframe with `1m` steps + live forming tail (30 steps): avg `0.98 ms`, max `1.79 ms`.
  - Full 12-month `2023` seek + step sweep (`ReplayWindowStore` `max_chunks=6, max_bars=25,000`): steady-state delta `12.62 MB`, peak `15.34 MB` (`cached_bars=5,455`, `cached_chunks=6`).

---

## 11. Phase 3.1: HistData-Only XAUUSD Cleanup, Dual-TZ & Micro-Rewind Audit

### 11.1 Backup, Atomic Purge & Hash Baseline Verification

- **Pre-purge full backup:** Copied `%APPDATA%\TradingAstra\market\` and `%APPDATA%\TradingAstra\db\` to `%APPDATA%\TradingAstra\backups\pre_phase_3_1_20261201_080527\` (`718` files, `92,951,576` bytes; 100% file-count and byte-size verified).
  - **How to restore:** Stop any running Trading Astra / Python sidecar processes, delete or rename active `%APPDATA%\TradingAstra\market\` and `%APPDATA%\TradingAstra\db\`, copy `backups\pre_phase_3_1_20261201_080527\market` and `\db` back to `%APPDATA%\TradingAstra\`, clear `%APPDATA%\TradingAstra\cache\`, and relaunch Trading Astra.
- **Atomic XAUUSD purge (`purge_symbol_market_data("XAUUSD")`):**
  - Removed **`676`** Parquet files, **`6`** candle cache files, **`0`** external quarantine files, **`31`** `data_segments` rows, **`27`** `data_sources` rows, **`3,334`** `validation_issues` rows, **`2,442`** `quarantined_rows` rows, and **`30`** `source_seams` rows; cleared XAUUSD `replay_last_positions` & `chart_prefs`; bumped `XAUUSD` `data_version` (`-> 3` on purge, `-> 4` on re-import).
  - Kept `XAUUSD` instrument registry entry intact; left `EURUSD` (`1` segment, `1H`, `17,295` rows) and `BTCUSD` (`1` segment, `15m`, `17,280` rows) completely untouched.
- **Dual read-only hash baseline ([source_hashes_baseline.json](file:///c:/Users/hp/Desktop/TradingAstra/docs/source_hashes_baseline.json)):**
  - Active folder (`C:\Users\hp\Desktop\TradingAstra\data`, git-ignored via `/data/`): **`42` files** (`21` CSV + `21` `.txt` gap logs), all SHA-256 verified identical before and after import.
  - Archived folder (`C:\Users\hp\Desktop\XauUsd bot\data` under `"archived_sources"`): **`82` files**, all SHA-256 verified unchanged (`0` mismatches).

### 11.2 New Source Folder Inventory (`C:\Users\hp\Desktop\TradingAstra\data`)

- **Format across all `21` CSVs:** Headerless `;`-delimited OHLCV (`YYYYMMDD HHMMSS;open;high;low;close;0`), dot decimal separator, zero-filled `volume = 0`, no spread/bid/ask columns, native `60s` (`1m`) spacing from timestamp deltas, zero extra symbols or non-`1m` files.
- **Complete continuous range:** **`2016-01-03 18:01:00` -> `2026-11-13 16:58:00`** source clock (`2016-01-03T23:01:00Z` .. `2026-11-13T21:58:00Z` UTC). Every year (`2016–2025`) and every `2026` month (`202601–202611`) is present, with every `.csv` and `.txt` file SHA-256 byte-identical to its counterpart in the archived folder.

| File | CSV Size (B) | Raw Rows | Companion `.txt` (Size / Lines) | First Source Row (Excerpt) | Last Source Row (Excerpt) |
|---|---:|---:|---|---|---|
| `DAT_ASCII_XAUUSD_M1_2016.csv` | 23,325,390 | 353,415 | `2016.txt` (57,875 B / 958) | `20160103 180100;1066.30...` | `20161230 164800;...;1151.17` |
| `DAT_ASCII_XAUUSD_M1_2017.csv` | 23,255,760 | 352,360 | `2017.txt` (32,924 B / 543) | `20170102 180100;1150.67...` | `20171229 165800;...;1302.46` |
| `DAT_ASCII_XAUUSD_M1_2018.csv` | 23,349,348 | 353,778 | `2018.txt` (44,819 B / 742) | `20180101 180100;1302.34...` | `20181231 165800;...;1282.305` |
| `DAT_ASCII_XAUUSD_M1_2019.csv` | 23,277,408 | 352,688 | `2019.txt` (102,274 B / 1,696) | `20190101 180000;1282.295...` | `20191231 165800;...;1516.785` |
| `DAT_ASCII_XAUUSD_M1_2020.csv` | 23,387,166 | 354,351 | `2020.txt` (22,017 B / 363) | `20200101 180000;1518.768...` | `20201231 165800;...;1897.918` |
| `DAT_ASCII_XAUUSD_M1_2021.csv` | 23,327,436 | 353,446 | `2021.txt` (16,960 B / 279) | `20210103 180000;1904.998...` | `20211231 165800;...;1829.078` |
| `DAT_ASCII_XAUUSD_M1_2022.csv` | 23,405,448 | 354,628 | `2022.txt` (18,522 B / 305) | `20220102 180000;1828.604...` | `20221230 165700;...;1823.025` |
| `DAT_ASCII_XAUUSD_M1_2023.csv` | 20,381,592 | 308,812 | `2023.txt` (65,733 B / 1,074) | `20230102 180000;1826.837...` | `20231229 165700;...;2062.728` |
| `DAT_ASCII_XAUUSD_M1_2024.csv` | 23,473,032 | 355,652 | `2024.txt` (19,363 B / 319) | `20240101 180000;2062.598...` | `20241231 165700;...;2624.155` |
| `DAT_ASCII_XAUUSD_M1_2025.csv` | 23,364,726 | 354,011 | `2025.txt` (15,531 B / 255) | `20250101 180000;2625.098...` | `20251231 165700;...;4318.379` |
| `DAT_ASCII_XAUUSD_M1_202601.csv` | 1,902,582 | 28,827 | `202601.txt` (1,157 B / 22) | `20260101 180000;4323.698...` | `20260130 165800;...;4891.195` |
| `DAT_ASCII_XAUUSD_M1_202602.csv` | 1,810,314 | 27,429 | `202602.txt` (1,640 B / 30) | `20260201 180600;4817.598...` | `20260227 165800;...;5278.718` |
| `DAT_ASCII_XAUUSD_M1_202603.csv` | 2,019,270 | 30,595 | `202603.txt` (1,528 B / 28) | `20260301 180000;5372.198...` | `20260331 235800;...;4680.655` |
| `DAT_ASCII_XAUUSD_M1_202604.csv` | 1,912,416 | 28,976 | `202604.txt` (1,281 B / 24) | `20260401 000000;4681.578...` | `20260430 235800;...;4626.755` |
| `DAT_ASCII_XAUUSD_M1_202605.csv` | 1,902,252 | 28,822 | `202605.txt` (1,278 B / 24) | `20260501 000000;4626.435...` | `20260531 235800;...;4515.375` |
| `DAT_ASCII_XAUUSD_M1_202606.csv` | 1,989,504 | 30,144 | `202606.txt` (1,282 B / 24) | `20260601 000000;4516.105...` | `20260630 235800;...;3979.865` |
| `DAT_ASCII_XAUUSD_M1_202607.csv` | 2,073,324 | 31,414 | `202607.txt` (1,282 B / 24) | `20260701 000000;3980.635...` | `20260731 165800;...;4042.025` |
| `DAT_ASCII_XAUUSD_M1_202608.csv` | 1,942,842 | 29,437 | `202608.txt` (1,280 B / 24) | `20260802 180000;4081.935...` | `20260831 235800;...;4437.855` |
| `DAT_ASCII_XAUUSD_M1_202609.csv` | 2,018,412 | 30,582 | `202609.txt` (1,340 B / 25) | `20260901 000000;4436.565...` | `20260930 235800;...;4175.575` |
| `DAT_ASCII_XAUUSD_M1_202610.csv` | 2,008,248 | 30,428 | `202610.txt` (1,281 B / 24) | `20261001 000000;4175.025...` | `20261030 155800;...;3875.165` |
| `DAT_ASCII_XAUUSD_M1_202611.csv` | 965,646 | 14,631 | `202611.txt` (661 B / 14) | `20261101 180000;3869.055...` | `20261113 165800;...;3884.355` |
| **Total** | — | **3,804,426** | **21 `.txt` files** | `20160103 180100` | `20261113 165800` |

### 11.3 Approved Policy `1A`: Split Historical Timezone (`America/New_York` 2016–2018, `EST5EDT_EU` 2019–2026)

- **Why split at 2018 / 2019:**
  1. **Source-independent Sunday opens (`Sun_open_UTC`):** Under `America/New_York`, `2016–2018` open cleanly at `22:01` / `23:01` UTC (`18:01 EDT/EST`); under `EST5EDT_EU` (`UTC-05:00` EU winter / `UTC-04:00` EU summer, switching last Sunday of March & October at `01:00 UTC`), `2019–2026` open cleanly at `22:00` / `23:00` UTC (`18:00`).
  2. **October fall-back duplicate signature:** Only `2019–2025` contain the 60 repeated `19:00..19:59` (`-59m`) rows on European fall-back Sundays (`2019-10-27`, `2020-10-25`, `2021-10-31`, `2022-10-30`, `2023-10-29`, `2024-10-27`, `2025-10-26`). `2016–2018` have zero Oct/Nov fall-back repeats (`quar=0`).
  3. **Read-only cross-check vs archived `exness_XAUUSD_H1.csv` (`2020–2026`, UTC):** All `2020–2026` months align at `UTC-05:00` (Nov–Mar, `corr = 0.989–0.998` outside switch weeks) and `UTC-04:00` (Apr–Oct, `corr = 0.949–0.999` outside switch weeks). Switching `2026-03` and `2026-10` from `America/New_York` to `EST5EDT_EU` improves `2026-03` H1 correlation from `0.3901` (`MAE $11.276`) to **`0.9920`** (`MAE $0.551`) and `2026-10` from `0.7450` (`MAE $1.765`) to **`0.9982`** (`MAE $0.297`).
  4. **Updated NFP Proof (`2016–2026`, `scripts/verify_nfp_timezones.py`):** **`111/130` (`85.38%`)** exact-minute `12:30` / `13:30 UTC` spikes (`0` DST-hour errors across all 11 years!):
     - `2016: 12/12 (100.0%)` | `2017: 10/12 (83.33%)` | `2018: 12/12 (100.0%)` | `2019: 11/12 (91.67%)` | `2020: 7/12 (58.33%)` | `2021: 11/12 (91.67%)` | `2022: 8/12 (66.67%)` | `2023: 8/12 (66.67%)` | `2024: 12/12 (100.0%)` | `2025: 10/11 (90.91%)` | `2026: 10/11 (90.91%)`.
     - Early-November NFP releases between EU & US DST switches (`2019-11-01`, `2021-11-05`, `2022-11-04`, `2023-11-03`, `2024-11-01`) all now match exact `12:30 UTC` (`+0m PASS`).

### 11.4 Empirical Rule `2B` Test & Recovered vs Quarantined Counts

- **Pre-decision benchmark vs read-only `exness_XAUUSD_M5_180d.csv` (`202606–202611`):** Across all `743` changed `5m` buckets containing `-60s` conflict pairs where one row is flat (`high == low`) and the other has `high > low`, non-flat strictly beat flat on every metric:
  - vs Exness Bid: **High `99.0%`** (`194 vs 2`, `547` ties), **Low `65.9%`** (`110 vs 57`, `576` ties), **Close `83.7%`** (`144 vs 28`, `571` ties)
  - vs Exness Mid: **High `99.0%`** (`194 vs 2`), **Low `63.3%`** (`105 vs 61`), **Close `82.6%`** (`142 vs 30`), **Combined HLC `82.4%`** (`346 vs 74`, `323` ties)
- **Applied behavior (`MICRO_REWIND_WINDOW = 10m`, never altering prices):**
  - `2019–2025` (annual Oct `-59m` repeat): per year, `10` monotonic pre-repeat pairs buffered, `1` exact duplicate deduplicated before cutoff + `11` exact duplicates skipped (`exact_duplicates = 11`), `48` out-of-order rows quarantined (`outside_window_ooo = 49` buffered cutoff events yielding `48` SQLite `out_of_order` quarantined rows per year = **`336`** total quarantined + **`84`** exact duplicates skipped across `2019–2025`).
  - `202606–202611` (`-60s` rewinds): recovered **`879`** unmodified non-flat `1m` bars (`0` flat-over-non-flat promotions), kept chronological first on remaining conflicts, and quarantined **`2,036`** conflicting duplicate rows (`202607` & later also include `12` triple-row timestamps):

| Month CSV | Valid 1m Bars | Rewinds Reordered | Quarantined Conflicts | Non-Flat Promoted (`2B`) | First Kept vs Flat | Both Flat | Neither Flat |
|---|---:|---:|---:|---:|---:|---:|---:|
| `202606` | 30,118 | 13 | 26 | 13 | 10 | 0 | 3 |
| `202607` | 31,138 | 138 | 276 | 124 | 114 | 0 | 26 |
| `202608` | 29,339 | 49 | 98 | 44 | 42 | 0 | 12 |
| `202609` | 30,208 | 187 | 374 | 162 | 141 | 0 | 41 |
| `202610` | 29,998 | 215 | 430 | 185 | 162 | 0 | 49 |
| `202611` | 13,799 | 416 | 832 | 351 | 291 | 0 | 107 |
| **Total (`202606–11`)** | **164,600** | **1,018** | **2,036** | **879** | **760** | **0** | **238** |

### 11.5 Re-Import Validation Report (`3,801,970` Active `1m` Bars, `priority = 200`, `spread = NULL`)

- **XAUUSD Store State:** `21` active `1m` segments (`inactive = 0`), `20` `1m -> 1m` contiguous source seams (`gap_seconds` `120..263,580s`, `overlap_bars = 0`), `2,372` total quarantined rows (`2,036` `Conflicting duplicate`, `336` `Out-of-order`), `EURUSD` (`17,295` `1H`) & `BTCUSD` (`17,280` `15m`) untouched.
- **Aggregate `validation_issues` across XAUUSD:**
  - `gap_expected_weekend`: `21` source summary records (`516` closures)
  - `gap_known_source`: `21` source summary records (`4,612` bars documented in HistData `.txt` logs)
  - `gap_expected_holiday`: `6` (`6` closures across `2018–2021`, `2024–2025`)
  - `gap_unexplained`: `190` gaps (`65,309` missing bars)
  - `zero_range_streak`: `9` streaks (`101` bars)
  - Outliers (`12` warnings total — kept intact, never altered):
    - `extreme_range_outlier` (`5`): `2016-09-02T12:30Z` (`23.40`), `2021-08-08T22:57Z` (`46.54`), `2023-05-03T22:00Z` (`32.73`), `2026-03-24T11:01Z` (`68.81`), `2026-09-04T12:30Z` (`82.16`)
    - `price_jump_outlier` (`7`): `2020-03-15T22:00Z` (`34.45`), `2021-08-08T22:57Z` (`45.47`), `2022-02-27T23:00Z` (`32.77`), `2025-04-22T22:00Z` (`60.23`), `2025-05-11T22:00Z` (`50.37`), `2026-04-12T22:00Z` (`76.80`), `2026-09-04T12:30Z` (`69.17`)

| Year | Active `1m` Bars | Quarantined | Weighted Score | Known `.txt` / Wkd / Hol | Unexplained Gaps (Count / Bars) | Biggest Unexplained Gap (UTC) |
|---:|---:|---:|---:|---|---|---|
| `2016` | 353,415 | 0 | 79.90 | 544 / 41 / 0 | 34 / 5,014 | `73.05h` (`4,382` bars) `2016-03-24T20:58Z -> 03-27T22:01Z` |
| `2017` | 352,360 | 0 | 86.48 | 410 / 42 / 0 | 10 / 610 | `5.03h` (`301` bars) `2017-02-20T17:59Z -> 02-20T23:01Z` |
| `2018` | 353,778 | 0 | 81.59 | 464 / 47 / 1 | 15 / 5,891 | `73.03h` (`4,381` bars) `2018-03-29T20:59Z -> 04-01T22:01Z` |
| `2019` | 352,628 | 48 | 75.33 | 888 / 50 / 1 | 33 / 5,847 | `73.03h` (`4,381` bars) `2019-04-18T20:58Z -> 04-21T22:00Z` |
| `2020` | 354,291 | 48 | 76.20 | 270 / 49 / 1 | 10 / 7,023 | `73.02h` (`4,380` bars) `2020-04-09T20:59Z -> 04-12T22:00Z` |
| `2021` | 353,386 | 48 | 77.12 | 227 / 49 / 1 | 10 / 7,102 | `73.02h` (`4,380` bars) `2021-04-01T20:59Z -> 04-04T22:00Z` |
| `2022` | 354,568 | 48 | 78.67 | 249 / 49 / 0 | 14 / 5,954 | `73.03h` (`4,381` bars) `2022-04-14T20:58Z -> 04-17T22:00Z` |
| `2023` | 308,752 | 48 | 69.84 | 885 / 54 / 0 | 41 / 11,769 | `74.03h` (`4,441` bars) `2023-04-06T20:58Z -> 04-09T23:00Z` |
| `2024` | 355,592 | 48 | 79.64 | 244 / 50 / 1 | 12 / 5,648 | `73.03h` (`4,381` bars) `2024-03-28T20:58Z -> 03-31T22:00Z` |
| `2025` | 353,951 | 48 | 79.56 | 238 / 46 / 1 | 6 / 5,226 | `73.03h` (`4,381` bars) `2025-04-17T20:58Z -> 04-20T22:00Z` |
| `2026` | 309,249 | 2,036 | 70.69 | 193 / 39 / 0 | 5 / 5,225 | `73.03h` (`4,381` bars) `2026-04-02T20:58Z -> 04-05T22:00Z` |

### 11.6 Phase 3.1 Verification: Coverage, Anchors, Benchmarks & Replay

- **`/chart/coverage` & Resampling:** All 10 timeframes (`1m..1M`) show `"available"` with `0` `unavailable_ranges` across `2016–2026`; `anchor_mismatch = False`, `spread = None`, and `native_resolution = "1m"` on `1H` (`66,785` bars), `4H` (`17,153` bars), `1D` (`2,805` NY `17:00` / `3,373` IST `00:00`), `1W` (`567` bars), and `1M` (`131` bars).
- **Spot checks (`NY 17:00` 1D):** `2020-03` COVID crash (`1451.15..1703.32`); `2022-05` FOMC 50bp (`1861.30..1909.63`); `2022-06` FOMC 75bp (`1807.25..1857.42`); `2022-11` FOMC 75bp (`1616.48..1681.72`).
- **Updated Phase 3.1 Candle Benchmarks (`scripts/benchmark_candles.py --symbol XAUUSD --limit 5000`):**

| Timeframe | Bars | Cold (ms) | Warm (ms) | Cache Size (KB) | Target Check |
|---|---:|---:|---:|---:|---|
| `1m` | 5,000 | 460.0 | 205.9 | 0.0 | Cold `< 1.5s`, Warm `< 300ms` |
| `5m` | 5,000 | **1,241.1** | 20.8 | 15,280.5 | Down from `1,771.2 ms` via sparse-col fast path |
| `15m` | 5,000 | 670.0 | 24.0 | 5,375.3 | Cold `< 1.5s`, Warm `< 300ms` |
| `1H` | 5,000 | 958.0 | 33.5 | 1,509.5 | Cold `< 1.5s`, Warm `< 300ms` |
| `4H` | 5,000 | 833.5 | 35.7 | 402.9 | Cold `< 1.5s`, Warm `< 300ms` |
| `1D` | 3,373 | 866.1 | 29.0 | 83.2 | Cold `< 1.5s`, Warm `< 300ms` |
| `1W` | 567 | 747.1 | 21.2 | 16.1 | Cold `< 1.5s`, Warm `< 300ms` |
| `1M` | 131 | 712.9 | 24.2 | 5.3 | Cold `< 1.5s`, Warm `< 300ms` |

- **Replay & UI Verification:** Verified `1m` step (forward/backward) and `play`/`pause`/`stop` in both `2018-06-15T12:30Z` and `2025-06-06T12:30Z` (`native = 1m`, `spread = None`); synthetic mixed-resolution (`1m -> 5m`) transitions remain verified in `test_replay_engine.py`, `test_replay_no_lookahead.py`, and `test_replay_api.py`. Electron UI smoke check confirmed `Chart` (`Native coverage: 2016-2026: 1m`) and `Data Library` (`21` segments, no Exness) render with `0` console errors and `0` orphan processes.
