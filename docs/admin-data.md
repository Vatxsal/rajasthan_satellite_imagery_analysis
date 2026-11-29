# Rajasthan districts and tehsils: English master and boundary coverage

Prepared November 2026 from `District_Tehsil_Master.xlsx` (41 districts, 424 tehsils, Hindi names) with English names added.

## Files

| File | What it is |
| --- | --- |
| `rajasthan_district_tehsil_master_en.csv` | 424 rows: ids, English and Hindi names, boundary status, matched LGD name and codes |
| `rajasthan_admin_master.json` | Same hierarchy as JSON (district -> tehsils) for the app |
| `tehsils_census2011_matched.geojson` | 313 tehsil polygons (Census 2011 boundaries) matched by name to current tehsils |
| `districts_41_derived.geojson` | 41 district polygons derived by dissolving all Census 2011 polygons into the current district structure |
| `rajasthan_outline.geojson` | State outline |

## Results

- Districts: 41 (matches the list in your Excel). Tehsils: 424.
- **313 of 424 tehsils (74%)** have a polygon: the Census 2011 sub-district boundary with the same name. **111 tehsils have no boundary** (they were created or re-delineated after 2011).
- Derived state area: 342,209 km2 against the official 342,239 km2 (0.01% difference). Derived district polygons do not overlap (total overlap 0.0 km2) and all are valid.
- Spot checks of derived district areas: Jaisalmer 38,450 km2, Bikaner 30,251 km2, Dausa 3,416 km2, which agree with published figures.

## Caveats (read before using)

1. **Matched tehsil polygons are historic.** A tehsil that kept its name may have lost or gained area when new tehsils were carved from it, so its Census 2011 polygon can be larger than today's tehsil. Mark them 'historic' in the app.
2. **District polygons are derived, not official.** New districts follow tehsil lines, so the derivation is close, but where a district border cuts through an old tehsil the border can be off by that tehsil's width. Replace with the official layer when available.
3. **Khandar (Sawai Madhopur)** exists in the Census/LGD data (about 1,000 km2) but is **missing from your Excel**. Your sheet has 424 tehsils and one published figure for the state GIS layer is 426. Please check with whoever prepared the sheet. I included Khandar's area inside Sawai Madhopur's derived district polygon.
4. English spellings were produced by transliteration and checked against the LGD/Census names where a match exists. Variant spellings are kept in `lgd_name`.

## Sources and licences

- Census 2011 / Local Government Directory sub-district boundaries via ramSeraph `indian_admin_boundaries` (CC0 1.0), mirrored in `india-geodata` (CC BY 4.0). Credit: Local Government Directory (Ministry of Panchayati Raj), Census of India 2011, ramSeraph, india-geodata.
- District and tehsil names and the current hierarchy: `District_Tehsil_Master.xlsx` supplied by the project owner.

## The authoritative source

The Rajasthan State GIS (RajDhara, Department of Information Technology and Communications) holds the current tehsil polygons. It is not openly downloadable, so ask the client for the tehsil and district layers (GeoJSON or shapefile, EPSG:4326, with Hindi or English names). The app is set up so that file can replace these without code changes.

## Tehsils still needing an official boundary (111)

- **Alwar** (3): Tehla, Naugaon, Pratapgarh
- **Balotra** (2): Kalyanpur, Patodi
- **Banswara** (1): Arthuna
- **Barmer** (4): Dhanau, Nokhra, Batadu, Barmer Gramin
- **Bharatpur** (2): Uchhain, Rudawal
- **Bhilwara** (2): Antali, Kachhola
- **Bikaner** (3): Jasrasar, Bajju, Handa
- **Bundi** (1): Raithal
- **Chittorgarh** (1): Bassi
- **Churu** (3): Bhanipura, Rajaldesar, Sidhmukh
- **Dausa** (10): Kundal, Nirjharna, Paparda, Behrawanda, Bandikui, Bejupada, Bhandarej, Mandawar, Rahuwas, Sainthal
- **Deeg** (4): Januthar, Jurhara, Rarah, Sikri
- **Dholpur** (2): Basai Nawab, Mania
- **Didwana-Kuchaman** (2): Chhoti Khatu, Maulasar
- **Dungarpur** (4): Obri, Gamdi Ahada, Dowda, Paldewal
- **Hanumangarh** (1): Pallu
- **Jaipur** (7): Aandhi, Kalwar, Jalsu, Jobner, Tunga, Madhorajpura, Rampura Dabri
- **Jaisalmer** (3): Phalsund, Ramgarh, Sam
- **Jalore** (1): Bhadrajun
- **Jhalawar** (4): Dag, Bakani, Raipur, Sunel
- **Jhunjhunu** (4): Gudha Gorji, Pilani, Bissau, Mandawa
- **Jodhpur** (4): Kudi Bhagtasni, Chamu, Jhanwar, Shekhala
- **Karauli** (3): Balghat, Shri Mahaveer Ji, Suroth
- **Khairthal-Tijara** (3): Khairthal, Tapukara, Harsoli
- **Kota** (1): Chechat
- **Kotputli-Behror** (3): Narayanpur, Pawta, Mandhan
- **Nagaur** (2): Deh, Sanju
- **Phalodi** (5): Aau, Ghantiyali, Dechu, Bapini, Setrawa
- **Pratapgarh** (2): Dalot, Suhagpura
- **Rajsamand** (3): Kuwariya, Delwara, Sardargarh
- **Salumbar** (1): Jhallara
- **Sawai Madhopur** (3): Talawara, Barnala, Mitrapura
- **Sikar** (4): Nechhwa, Patan, Reengus, Sikar Gramin
- **Sirohi** (1): Deldar
- **Sri Ganganagar** (2): Gajsinghpur, Rawla
- **Tonk** (2): Aligarh, Nagar Fort
- **Udaipur** (8): Kanod, Kurabad, Ghasa, Nayagaon, Phalasia, Barapal, Bhindar, Sayra
