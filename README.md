<div align="center">

# 🛰️ Rajasthan Imagery Explorer

**Browse, compare and download Sentinel-2 imagery over Rajasthan, detect and monitor change, and email the report.**

[![CI](https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis/actions/workflows/ci.yml/badge.svg)](https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-C2410C.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A5%2020.9-2F7D5B?logo=nodedotjs&logoColor=white)](.nvmrc)
[![Data](https://img.shields.io/badge/Data-Copernicus%20Sentinel--2-0B5FA5)](https://dataspace.copernicus.eu/)

Next.js 14 · TypeScript · Tailwind · MapLibre GL JS · Zustand · Radix UI · zod · Nodemailer · Supabase (optional)

[Features](#-features) · [Quick Start](#-quick-start) · [Configuration](#️-configuration) · [Analysis tools](#-analysis-tools) · [Monitoring](#-urban-change-monitoring) · [Access & accounts](#-access--accounts) · [Deploy](#-deploy-to-vercel) · [Troubleshooting](#-troubleshooting)

</div>

> **Zero-setup demo.** With defaults the app runs on an in-memory mock catalogue: no keys, database or backend. Set `NEXT_PUBLIC_DATA_SOURCE=cdse` for live Copernicus imagery.

---

## ✨ Features

| | Feature | What you get |
| :-: | --- | --- |
| 🔎 | **Search & imagery** | District → Tehsil → ILR cascade, date presets and calendar, cloud slider, true / false colour / NDVI. One card per acquisition day with cloud %, coverage % and scene id. Native-resolution 512 px tiles (bicubic, up to z15) clipped to the area; OpenFreeMap basemap with an Esri satellite switcher; light / dark themes. |
| ⬇️ | **Downloads** | PNG preview (all roles); GeoTIFF visual (8-bit) and analysis (FLOAT32 bands) for SSO; Copernicus Browser deep links. Up to 2500 px per side (guest PNG 1024 px). |
| 🔍 | **Change detection** | Compare two dates: Swipe, Changes map, Stats, Events, AI Summary, exports, and a **probe** that explains why a point did or didn't change. |
| 🏙️ | **Urban monitoring** | SSO-only watch areas checked automatically by a daily cron: events, before/after evidence, review workflow, email digests. |
| 🧭 | **Map inspector** | Click anywhere for coordinates, tehsil/district, field and change facts, NDVI sample and external links. |
| ✏️ | **Draw & analyze** | Draw a polygon, rectangle or circle (≤ 100 km²), get stats, run change detection on it, save and export it. |
| 🌾 | **Fields & crops** | SSO-only parcel boundaries with a 12-month cropping pattern. |
| 🛰️ | **High-resolution imagery** | SSO-only NRSC Bhoonidhi LISS-IV scenes (5.8 m) with a swipe against Sentinel-2. |
| 🤖 | **AI summary** | SSO-only Gemini briefing of a comparison (English or हिन्दी). |
| 📧 | **Email report** | One click emails top events, stats, summary, change map, CSV and a link that reopens the analysis. |
| 🔐 | **Access & roles** | Landing page, shared-credential sign-in, limited guest role, request-access form, profile, preferences, saved queries. |

---

## 🚀 Quick Start

> Requires **Node ≥ 20.9** (`.nvmrc` pins 20).

```bash
git clone https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis.git
cd rajasthan_satellite_imagery_analysis
npm install
cp .env.example .env.local     # PowerShell: Copy-Item .env.example .env.local
npm run dev                    # http://localhost:3000
```

<details>
<summary><b>Scripts</b></summary>

```bash
npm run verify            # typecheck + lint + test + build (what CI runs)
npm run build / start     # production build / serve it
npm run lint / typecheck / test
npm run email:preview     # render email fixtures to .email-preview/
npm run email:test        # send one test report to EMAIL_TEST_RECIPIENT
npm run auth:new-user     # mint an SSO entry: password printed once, JSON for SSO_USERS
npm run auth:hash         # hash a password for an existing SSO_USERS entry
npm run docs:permissions  # regenerate the capability table from lib/auth/permissions.ts
npm run validate:boundaries                 # validate boundary counts, tiling, area
npx tsx scripts/fetch-districts-41.ts       # legacy OSM-based district refresh (not part of the build)
node scripts/smoke.browser.cjs              # headless smoke test (needs Chrome)
node scripts/verify-swipe-basemap.browser.cjs / verify-inspector-fields.browser.cjs / sharpness.browser.cjs
```

</details>

---

## 🏗️ Architecture

```mermaid
flowchart LR
    UI["Next.js UI<br/>MapLibre · Zustand"] --> AD{"dataAdapter"}
    AD -->|"mock (default)"| MOCK["Mock catalogue"]
    AD -->|"cdse"| API["API routes<br/>scenes · imagery · tiles · compare · monitor"]
    API --> SH["Copernicus<br/>STAC + Process API"]
    API --> GEM["Gemini (optional)"]
    API --> SMTP["SMTP / Resend"]
    API --> SB[("Supabase (optional)")]
    API --> CACHE[("LRU + TTL cache")]
    CRON["Vercel cron (daily)"] --> API
    BND[("Boundary GeoJSON")] --> UI
```

All Copernicus, Gemini, email and Supabase calls are **server-side**; the browser never sees a credential. Swapping the data source means swapping the `dataAdapter` singleton.

**Outbound access** (for firewalls and government hosting):

| Service | From | Used for | Needed |
| --- | --- | --- | --- |
| `identity.dataspace.copernicus.eu`, `sh.dataspace.copernicus.eu` | server | token, search, renders, Sentinel-1, DEM | yes (live) |
| OpenFreeMap, Esri World Imagery, Nominatim | browser | basemaps, address search | yes (or self-host) |
| ESA WorldCover and Fields of the World (`data.source.coop`) | server | land-cover prior, field parcels | optional |
| Google Gemini API | server | AI summary | optional |
| SMTP host or Resend | server | emails | optional |
| `<project>.supabase.co` | server | saved data, monitoring | optional |
| `challenges.cloudflare.com` | browser + server | Turnstile | optional |

---

## ⚙️ Configuration

`.env.example` is the source of truth and mirrors `lib/env.ts` (validated by zod; missing server vars give a clear error). 🔒 = secret.

| Area | Variable | Default | Purpose |
| --- | --- | --- | --- |
| Core | `NEXT_PUBLIC_DATA_SOURCE` | `mock` | `mock` or `cdse` |
| Core | `NEXT_PUBLIC_SITE_URL` | n/a | Canonical URL for email links, no trailing slash |
| Core | `CDSE_CLIENT_ID` / `CDSE_CLIENT_SECRET` 🔒 | n/a | Copernicus OAuth client (required for `cdse`) |
| Core | `CDSE_TOKEN_URL` / `CDSE_SH_BASE_URL` / `CDSE_WMTS_INSTANCE_ID` | defaults / unset | Overrides, legacy WMTS |
| Limits | `MAX_AOI_KM2` | `70000` | Reject larger areas before spending quota |
| Limits | `IMAGERY_CACHE_TTL_SECONDS` | `86400` | In-memory cache TTL |
| Limits | `RATE_LIMIT_PER_MIN` / `RATE_LIMIT_TILES_PER_MIN` | `30` / `240` | Per-IP limits |
| Limits | `DAILY_RENDER_BUDGET` | `3000` | Daily render cap per instance (`0` = off) |
| Limits | `COMPARE_MAX_PX` / `COMPARE_RATE_LIMIT_PER_MIN` | `1500` / `6` | Analysis grid cap, analyze limit |
| Limits | `PER_ANALYSIS_PU_LIMIT` | `700` | Processing-unit cap per analysis (`0` = off) |
| Limits | `TILE_CACHE_DIR` | unset | Disk tile cache (auto-off on Vercel) |
| Detection | `CHANGE_RULES` / `CHANGE_ENGINE` | `fused` / `v1` | `legacy`, `fused` or `ml`; engine applies to `legacy` |
| Detection | `S1_ENABLED` / `S1_WINDOW_DAYS` | `true` / `6` | Sentinel-1 evidence and its ± day window |
| Detection | `WORLDCOVER_ENABLED` | `true` | ESA WorldCover 2021 prior |
| Detection | `SHARPEN_SWIR` | `false` | Opt-in SWIR sharpening (changes the compare cache key) |
| Detection | `ML_MODEL_PATH` | `artifacts/ml/model.json` | Model for `CHANGE_RULES=ml` |
| Tools | `DRAW_MAX_KM2` / `DRAW_MAX_BBOX_KM` / `DRAW_MAX_VERTICES` | `100` / `25` / `500` | Drawn-shape limits (check `.env.example`) |
| Tools | `FIELDS_MAX_KM2` / `FIELDS_MAX_COUNT` | `25` / see `.env.example` | Fields selection caps |
| AI | `GEMINI_API_KEY` 🔒 | unset | Enables the Summary tab |
| AI | `GEMINI_MODEL` / `AI_SUMMARY_RATE_LIMIT_PER_MIN` | `gemini-2.5-flash` / `5` | Model (must be in the key's ListModels), limit |
| Email | `EMAIL_PROVIDER` / `EMAIL_FROM` | `console` / n/a | `console` (dev only), `smtp` or `resend`; sender must match the SMTP user |
| Email | `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` | n/a | SMTP settings |
| Email | `SMTP_PASS` / `RESEND_API_KEY` 🔒 | n/a | Provider secret |
| Email | `EMAIL_FIXED_RECIPIENT` 🔒 / `EMAIL_ALLOW_ANY_RECIPIENT` | unset / `false` | Pins reports to one address; leave typed mode off in production |
| Email | `EMAIL_DAILY_CAP` / `EMAIL_RATE_LIMIT_PER_ADDRESS_PER_DAY` / `EMAIL_RATE_LIMIT_PER_IP_PER_DAY` | `80` / `3` / `10` | Quotas (UTC day, per instance) |
| Email | `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` 🔒 | unset | Optional CAPTCHA, **both or neither** |
| Email | `EMAIL_TEST_RECIPIENT` | unset | Target for `npm run email:test` |
| Auth | `AUTH_REQUIRED` | `true` in prod, `false` in dev | Gate every route behind the session cookie |
| Auth | `SESSION_SECRET` 🔒 | n/a | HS256 secret, 32+ chars; rotating it signs everyone out |
| Auth | `SSO_USERS` 🔒 | unset | JSON array of shared-credential users (`npm run auth:new-user`) |
| Auth | `GUEST_ENABLED` / `AUTH_GUEST_PER_IP_PER_HOUR` | `true` / `20` | Guest sessions and quota |
| Auth | `SESSION_TTL_GUEST_HOURS` / `SESSION_TTL_SSO_HOURS` | `12` / `168` | Session lifetimes |
| Auth | `ACCESS_REQUEST_PER_IP_PER_DAY` / `ACCESS_REQUEST_DAILY_CAP` | `3` / `10` | Access-request quotas (cap `0` hides the form) |
| Data | `SAVED_QUERIES_STORE` | `auto` | `auto` (Supabase if configured, else browser), `local`, `supabase` |
| Data | `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` 🔒 | unset | Server-only Supabase access |
| Monitoring | `CRON_SECRET` 🔒 | n/a | Bearer secret the Vercel cron sends; **required in production** |
| Monitoring | `MONITOR_ENABLED` / `MONITOR_TIME_BUDGET_SECONDS` | `true` / `240` | Kill switch, seconds per invocation |
| Monitoring | `MONITOR_MAX_AREAS_PER_INVOCATION` / `MONITOR_MAX_EVENTS_PER_RUN` | `2` / `150` | Areas per cron call, stored events per run |
| Monitoring | `MONITOR_EMAIL_DAILY_CAP` / `MONITOR_MAX_RENDERS_PER_DAY` | `3` / `40` | Digests per day, renders per day |

On Vercel mark secrets **Sensitive**, keep `NEXT_PUBLIC_*` as **Config**, paste values **without quotes**, and redeploy after every change.

### Connect Copernicus (free)

1. Register at [dataspace.copernicus.eu](https://dataspace.copernicus.eu/).
2. Open the dashboard (<https://shapps.dataspace.copernicus.eu/dashboard/>) → User settings → **OAuth clients** → Create.
3. Copy the client ID and secret (the secret is shown once) into `.env.local` and set `NEXT_PUBLIC_DATA_SOURCE=cdse`.
4. Restart and open `/api/health/cdse`. You want `{"status":"ok"}`.

**Quota:** renders are metered in processing units (PU). In our testing a tile is ~0.14 PU, a browsing session ~8 to 12 PU, a tehsil GeoTIFF ~2 to 3 PU, an analysis is 2 renders. Check your real allowance in the dashboard. The app protects it with caching, a zoom band, empty-tile short-circuits, `MAX_AOI_KM2`, rate limits and `DAILY_RENDER_BUDGET`.

---

## 🗺️ Administrative boundaries

Districts and tehsils come from the prepared 2026 dataset in `data/admin/` (preparation notes in [docs/admin-data.md](docs/admin-data.md)):

| File | Content |
| --- | --- |
| `rajasthan_admin_master.json` / `.csv` | 41 districts and **424 tehsils**, English + Hindi names, LGD / Census codes |
| `districts_41_derived.geojson` | 41 district polygons **derived** by dissolving Census 2011 sub-district polygons into the current structure |
| `tehsils_census2011_matched.geojson` | **313** tehsil polygons (Census 2011, matched by name, `census2011_historic`) |
| `rajasthan_outline.geojson` | State outline |

- Counts are computed from the files, never hard-coded.
- **111 tehsils** were created or re-delineated after 2011 (`pending_official_boundary`): they are listed with a "Boundary pending" note but cannot be analysed. Select the district or draw an area.
- Historic tehsil polygons may be larger than today's tehsil; the per-tehsil breakdown in Stats says "N of M tehsils have boundaries".
- District borders are derived, so they can be off by an old tehsil's width where a border cuts through one. **Khandar** (Sawai Madhopur) is in the Census data but missing from the master sheet; confirm with the data owner.
- Legacy Census-era ids in saved queries, shapes and links are mapped to current ids by name normalisation; ids that no longer exist answer "This area no longer exists in the current (2026) boundary dataset".

**Official layer:** replace both layers offline when the state GIS data arrives:

```bash
npm run build
node .test-build/scripts/import-official-boundaries.js \
  --districts official_districts.geojson --tehsils official_tehsils.geojson \
  --mapping mapping.json [--crs EPSG:4326|EPSG:3857] [--dry-run]
```

It validates geometry and the expected 41 / 424+ units, matches names to the master, fixes winding, writes `boundary_status: "official"`, prints a diff and **refuses to overwrite on any error**.

*Administrative boundaries: Local Government Directory (Ministry of Panchayati Raj) and Census of India 2011 via ramSeraph/indian_admin_boundaries (CC0 1.0) and india-geodata (CC BY 4.0).*

---

## 🔍 Analysis tools

### Change detection

**Use it:** search an area → arm **Compare** in the scene strip → pick **A** and **B** (the server orders them) → **Analyze**. Needs live data (`cdse`). Guests run tehsil / ILR at default tuning (3/day); SSO adds district level, tuning, exports (50/day).

| Tab | What it shows |
| --- | --- |
| **Swipe** | Date A left, date B right (or the satellite basemap, labelled as a different date) |
| **Changes** | Classified overlay, per-class toggles, opacity, *Boost visibility*, PNG / GeoTIFF export |
| **Stats** | Totals, class and per-tehsil tables, **Method & settings** card (resolution, valid data, scenes, rules mode, SAR, WorldCover, thresholds), CSV |
| **Events** | Surviving patches with sub-labels (e.g. *likely harvest*), confidence tiers (default Medium+), map markers and popups, GeoJSON |
| **Summary** | AI briefing (below) |

Results are cached; if the cache expired the server recomputes from the parameters, so tabs and exports keep working. A single-grid analysis is used (capped by `COMPARE_MAX_PX`): for full 10 m detail choose a tehsil or draw an area up to 100 km². The Method card shows the resolution and a hint when the grid is coarser than 10 m.

**Pipeline:** fetch NDVI / MNDWI / NDBI per date (clouds, shadows, no-data masked) → classify → gentle despeckle → minimum patch (**0.05 ha**) → statistics, per-tehsil zonal stats, events. A side with < 95 % usable coverage triggers a wider-window **coverage rescue**. Diagnostic layers: **Coverage** (analysed / A missing / B missing / cloud), **Magnitude** (raw Δ values); boundary-hugging patches are flagged **edge**.

| Rule | Class |
| --- | --- |
| ΔMNDWI ≥ +0.20 and MNDWI(after) > 0 | Water gain |
| ΔMNDWI ≤ −0.20 and MNDWI(before) > 0 | Water loss |
| ΔNDVI ≤ −0.15 | Vegetation loss |
| ΔNDVI ≥ +0.15 | Vegetation gain |
| ΔNDBI ≥ +0.10 and ΔNDVI ≤ −0.05 | Bare / built-up increase |

Thresholds live in `lib/analysis/config.ts`. **Sensitivity** scales them: low ×1.5, medium ×1, high ×0.7, very high ×0.5, **Auto** (3× the scene's own robust noise, with floors). The v2 engine then rescales each index by its measured noise, so the Method card always shows the values actually applied. They are heuristics: events are places to check, not confirmed changes.

**Tuning thresholds (SSO).** *Stats → Method & settings → Thresholds used* is editable: sliders bounded by server clamps (ΔNDVI 0.03–0.40, ΔMNDWI 0.05–0.50, ΔNDBI 0.03–0.30, guard −0.30–0), presets fill them, any edit marks the run **Custom**, and nothing applies until **Re-run**. Histograms with draggable markers show live counts and a likely-noise warning above ~5 % of pixels. Re-runs re-classify from cached index rasters (no new Copernicus renders). Custom runs are labelled "Custom thresholds" in Stats, exports, emails and the AI summary.

| Threshold | Plain words | Risk of going very low |
| --- | --- | --- |
| Water gain ΔMNDWI | pixel became wetter (ponds, floods) | wet mud and irrigation sheen count as water |
| Water loss ΔMNDWI | used to be water, dried | seasonal drying floods the map |
| Vegetation loss ΔNDVI | green cover dropped (clearing, harvest) | crop rotation flags everywhere |
| Vegetation gain ΔNDVI | new green appeared | seasonal green-up dominates |
| Bare / built-up ΔNDBI | bare or built surface grew | ploughed fields look like construction |
| Advanced guards | vegetation must also drop; suppress open water; B must really look like water / A must have been water | dry-soil and damp-field false alarms return |

**Probe.** The inspector's **Probe at native 10 m** classifies a ~480 m window and answers: *kept* (class, patch size, confidence), *below minimum patch*, *below thresholds* (deltas vs thresholds), *cloud / missing data*, or *no change*, with a one-click re-run at higher sensitivity or smaller patches. Probes are metered like NDVI samples and cached per point.

**Rules and confidence.** `CHANGE_RULES` (default **fused**) picks the classifier: `legacy` (thresholds above), `fused` (patches scored against Sentinel-1, ESA WorldCover and a Copernicus DEM shadow mask; confidence 0–100, high ≥ 75, medium ≥ 55) or `ml` (softmax model from `npm run features` + `python ml/train.py`; without a model the API fails with `CDSE_ML_MODEL_MISSING`). Layers that are unavailable fall back to optical-only.

**AI summary.** Create a key in [Google AI Studio](https://aistudio.google.com/) → `GEMINI_API_KEY`; check `/api/health/gemini`. The model narrates the computed numbers only and must not invent places or causes. You choose whether to attach three small preview images (a failure offers **Try without images**). Output is schema-validated, cached and labelled AI-generated. **Privacy:** statistics and optional images of public Sentinel-2 data go to Gemini from the server; no user data. Free-tier data terms differ from paid terms.

### Map inspector

Click or tap the map (or use **Inspect map centre** + Enter; **Esc** closes) for one card: a desktop popup or phone bottom sheet. A change event beats a field parcel, which beats an empty spot. Sections appear only with content: **Location** (coordinates with copy, place, district / tehsil, *Select this tehsil / district*), **Field** (area, confidence, cropping class with NDVI sparkline), **Change** (event facts plus the probe verdict), **Imagery** (*Sample NDVI here*, daily quota) and links to Copernicus Browser and Google Maps. It only reads what is on the map.

### Draw & analyze

Draw a **polygon, rectangle or circle**, name it, and analyse it: area ≤ `DRAW_MAX_KM2` (100), bounding-box side ≤ `DRAW_MAX_BBOX_KM` (25), ≤ `DRAW_MAX_VERTICES`, one valid polygon inside Rajasthan (validated server-side). Live feedback shows area, perimeter and the exact reason when a limit is hit.

- **Stats:** geometry, overlapped districts / tehsils, a latest clear Sentinel-2 snapshot (indices, histogram, preview), a 12-month NDVI series, and **Run change detection on this shape**.
- **Save:** guests 5 in this browser; SSO up to 100 per profile (Supabase, browser fallback).
- **Export / import:** GeoJSON for all; KML and zipped Shapefile for SSO; GeoJSON and zipped Shapefile import goes through the same limits.
- Deep links and emails reference a custom shape only when SSO has saved it; otherwise the GeoJSON is attached.

### Fields & crops (SSO)

Loads real field parcels from [Fields of the World](https://fieldsoftheworld.org/) for the current view (≤ 25 km²), server-side. **Use it:** zoom in → choose **Agri year**, **Analysis scope** and **Min confidence** → **Load fields** → **Run cropping pattern**.

- 12 monthly NDVI composites per parcel give *Fallow, Kharif only, Rabi only, Double-cropped, Zaid, Evergreen* or *Unclassified*, optionally with curve **groups**, plus a PU estimate against `PER_ANALYSIS_PU_LIMIT`.
- The map is coloured by Pattern / Group / Confidence; legend chips isolate one class; charts show mean NDVI by pattern and group; clicking a parcel opens the inspector.
- **Limits:** Rajasthan publishes 2024–25 and 2025–26 boundaries only (2026–27 loads 0 fields and says so); 2026–27 is provisional (fallow / kharif withheld). Classes are NDVI heuristics, not agronomic truth.

### High-resolution imagery (SSO)

The layers panel shows [NRSC Bhoonidhi](https://bhoonidhi.nrsc.gov.in/) **LISS-IV** scenes (5.8 m, false colour) ingested for the selected area, with opacity and **Swipe vs Sentinel-2**. Scenes arrive through a separate Python pipeline (`vhr/`, see [vhr/README.md](vhr/README.md), run outside Vercel by `.github/workflows/vhr-ingest.yml`) that clips, stretches and tiles each scene into a **private** Supabase bucket. The browser never talks to Bhoonidhi or Storage: `/api/vhr/scenes` and `/api/vhr/tiles/…` proxy server-side after the `vhr.view` check.

**Request imagery** emails the administrators the selection as an `aoi.geojson` attachment (shares the access-request abuse limits; nothing stored). *Attribution wording and licence terms are pending confirmation with NRSC.*

---

## 🏙️ Urban change monitoring

**SSO only.** Automatic watch areas for built-up growth and other land-cover change. A daily Vercel cron calls `/api/cron/monitor` (checked with `Authorization: Bearer <CRON_SECRET>`, constant-time), claims due areas through the `claim_due_watch_areas` lease function, analyses each at native 10 m with the existing engine, de-duplicates patches, stores evidence and emails one digest per run. Defaults: five 9 km squares around Jaipur, Jodhpur, Udaipur, Kota and Bikaner, checked every 14 days.

**How a run works**

1. **Search** Sentinel-2 L2A scenes over the last `cadence_days + 10` days; take the newest with ≤ 20 % cloud. No newer scene than `last_scene_date` → `skipped` (no renders), re-check in 2 days.
2. **Baseline:** the clearest scene closest to scene B − `baseline_days` (±10 days). **Same season last year (365 days)** avoids most crop-cycle noise.
3. **Analyse** the polygon at its preset, minimum patch and classes. < 70 % valid data or no render budget skips the run (`LOW_COVERAGE` / `BUDGET`).
4. **Events:** patches match existing events by overlap (IoU ≥ 0.4 or centroid within 30 m). Matches update *times seen* (distinct scene dates only, so re-running the same dates is idempotent); new patches become `new`; false positives stay suppressed. Writes are batched (rbush index, chunks of 100); at most `MONITOR_MAX_EVENTS_PER_RUN` are stored (the rest counted in `stats.events_below_cap`); a run out of time after one chunk finishes `partial`.
5. **Finish early, then evidence and digest:** the run is finalised as soon as events are stored; evidence and emails continue within the budget and are retried on the next pass.
6. **Failures** back off `min(2^n h, 48 h)`; after 5 in a row the area is disabled with one admin notice. Manual runs never change the schedule or failure counter. A 15-minute lease prevents double runs; stale locks clear automatically and **Release lock** is available.

**Sidebar workflow.** Urban monitoring is the rail item directly below Layers (no second map or monitoring page). It is disabled until a comparison completes, with "Compare two dates to unlock urban monitoring"; guests see the SSO lock. `MONITOR_UNLOCK_MODE=always` unlocks it immediately. The panel has **Overview | Events | Areas | Runs | Settings**, compact cards, filters (area, status, class, confidence, minimum size, source), clusters, bulk actions, Review mode (C/F/N/arrows/Esc/Undo), event detail with analysis dates/Why flagged/evidence/notes/status/Send to authority/Compare dates on map, plus Areas (add/edit/enable/Run now/Release/Reset), Runs and Settings. Events and watch areas are drawn on the main map: native clusters, class/status/confidence colours, area outlines/names and a Layers-panel monitoring group with legend. `/monitoring` redirects to `/?panel=monitoring`, and digest links use `/?panel=monitoring&event=<id>` (old links still redirect).

**Evidence and map.** Before is the first detecting run's `date_a` and After the latest `date_b`. Opening an event without images generates them on demand (640 px true colour, ~3 PU, 30 per hour per user, private bucket, authenticated URLs); tiny events use a ≥ 600 m window, so small changes look blurry at 10 m. The map fits all areas; below zoom 11 it shows labelled circles, from zoom 11 polygons coloured by class / status / confidence. Selecting one area enables **Latest Sentinel-2** (dedicated `/api/monitor/areas/[id]/imagery`, ≤ 20 % cloud, cached 6 h) and **Compare dates**.

**Digests and alerts.** With `admin_digest_enabled`, one email per run goes to `EMAIL_FIXED_RECIPIENT` for events that are unnotified, `new`, at or above `digest_min_confidence`, and either seen twice or at or above `digest_immediate_confidence`. If `MONITOR_EMAIL_DAILY_CAP` is reached nothing is marked, so events go out the next day. **Authority alerts are off by default**: they reach only active, consented recipients and only events an SSO user confirmed and approved. The admin recipient mirrors `EMAIL_FIXED_RECIPIENT` and cannot also be an authority recipient.

**One-time setup:** (1) run `supabase/migrations/monitoring_schema.sql`; (2) set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET` (e.g. `openssl rand -hex 32`), then redeploy; (3) Vercel runs the cron daily at **03:17 UTC** (`vercel.json`; Hobby allows once per day). Areas are limited to 100 km² and 25 km per bbox side. Quota use is bounded by `MONITOR_MAX_RENDERS_PER_DAY` and `DAILY_RENDER_BUDGET`.

**What 10 m can and cannot see.** New built-up footprints, clearing, vegetation and water change, yes; plots under ~0.5 ha, extra floors, cloud-covered ground or ownership, no. Results are **candidates for field verification, not a legal determination**; seasonal cropping, harvest timing and soil works cause false positives.

| Symptom | Meaning / fix |
| --- | --- |
| `401 UNAUTHORIZED` on cron | Wrong or missing `CRON_SECRET` (required in production) |
| `503 MONITOR_NOT_CONFIGURED` | Supabase env missing or migration not run |
| No digest email | Check `EMAIL_PROVIDER`, `EMAIL_FIXED_RECIPIENT`, the daily cap, `alert_log` |
| "Already running" / `409 ALREADY_RUNNING` | A live lease; wait up to 15 minutes or **Release lock** |
| Run failed | The area card and Runs tab show *Stage: … Copernicus said: …*; **Check connection** runs a catalogue-only test |
| "Preset is not valid" | The database stores `very_high`; the API accepts both spellings |
| Overview empty | No successful run yet; each area's last result is shown with a reason |
| Recipient "already in the list" | Same email can't be admin and authority; edit the existing row |

---

### How possible new construction is decided

**Monitoring noise floor, dates and swipe.** Monitoring never keeps a patch under 4 pixels (0.04 ha), regardless of the area minimum patch; the event UI caps confidence at 55 for patches under 0.1 ha and 40 under 0.05 ha and shows the cap in Why flagged. The Overview defaults to a 0.1 ha minimum size. Evidence dates come from the first detecting run (date_a) and latest detecting run (date_b) and are stored in change_events.evidence; the event header shows the compared dates. The map is non-modal: the event panel does not dim or block the map, the area filter sets the selected area (enabling Latest Sentinel-2 and zoom), and satellite/layers are re-added after style changes. The area Swipe toolbar opens live Sentinel-2 before/after for the last successful run.


Each change candidate is scored 0-100 from before/after reflectance (B2, B3, B4, B8, B11, B12 when available): NDBI rise 25, NDVI drop 20, brightness rise 15, greyness rise 5, compact shape (>=0.1 ha) 10, radar rise >=2 dB 15 (weight redistributed when radar is missing), seen in 2+ checks 10. Penalties: cropland in a harvest/sowing month -15, MNDWI after >=0.07 -40, shadow -30, area edge -10. Sub-labels: likely new built surface (>=70), possible new construction (45-69), bare surface or soil works (<45 with high brightness), likely seasonal crop change (cropland penalty). The signature is additive to CHANGE_RULES: the existing classifier still decides candidates, and both scores are shown. The event card explains every factor with glossary links. At 10 m a spectral change is not a building footprint or a legal finding.

SSO users can tune per-area settings under **Areas > Edit > Advanced**: delta NDBI/NDVI/MNDWI guards, minimum brightness rise, max scene cloud (5-40%, default 20), minimum valid data (50-95%, default 70), minimum stored confidence and event size, persistence, and urban-signature weights. Presets are Conservative, Balanced and Sensitive; Reset restores defaults. Settings are stored in `watch_areas.detection_settings` and never rewrite old events. **Preview with these settings** re-runs the last successful date pair in dry-run mode (no save, no email) and reports new/disappearing/staying counts plus a PU estimate. Deployers tune global rules through environment/config.


## 📧 Email report

The button in the results header (**Send report to mail** in fixed mode, **Email report** in typed mode) sends one auto-generated email: top events, statistics, optional AI summary, an inline change-map image, `events.csv`, and a **link that reopens the analysis** (`?a=…&l=…&A=…&B=…&tab=events`). It states that it is auto-generated and must not be replied to.

**Setup (Gmail, free, fine for a few reports a day):** turn on 2-Step Verification and create an **App password** (16 characters, no spaces; a dedicated account is best); set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465` + `SMTP_SECURE=true` (or `587` + `false`), `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM="Rajasthan Imagery Explorer <same address as SMTP_USER>"`, `NEXT_PUBLIC_SITE_URL`. Test with `npm run email:preview`, then `npm run email:test`. Other options: `resend` (needs a verified domain to send to others) or any institutional SMTP relay. `console` never sends and is refused in production.

| Mode | How | Notes |
| --- | --- | --- |
| **Fixed recipient** (production) | `EMAIL_FIXED_RECIPIENT=address` | Confirm dialog with a masked hint; the browser can never choose a recipient |
| **Typed address** | leave it unset | Dev and demo; refused in production unless `EMAIL_ALLOW_ANY_RECIPIENT=true` |

**Guard rails:** same-origin check, per-IP and daily quotas (`429` with reset time, 05:30 IST), honeypot, optional Turnstile (fail-closed), 10-minute duplicate suppression, HTML ≤ 100 KB, CSV ≤ 1 MB, no CR/LF in subjects, addresses never logged (hash prefix only) or stored. If the AI summary fails the email still goes out. On a public site anyone can press the button until the daily cap is used; Turnstile, the limits and the duplicate guard bound it, and counters are per serverless instance (a durable store such as Upstash is the upgrade). QA notes: `docs/email-qa.md`.

---

## 🔐 Access & accounts

Production runs behind a session gate (`middleware.ts`, jose-verified `rse_session` cookie: httpOnly, SameSite=Lax, Secure in production).

| State | Behaviour |
| --- | --- |
| **off** (`AUTH_REQUIRED=false`) | Everything open (dev default) |
| **ready** | Unauthenticated pages go to `/login?next=…`, APIs answer `401 UNAUTHENTICATED` |
| **misconfigured** (gate on, secret missing or short) | **Fails closed:** a plain "Authentication is not configured" page (503) |

### Roles & capabilities

Exactly two roles exist: **guest** and **sso**. Every SSO session has full access; the role is a JWT claim only. Policy lives in `lib/auth/permissions.ts`, enforced by `lib/auth/guard.ts` and mirrored in the UI from `GET /api/auth/session`.

<!-- BEGIN:capabilities -->
| Capability | Guest | SSO |
| --- | :-: | :-: |
| Scene search | ✅ | ✅ |
| View comparisons | ✅ | ✅ |
| Run comparisons | ✅ | ✅ |
| Upload high-resolution imagery | 🔒 | ✅ |
| High-resolution change comparison | 🔒 | ✅ |
| District-level compare | 🔒 | ✅ |
| Adjust sensitivity | 🔒 | ✅ |
| Adjust minimum patch | 🔒 | ✅ |
| Detection threshold overrides | 🔒 | ✅ |
| PNG preview download | ✅ | ✅ |
| GeoTIFF download | 🔒 | ✅ |
| Copernicus Browser links | ✅ | ✅ |
| Change-map export (PNG/GeoTIFF) | 🔒 | ✅ |
| CSV export | 🔒 | ✅ |
| GeoJSON export | 🔒 | ✅ |
| Imagery GeoTIFF export | 🔒 | ✅ |
| AI summary | 🔒 | ✅ |
| Email report | 🔒 | ✅ |
| Fields / cropping pattern | 🔒 | ✅ |
| Map inspector | ✅ | ✅ |
| NDVI spot sample | ✅ | ✅ |
| Draw shapes | ✅ | ✅ |
| Analyze shapes | ✅ | ✅ |
| Save shapes | ✅ | ✅ |
| Shapefile download | 🔒 | ✅ |
| System status panel | 🔒 | ✅ |
| High-resolution imagery | 🔒 | ✅ |
| Urban monitoring dashboard | 🔒 | ✅ |
| Manage monitoring | 🔒 | ✅ |

**Guest limits:** 90-day window · tiles z≤12 · 30/day searches · 3/day analyses · 0/day AI · PNG ≤1024 px · 5 saved queries.

**SSO limits:** full archive · tiles z≤14 · 300/day searches · 50/day analyses · 30/day AI · PNG ≤2500 px · 50 saved queries.

🔒 = not available for that role (the API answers `403 FORBIDDEN_ROLE`; the UI shows a lock popover).
Daily quotas are counted per session **and** per client IP for each UTC day.
Generated from `lib/auth/permissions.ts` — run `npm run docs:permissions` after editing that file.
<!-- END:capabilities -->

### Sign-in and granting access

- **Sign in:** shared credentials from `SSO_USERS` (scrypt hashes, dummy-hash timing path, uniform `401 INVALID_CREDENTIALS`, lockout after 5 failures / 15 min per IP and username).
- **Continue as guest:** a limited session (`GUEST_ENABLED`, `AUTH_GUEST_PER_IP_PER_HOUR`).
- **Request access:** `/api/access-request` emails the admin mailbox a formatted table (Reply-To = requester) with a how-to-create-this-user hint. Limits: 3 / IP / day, 2 / requester / day, `ACCESS_REQUEST_DAILY_CAP`, 10-minute duplicate suppression, honeypot, optional Turnstile; `503 ACCESS_UNAVAILABLE` when `EMAIL_FIXED_RECIPIENT` is unset. Nothing is stored.

**To grant access:** `npm run auth:new-user -- --username <name> --display "Full Name"` (password printed once), add the JSON entry to `SSO_USERS` (mark **Sensitive**), redeploy, and send the credentials over a trusted channel. Generate the secret with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. On Windows, pipe passwords into `npm run auth:hash` (npm escapes spaces as `^`).

> This is shared-credential login, not federated SSO: no per-user roles, MFA or password reset. The upgrade path is an identity provider or Supabase Auth; only `lib/auth/users.ts` and the login route would change.

Sessions: HS256 JWT with `role` / `sub` / `name`; guests 12 h, SSO 168 h; rotating `SESSION_SECRET` signs everyone out. Emailed deep links survive the login bounce through a sanitised `next` parameter.

### Home, profile and preferences

- **Home:** the wordmark clears selections, results and in-flight requests, re-applies your preferred filters and resets the URL to `/`.
- **Profile** (user menu): identity, role, session times, today's quotas, and every capability as available or locked. Passwords are managed by the administrator.
- **Preferences** (user menu), applied instantly: appearance (theme, text size, reduced motion), map defaults, units and formats (area, coordinates, time zone, dates), and SSO-only change-detection and report defaults. Stored per account **in this browser only** (`rie:prefs:v1:<subject>`) and synced across tabs. Exports and emails always use hectares and UTC. `/#profile` and `/#preferences` open the dialogs directly.

### Saved queries

**Save** captures area, date range, cloud cap and composite (plus compare tuning for SSO). **Run** re-applies everything; rolling ranges recalculate from today. Rows offer Run, Duplicate, Pin, Edit and Delete with Undo; export / import moves queries as JSON. Names are unique per user (`409 NAME_TAKEN` suggests a free one). Guests: browser only, 5 max. SSO: 50 per profile, synced when Supabase is configured (`SAVED_QUERIES_STORE`: `auto` / `local` / `supabase`).

---

## 🗄️ Database (Supabase, optional)

Used only by server routes with the service-role key. **RLS is on with no public policies**, so ids and names are never exposed to the browser.

| Feature | Storage |
| --- | --- |
| Saved queries (SSO) | `saved_queries` (`supabase/migrations/20261115000000_saved_queries.sql`) |
| Saved shapes (SSO) | `saved_shapes` |
| High-resolution scenes | `vhr_scenes` + private bucket `vhr-tiles` |
| Urban monitoring | `monitoring_schema.sql` tables + private bucket `monitor-evidence` (created on first use) |

Setup: create a project, run the migrations from `supabase/migrations/` in the SQL editor, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, redeploy. Never expose the service-role key to the browser. Free projects **pause after inactivity**: SSO saves answer `503 STORAGE_UNAVAILABLE` until resumed, while guests (browser storage) keep working.

---

## ▲ Deploy to Vercel

1. Import the repo (Next.js is auto-detected).
2. Add the variables from [Configuration](#️-configuration). Use **Production** scope for email variables so previews cannot send mail. Mark `SESSION_SECRET`, `SSO_USERS`, `SMTP_PASS`, `RESEND_API_KEY`, `GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` and the CDSE keys **Sensitive**. Leave `TILE_CACHE_DIR` and `CDSE_WMTS_INSTANCE_ID` unset.
3. `vercel.json` pins the region to `fra1` and defines the daily monitoring cron. Route `maxDuration` is at most 300 s (Hobby limit).
4. **Redeploy** after any env change.

> Vercel caps buffered responses at ~4.5 MB; streamed responses are exempt, so `/api/imagery` always streams. The Hobby plan is for personal, non-commercial use. Merging to `main` deploys to production, so keep CI green.

**Self-hosting / government servers:** a standard Node 20+ app (`npm run build && npm start`); no database is required. Allow-list the outbound hosts, provide an SMTP relay, decide whether to enable Gemini and Supabase, use `EMAIL_FIXED_RECIPIENT` and keep `EMAIL_ALLOW_ANY_RECIPIENT` unset. Scheduled monitoring needs something to call `/api/cron/monitor` daily with the bearer secret.

### ✅ Release checklist

- [ ] `/api/health/cdse` and `/api/health/gemini` return ok; `/api/compare/email/config` shows `"enabled": true`
- [ ] District → search → scene → clipped imagery that sharpens at zoom ~13; True / False colour / NDVI switch
- [ ] Downloads open correctly (PNG, visual and analysis GeoTIFF in QGIS); Compare tabs all work
- [ ] **Send report to mail** arrives (SPF / DKIM / DMARC pass) and its links reopen the analysis
- [ ] Gate: signed out → `/login?next=`; sign in, guest, sign out; guest requests to locked routes return 403
- [ ] Saved queries run after reload; Draw & analyze saves and exports
- [ ] Monitoring: **Check connection** ok, **Run now** reaches succeeded or skipped with a reason, digest arrives
- [ ] Light / dark and panel widths 360–560 px with no overlap; no console or CSP errors; no browser calls to `sh.dataspace.copernicus.eu`; secrets absent from page sources

---

## 🛡️ Security

| Area | Protection |
| --- | --- |
| **Secrets** | Server-only vars validated by zod, never imported into client code; the production bundle is scanned for credentials. Rotate anything that leaks. |
| **Headers** | CSP (self, OpenFreeMap, Esri, Nominatim, Turnstile), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, HSTS |
| **API** | zod on every route, 512 KB body cap, same-origin check on POST (`403 CROSS_ORIGIN`), `{ code, message }` errors without upstream details |
| **Quota & abuse** | Per-IP rate limits, daily render and email budgets, upstream timeouts |
| **Sessions** | httpOnly / SameSite cookie, HS256 via `jose`, scrypt hashes, uniform login errors, lockout, fail-closed gate, sanitised `next` redirects |
| **Cron** | Bearer `CRON_SECRET` with constant-time comparison; the route is public otherwise |
| **Data access** | Supabase service-role key server-only, RLS with no public policies, private buckets served through authenticated routes |
| **AI** | Gemini key server-only; output validated and rendered as plain text |

`npm audit` advisories that need major upgrades (Next 16 / MapLibre 6 / Tailwind 4) are not reachable at runtime here; re-evaluate on the next major upgrade.

---

## 🧪 Testing & CI

Run `npm run verify` before pushing: typecheck → lint → unit tests → production build, **zero errors** (unused variables are lint errors and fail the Vercel build). CI (`.github/workflows/ci.yml`) runs it on every push and PR to `main` with the mock data source and no secrets, then boots the production server and smoke-tests `/` and `/api/health/cdse`. The `vhr` job runs the ingest pipeline's pytest suite (no credentials, no network). Work on a feature branch, open a PR, wait for green CI, then merge.

---

## 🩺 Troubleshooting

| Symptom | Code | Fix |
| --- | --- | --- |
| Requests rejected | `RATE_LIMITED` / `DAILY_BUDGET_EXCEEDED` | Wait for `Retry-After` or raise `RATE_LIMIT_PER_MIN` / `DAILY_RENDER_BUDGET` |
| "Area too large" | `AOI_TOO_LARGE` | Pick a tehsil / ILR or raise `MAX_AOI_KM2` |
| Download rejected | `DOWNLOAD_TOO_LARGE` | Over 2500 px: smaller area or reduced resolution |
| Everything 500s in `cdse` mode | `CDSE_CONFIG` | Set `CDSE_CLIENT_ID` / `CDSE_CLIENT_SECRET` |
| `invalid_client` / 401 | `CDSE_AUTH` | Recreate the OAuth client (Data Space Dashboard → User settings → OAuth clients); check quotes and whitespace |
| Search 403 *Invalid or expired account* | `CDSE_AUTH` | The token works but the account has no active plan; renew it in the dashboard |
| Upstream errors | `UPSTREAM_ERROR` | Copernicus outage or timeout: retry |
| Imagery empty / never appears | n/a | Polygon winding must be counter-clockwise (re-run the boundary script) |
| Tiles blank for a date | n/a | No acquisition covers that tile that day |
| GeoTIFF looks black | n/a | The analysis file holds raw reflectance; stretch it or use the visual GeoTIFF |
| No scene on a date / export fails later | `COMPARE_NO_SCENE` / `OVERLAY_NOT_FOUND` | Pick another date / re-run (cache aged out) |
| AI summary issues | `AI_DISABLED` / `AI_AUTH` / `AI_MODEL_NOT_FOUND` / `AI_RATE_LIMITED` / `AI_BAD_REQUEST` / `AI_BAD_OUTPUT` / `AI_UNAVAILABLE` | Add or replace the key, fix `GEMINI_MODEL`, wait out the quota, **Try without images**; `/api/health/gemini` shows the same code |
| **Send report button missing** | n/a | Open `/api/compare/email/config` and read `reason`: usually `NEXT_PUBLIC_SITE_URL` missing (or Secret / quoted), `EMAIL_PROVIDER` unset or `console`, `EMAIL_FIXED_RECIPIENT` not in Production, one Turnstile key only, or no redeploy |
| Email errors | `EMAIL_DISABLED` / `EMAIL_RATE_LIMITED` / `EMAIL_CAPTCHA_FAILED` / `EMAIL_SEND_FAILED` | Configure the provider, wait for the reset (05:30 IST), check Turnstile keys and SMTP credentials |
| SMTP authentication failed | n/a | Fresh 16-character app password with 2-Step Verification; `EMAIL_FROM` must use the `SMTP_USER` address |
| `email:test` sends to the wrong address | n/a | A shell variable overrides `.env.local` (PowerShell: `Remove-Item Env:EMAIL_TEST_RECIPIENT`) |
| Locked out | `AUTH_RATE_LIMITED` | Wait for the countdown; counters are per instance |
| "Authentication is not configured" (503) | `AUTH_NOT_CONFIGURED` | `AUTH_REQUIRED=true` but `SESSION_SECRET` is missing or under 32 chars; set it (Sensitive) and redeploy. Preview deployments need the variable in the **Preview** scope too |
| Redirect loop `/` ↔ `/login` | n/a | A cookie that cannot stick (proxy stripping `Set-Cookie`, different `SESSION_SECRET` across deployments); `AUTH_REQUIRED=false` bypasses for debugging |
| Always *Invalid username or password* | `INVALID_CREDENTIALS` | Use a fresh `auth:new-user` hash; check for stray spaces in the JSON; in `.env.local` escape `$` as `\$` |
| "Access requests are unavailable" | `ACCESS_UNAVAILABLE` | Set `EMAIL_FIXED_RECIPIENT` and keep `ACCESS_REQUEST_DAILY_CAP` > 0 |
| Turnstile widget never appears | n/a | Set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` |
| Vercel build fails at "Linting" | n/a | Run `npm run verify`; unused variables are lint errors |
| `EADDRINUSE` / PowerShell breaks `curl` JSON | n/a | Use `npm run dev -- -p 3001`; use the browser or a Node script for POST tests |

Monitoring-specific symptoms are in the [monitoring table](#️-urban-change-monitoring).

---

## ⚠️ Known Limitations

| Area | Limitation |
| --- | --- |
| **Resolution** | 10 m pixels: plots under ~0.1 ha are not resolved and outlines follow pixels. District runs use a capped grid (`COMPARE_MAX_PX`); choose a tehsil or draw an area for 10 m detail. |
| **Built-up vs bare soil** | Spectrally similar in semi-arid terrain; the class can contain both. |
| **Crop cycles** | Harvest, tillage and irrigation look like change; compare the same season across years. |
| **Single-date images** | Residual haze or shadow can create false change. |
| **Boundaries** | Tehsil polygons are Census 2011 (111 tehsils pending); district polygons are derived; ILR is a mock. |
| **Hosting** | No required database: sessions, lockouts, rate limits and quotas are per serverless instance. Vercel limits on duration, memory and response size apply. |
| **Supabase** | Free projects pause after inactivity (SSO saves and monitoring answer 503 until resumed). |
| **AI summary** | Can misread images; check Stats and Changes. |
| **Fields & crops** | Rajasthan publishes 2024–25 and 2025–26 only; classes are NDVI heuristics; selections ≤ 25 km². |
| **High-resolution imagery** | Only where `vhr/` has ingested scenes (AOI ≤ 400 km², Bhoonidhi limit of 20 tokens/hour); ingestion runs outside Vercel; NRSC attribution and licence are pending. |
| **Monitoring** | Candidates only; needs one-time Supabase setup, `CRON_SECRET`, and a cron that fires (Hobby: once per day). |

---

## 🗂️ Project Layout

```text
app/api/            scenes · imagery · tiles · compare (analyze, overlay, summary, email) · fields · shapes · monitor · cron/monitor · vhr · auth · access-request · health
app/login/          landing page (hero + auth card)
components/         shell · filters · layers · map · scenes · compare · monitor · login · ui
data/               admin/ (2026 hierarchy + polygons) · boundaries/ (legacy OSM layer) · mock/
docs/               screenshots/ · email-qa.md · admin-data.md
lib/auth/           config, session (jose), passwords (scrypt), users, limits, permissions, guard
lib/cdse/           OAuth, STAC, Process API, evalscripts, tiling maths
lib/analysis/       change-detection engine (config, classify, filter, stats, encoders)
lib/compare/        client helpers: stream, map bridge, share links, exports
lib/email/          providers (smtp, resend, console), templates, quotas
lib/server/         API helpers, area resolution, budgets, Gemini client, Turnstile, quotas
lib/data/           DataAdapter + mock / cdse adapters, boundaries
store/              Zustand stores (app, compare, session, preferences)
scripts/ · vhr/     tooling and tests · Bhoonidhi ingest pipeline (Python + GDAL, outside Vercel)
supabase/migrations/  SQL for saved data, VHR scenes and monitoring
middleware.ts       Edge access gate
```

---

## 🎨 Design tokens

CSS variables in `app/globals.css`, mirrored in `tailwind.config.ts`; dark theme via `<html data-theme="dark">`. Map layers cannot read CSS variables, so their colours are mirrored in `lib/map/palette.ts`.

| Token | Light | Dark |
| --- | --- | --- |
| `--bg` / `--surface` | `#F6F5F1` / `#FFFFFF` | `#14151A` / `#1C1E24` |
| `--text` / `--text-muted` | `#1B1D22` / `#6B6E76` | `#E8E6E1` / `#9A9DA6` |
| `--border` | `#DAD7CF` | `#2E323B` |
| `--accent` (terracotta) | `#C2410C` | `#F0713A` |

Public Sans for UI, IBM Plex Mono for coordinates, dates and ids; 6 / 8 px radii, hairline borders. **Change the accent** in `globals.css` (`--accent`, `--accent-soft`, `--accent-fg`, light and dark) and `MAP_PALETTES` in `lib/map/palette.ts`.

---

## 🧭 Data & extensibility

All data access goes through one interface (`lib/data/adapter.ts`); swap the singleton in `lib/data/index.ts` to add PostGIS, Supabase or another STAC.

```ts
interface DataAdapter {
  getDistricts(): Promise<District[]>;
  getTehsils(districtId: string): Promise<Tehsil[]>;
  getIlrs(tehsilId: string): Promise<Ilr[]>;
  searchScenes(params: SearchParams): Promise<Scene[]>;
}
```

To use client boundaries, run the official-layer importer above or replace the GeoJSON (`id`, `name`, `parentId`, Polygon / MultiPolygon in EPSG:4326, counter-clockwise exterior rings; clockwise rings render empty in Sentinel Hub). The older OSM-based district layer (`data/boundaries/`, `fetch-districts-41.ts`) is © OpenStreetMap contributors (ODbL) with Datameet Census 2011 tehsils; cross-check any boundary against Survey of India / Rajasthan DoITC (RajDhara) before official use.

---

## 🗺️ Roadmap

- **Authority workflow:** per-area authority sign-ins and alerts after review (digests to you exist today).
- **Official boundaries:** current tehsil boundaries from the state GIS, real ILR / parcel data.
- **Urban growth context:** built-up growth statistics and building-footprint priors for monitoring events.
- **Accounts:** a proper identity provider (per-user accounts, MFA, password reset), a durable rate limiter (Upstash / Vercel KV) and per-user quotas.
- **Time-lapse and multi-date comparison.**

---

## 📜 Attribution & data sources

- **Sentinel-1/2, DEM:** contains modified Copernicus Sentinel data, © ESA / Copernicus, via the [Copernicus Data Space Ecosystem](https://dataspace.copernicus.eu/); keep the attribution.
- **Basemaps & geocoding:** [OpenFreeMap](https://openfreemap.org/) (OpenMapTiles, © OpenStreetMap contributors, ODbL), Esri World Imagery (check Esri's terms for commercial use), [Nominatim](https://nominatim.org/).
- **Boundaries:** Local Government Directory and Census of India 2011 (via ramSeraph/indian_admin_boundaries, CC0, and india-geodata, CC BY 4.0); legacy district layer © OpenStreetMap contributors (ODbL); tehsil compilations © [Datameet](https://datameet.org).
- **Land cover & fields:** ESA WorldCover 2021; [Fields of the World](https://fieldsoftheworld.org/) (CC BY 4.0, Robinson et al. 2026, via data.source.coop).
- **High-resolution imagery:** NRSC Bhoonidhi, ResourceSat-2 / 2A LISS-IV: *Source: NRSC / ISRO, via Bhoonidhi* (licence terms pending).
- **AI:** Google Gemini API (optional). **Libraries:** MapLibre GL JS, Next.js, zod, turf, Radix UI, Nodemailer, jose, lucide; fonts Public Sans and IBM Plex Mono (SIL OFL).

---

## 👤 Author

**Vatsal Mishra**, Full-stack + Applied AI Engineer · [GitHub @Vatxsal](https://github.com/Vatxsal) · [LinkedIn](https://www.linkedin.com/in/vatsal-mishra-08614a198/)

Released under the [MIT License](LICENSE) © Vatsal Mishra

<div align="center"><sub>Built with Next.js, MapLibre and Copernicus Sentinel-2 data · Made for Rajasthan 🇮🇳</sub></div>

## High-resolution change detection (VHR)

Monitoring -> **High-resolution** (SSO, `vhr.upload` / `vhr.compare`) uploads GeoTIFFs (max 50 MB, 12 per area, 20 uploads/day) directly to the private `vhr-uploads` bucket with a short-lived signed URL. The server creates the bucket if missing; the browser never receives the service key. Validation reads the TIFF header, requires a CRS and at least 50% overlap with the watch area, and stores a <=2048 px PNG preview. Failures are plain language: Not georeferenced, Area not covered, Too large.

**Method.** Two images are resampled to the area UTM grid (EPSG:32642/32643, area plus 50 m; resolution = coarser native, capped at 36 MP). Co-registration searches integer shifts up to 3 working pixels (fail: "Images do not align (about X m); use orthorectified products"). B is normalised to A per band by linear regression on pseudo-invariant pixels (brightness change below the 40th percentile, not vegetation/shadow). Features: Br=(R+G+B)/3, S=1-min/max, greyness=1-S, ExG=2G-R-B, NDVI when NIR exists, VARI=(G-R)/(G+R-B), 5x5 brightness standard deviation, 5x5 Sobel mean, shadow = low Br + low ExG in both images. Thresholds t=max(floor, 3 x 1.4826 x MAD) with floors ExG 0.04, brightness 0.05, greyness 0.05, texture 0.02, edge 0.03, multiplied by Low 1.5 / Medium 1 / High 0.7. Rules (fixed precedence, outside shadows): built-up = dExG <= -t AND (brightness or greyness rises) AND (texture or edge rises); vegetation loss = dExG <= -t without the built-up evidence; vegetation gain = dExG >= +t. RGB-only images have no water class.

**Cleanup and confidence.** 3x3 majority, radius-1 opening, minimum patch max(user, 16 working pixels), polygonise and score 0-100 from feature magnitude, edge/texture, compactness, size, shadow and registration residual; high >=75, medium >=55. Evidence stores deltas, thresholds, shift, normalisation fit, image ids/dates/resolutions; series pairs link at IoU >=0.4. Sentinel-2 events inside VHR coverage receive **Confirmed by high-resolution imagery** (>=40% flagged built-up) or **Not seen in high-resolution imagery**. Comparison settings/stats are kept in `vhr_comparisons`; comparisons are limited to 10/day with a 240 s deadline and area lease.

**Limits.** Candidates only. Off-nadir lean, different sun angle or season, shadows and paint colour cause false positives; verify on the ground. Exports: GeoJSON, zipped Shapefile (one shapefile per event inside the ZIP) and CSV. A 36 MP pair needs roughly 300-600 MB transient memory (two grids plus feature stacks) and may take 1-4 minutes depending on Storage download speed.
`n## Road candidates`n`nUrban monitoring can report **Possible new road** (`road_candidate`). The detector runs on the existing 10 m change grids (no extra satellite renders): bare/built-up + vegetation-loss pixels are closed, labelled, thinned and measured (length, mean width, principal-axis elongation, straightness, junctions per 500 m). Balanced defaults: length >=250 m, width 8-60 m, elongation >=5, straightness >=0.6, junctions <=3/500 m; Conservative and Sensitive scale length/elongation. A thin-line response on delta brightness/BSI links collinear gaps. Context is checked against OpenStreetMap roads, canals and railways within the watch bbox +200 m (Overpass, 25 s timeout, 7-day cache); failures degrade to "context unavailable" and never fail the run. More than 70% within 20 m of a road is labelled widening/resurfacing; canal/rail proximity excludes the candidate. A buffered centreline polygon is stored with `evidence.road` (centreline, length, width, straightness, junctions, context).`n`n**Limits.** At 10 m narrow village roads are invisible; canals, tracks, field boundaries, power-line corridors and shadows can look like roads. These are candidates for field verification, not legal findings. OSM context uses data (c) OpenStreetMap contributors (ODbL).`n

### Resizing panels
The left contextual panel can be widened by dragging its right edge (8 px handle) or with the keyboard: Left/Right 16 px, Shift+Left/Right 64 px, Home/End limits, Enter/double-click reset. The `Wide` button sets 560 px and `Normal` restores the default. Widths are remembered per panel in this browser under Preferences -> Data, where **Reset panel sizes** clears them. Phones (<768 px) use bottom sheets without a resize handle.

`n### Run urban monitoring`n`nAfter a comparison, **Run urban monitoring** plans zones for the same area and dates. Areas <=100 km2 / 25 km sides run as one zone; larger areas use ESA WorldCover built-up seeds (class 50, 1.5 km buffer) plus 9 km cells with >=3 events or >=1 ha of built-up/vegetation loss, clipped and split into <=100 km2 zones. Each zone creates a `watch_areas` row with `kind=analysis`, `enabled=false`, a shared `analysis_group` and `source_label`; runs are manual with the compared dates, native 10 m, road candidates included, and never change the automatic schedule. Planning uses the existing PU estimator; the default cap is 12 zones (`URBAN_ZONE_MAX_PER_RUN`), hard max 40, buffer 1500 m, and urban interactive renders are capped by `URBAN_MAX_RENDERS_PER_DAY` (120). Analysis zones older than 30 days are deleted at cron start. Approximate zone count = ceil(urban area / 81 km2). Road context uses OpenStreetMap data (c) OpenStreetMap contributors (ODbL).`n

## Urban page (/urban)

The separate urban page reuses the main shell in an isolated full reload: Area & imagery -> choose Copernicus scenes A/B -> Analyse urban change -> Review. It shows only New construction (magenta) and New road (cyan), plans zones above 100 km2 with WorldCover built-up seeds and optional quick-screen events, estimates PU, and runs selected zones sequentially with progress, cancel and retry. Analysis zones are disabled kind=analysis rows and expire after 30 days. /monitoring and old panel links redirect to /urban.

Approximate zones = ceil(urban area / 81 km2). Native 10 m estimates (~2 renders/zone): ILR Amber 1,388 km2 -> 18 zones / ~3,811 PU; Tehsil Kotputli 812 km2 -> 11 zones / ~2,229 PU; Jaipur district 9,861 km2 -> 122 theoretical zones (hard-capped) / ~222 PU each.


### Urban area limits and costs
Urban CDSE requests use B02/B03/B04/B08/B11/SCL (+dataMask, B12 only with SHARPEN_SWIR), UINT16 reflectance x10000, SIMPLE single-day mosaicking and one sample/pixel. PU = (output pixels / 512^2) x (input bands / 3) x (float ? 2 : 1) x samples, minimum 0.005/render; an analysis is two renders. URBAN_MAX_AREA_KM2 defaults to 300 (hard cap 625) with 25 km bbox sides. Estimated CDSE costs (7 bands, UINT16, 1 sample): 100 km2 ~17.8 PU, 300 km2 ~53.5 PU, 625 km2 ~111.3 PU; with B12 add ~14%. Earth Search limits are 2,500 km2 in 625 km2 blocks when enabled via URBAN_IMAGERY_SOURCE.


### Urban event focus
Selecting an event on /urban raises a magenta filled outline above Draw layers, fits the map, and opens its details. The evidence viewer supports 1x-6x wheel zoom, drag pan, Reset and Fullscreen; both dates stay synchronised.

