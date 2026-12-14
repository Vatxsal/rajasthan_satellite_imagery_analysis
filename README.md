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

<div align="center"><sub>Built with Copernicus Sentinel data · Made for Rajasthan 🇮🇳</sub></div>

### Urban event focus
Selecting an event on /urban raises a magenta filled outline above Draw layers, fits the map, and opens its details. The evidence viewer supports 1x-6x wheel zoom, drag pan, Reset and Fullscreen; both dates stay synchronised.

