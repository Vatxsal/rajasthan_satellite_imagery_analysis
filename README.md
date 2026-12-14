<div align="center">

# 🛰️ Rajasthan Imagery Explorer

**See what is changing on the ground anywhere in Rajasthan, using free satellite imagery, without GIS expertise.**

[![CI](https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis/actions/workflows/ci.yml/badge.svg)](https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-C2410C.svg)](LICENSE)
[![Data](https://img.shields.io/badge/Data-Copernicus%20Sentinel-0B5FA5)](https://dataspace.copernicus.eu/)

[What it does](#-what-it-does) · [Urban monitoring](#️-urban-monitoring) · [How it works](#-how-it-works) · [Accuracy](#-what-to-expect-from-the-results) · [Security](#-security-and-privacy) · [Deployment](#-deployment-and-running-costs) · [Contact](#-contact)

</div>

---

## 🌍 What it is

Rajasthan Imagery Explorer is a web platform that turns satellite images into answers an officer can act on: **what changed, where, how much, and since when.** It covers all 41 districts and 424 tehsils of Rajasthan, works in any browser (desktop or phone), and uses the European Copernicus programme's Sentinel satellites, which photograph the whole state about every five days at 10 m detail. The imagery itself is free.

**Built for:** district administrations, urban development and town-planning bodies, urban local bodies, revenue, agriculture, water resources, forest and environment departments, and anyone who needs regular, objective evidence of change on the ground.

---

## ✨ What it does

| | Capability | In plain words |
| :-: | --- | --- |
| 🔎 | **Find and view imagery** | Pick a district, tehsil or village area (ILR) and see every available satellite image for any date range, in natural colour, false colour or vegetation view. Download images for reports or GIS software. |
| 🔍 | **Compare two dates** | Choose a "before" and an "after" date. A slider swipes between them, and the platform maps where vegetation, water and bare or built-up land changed, with areas in hectares, a list of the largest changes and a confidence level for each. |
| 🏙️ | **Urban monitoring** | Draw an area and the platform finds **possible new construction** and **possible new roads** in it, then keeps checking it automatically and emails you what's new. [Details below.](#️-urban-monitoring) |
| ✏️ | **Draw your own area** | Draw a rectangle, polygon or circle on the map, name it, save it, analyse it and export it (GeoJSON, KML, Shapefile). |
| 🧭 | **Click to inspect** | Click any point to see its coordinates, district and tehsil, the field or change found there, and a quick vegetation reading. |
| 🌾 | **Fields and crops** | See farm field boundaries and how each field was used over the year (fallow, kharif, rabi, double-cropped and more). |
| 🛰️ | **High-resolution imagery** | Add sharper government imagery (NRSC Bhoonidhi, 5.8 m) or upload your own high-resolution images to confirm what the free imagery suggests. |
| 🤖 | **AI summary** | An optional short briefing of any comparison in English or हिन्दी, written only from the computed numbers. |
| 📧 | **Email reports** | One click sends a report with the key changes, a map, a spreadsheet and a link that reopens the exact analysis. |
| 🔐 | **Access control** | Signed-in staff get full access; guests get a limited preview. Anyone can request access from the sign-in page. |

---

## 🏙️ Urban monitoring

A dedicated page focused on two questions only: **is something new being built here, and is a new road being laid?**

1. **Find a place.** Choose a district, tehsil or ILR. The map zooms there.
2. **Draw your area.** The drawing tool opens by itself. Draw the part you care about and save it.
3. **Get results.** The platform automatically compares the latest clear image with one from **the same season a year earlier**, so harvests and seasons don't look like construction. New construction is marked in magenta and possible new roads in cyan.
4. **Check each result.** Click a result and the map zooms to it. A before-and-after slider, with zoom, lets you judge it with your own eyes.
5. **Stay informed.** Saved areas are checked again every two weeks, and new findings arrive in an email digest. Alerts to other authorities are off unless you switch them on, and only for results a person has confirmed.

Every result shows **why it was flagged** (which signals rose or fell, by how much), its size and its confidence level.

> **Results are candidates for field verification, not legal findings.** The platform shows where the land surface changed. Whether a construction is authorised is for the competent authority to decide.

---

## ⚙️ How it works

```mermaid
flowchart LR
    S["Sentinel satellites<br/>(free, every ~5 days)"] --> P["Platform server<br/>clouds removed, images compared"]
    B["State boundaries<br/>41 districts, 424 tehsils"] --> P
    P --> R["Results on the map<br/>with confidence and evidence"]
    R --> O["Officer reviews<br/>confirm, reject or send for field check"]
    O --> E["Email reports<br/>and digests"]
```

- **Clouds and shadows are removed** before any comparison, and the platform tells you how much of the area could be analysed.
- **Change is measured, not guessed.** The platform compares documented measures of greenness, water, bare soil and built-up surface between the two dates. The rules and thresholds are published and the same every time.
- **False alarms are filtered.** Harvested fields, receding water, cloud edges and shadows are excluded, and very small specks are ignored.
- **People stay in charge.** Every finding can be confirmed, rejected or marked for a field check, and nothing reaches another authority without a person's approval.
- **The AI summary is optional.** It never adds facts of its own and can be switched off.

---

## 🎯 What to expect from the results

| It can see | It cannot see |
| --- | --- |
| New buildings, layouts and construction sites from about 0.1 hectare upwards | Individual small houses, extra floors or repairs |
| New road corridors and earthworks | Narrow village lanes (narrower than one 10 m pixel) |
| Clearing of vegetation, new or vanished water bodies | Anything under cloud on both dates |
| Large changes across a whole district | Ownership, permissions or legality |

- **Detail is 10 m per pixel.** For finer detail, add high-resolution images and the platform will confirm or rule out each finding.
- **Bare soil and new construction can look alike** in dry areas, so each result carries a confidence level and a short explanation.
- **Choose dates in the same season.** Comparing dates a year apart avoids most crop and season effects. Urban monitoring does this automatically.

---

## 🔒 Security and privacy

- **Sign-in required.** Staff use individual credentials; guests see a limited preview; repeated wrong passwords lock the account temporarily.
- **No keys in the browser.** All connections to satellite services, email and storage are made by the server, and credentials never reach users' devices.
- **Private storage.** Saved areas, findings and evidence images are stored privately and shown only to signed-in staff.
- **Controlled emails.** Reports go only to approved addresses, with daily limits.
- **No personal data is used for analysis.** The platform works with public satellite imagery and administrative boundaries.
- **Hostable in India.** The platform can run on a State Data Centre or an empanelled cloud, and an independent security audit can be arranged before go-live.

---

## 🚀 Deployment and running costs

- **Runs in any modern browser**, on desktop, tablet and phone, in light or dark mode.
- **Hosting:** a managed cloud service, or the State's own infrastructure. The platform is a standard web application with no proprietary software.
- **The imagery is free.** Copernicus Sentinel data is free and open. Image processing uses a monthly allowance from the Copernicus Data Space Ecosystem, and the platform shows the expected usage before every large analysis. A no-allowance option using open imagery copies is available for large areas.
- **Optional services:** an email service for reports and digests, a database for saved areas and monitoring, and the AI summary, each of which can be switched off.

Technical teams: installation, configuration and operations are documented in [docs/technical-guide.md](docs/technical-guide.md).

---

## 📚 Data sources and credits

| Source | Used for |
| --- | --- |
| Copernicus Sentinel-2 and Sentinel-1 (ESA, via the Copernicus Data Space Ecosystem) | Satellite imagery and radar |
| Copernicus DEM | Terrain shadows |
| ESA WorldCover 2021 | Existing land cover (built-up, cropland, water) |
| Local Government Directory and Census of India 2011 | District and tehsil boundaries (to be replaced by official State layers) |
| Fields of the World (CC BY 4.0) | Farm field boundaries |
| NRSC Bhoonidhi (ISRO) | High-resolution imagery |
| OpenStreetMap contributors (ODbL), OpenFreeMap, Esri World Imagery | Base maps, place search and road context |

*Contains modified Copernicus Sentinel data. Boundaries are for administrative reference; official State and Survey of India layers take precedence.*

**Current boundary note:** 313 of 424 tehsils have mapped boundaries today. The remaining 111 were created after 2011 and will be added when official State layers are provided. Until then, users can select the district or draw the area.

---

## 🗺️ What's next

- Connection to the State's GIS portal (Rajdharaa) for official boundaries and master-plan zones, so findings can show which zone they fall in.
- Area-specific logins for authorities and a review-and-alert workflow.
- Individual staff accounts with single sign-on.
- Time-lapse views over several dates.

---

## 📞 Contact

**Vatsal Mishra**, Full-stack + Applied AI Engineer · [GitHub @Vatxsal](https://github.com/Vatxsal) · [LinkedIn](https://www.linkedin.com/in/vatsal-mishra-08614a198/)

For a demonstration or access, use **Request access** on the sign-in page.

Released under the [MIT License](LICENSE) © Vatsal Mishra

<<<<<<< HEAD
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

=======
<div align="center"><sub>Built with Copernicus Sentinel data · Made for Rajasthan 🇮🇳</sub></div>
>>>>>>> origin/main
