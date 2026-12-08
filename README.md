<div align="center">

# 🏝️ Maldives 3D Map ✈️

**The whole Maldives in your browser: 1,500+ islands, real reefs, harbours, roads and airports, built with three.js for a seaplane flying game.**

![three.js](https://img.shields.io/badge/three.js-r172-000000?logo=threedotjs&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES_modules-F7DF1E?logo=javascript&logoColor=black)
![WebGL2](https://img.shields.io/badge/WebGL-2.0-990000?logo=webgl&logoColor=white)
![Python](https://img.shields.io/badge/Python-data_tools-3776AB?logo=python&logoColor=white)
![No build step](https://img.shields.io/badge/build_step-none-2ea44f)
![Code licence MIT](https://img.shields.io/badge/code_licence-MIT-blue)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)

![GitHub stars](https://img.shields.io/github/stars/siyamex/Maldives-3D-Map?style=social)
![GitHub forks](https://img.shields.io/github/forks/siyamex/Maldives-3D-Map?style=social)
![Issues](https://img.shields.io/github/issues/siyamex/Maldives-3D-Map)
![Last commit](https://img.shields.io/github/last-commit/siyamex/Maldives-3D-Map)

![A resort island with water villas on its reef](docs/images/resort.jpg)

[✨ Features](#-features) · [📸 Gallery](#-gallery) · [🚀 Quick start](#-quick-start) · [🎮 Controls](#-controls) · [🧠 How it works](#-how-it-works) · [🗺️ Data](#️-data-and-credits) · [🤝 Contribute](#-contributing)

</div>

---

## ✨ Features

| | Feature | Details |
|---|---|---|
| 🌊 | **Ocean and reef water** | Depth-based colour (Beer-Lambert absorption), refraction, caustics, sun glitter, surf on reef edges |
| 🪸 | **Real reefs** | Reef flats, lagoons and sand or coral patches from the Allen Coral Atlas |
| 🏖️ | **Islands and beaches** | Coral-white sand, damp shoreline, village, city and airport ground |
| 🌴 | **Vegetation** | Coconut palms, broadleaf trees, screwpine and shrubs, instanced with near and far detail |
| ⚓ | **Harbours** | Concrete quays, rock breakwaters, jetties and moored dhonis |
| 🛫 | **Airports** | 21 runways with numbers and markings, taxiways, aprons and seaplane water lanes |
| 🌉 | **Bridges and roads** | The Sinamalé Bridge, island link roads and about 2,500 km of roads and paths |
| 🏘️ | **Buildings** | Over 38,000 building footprints |
| ☁️ | **Sky** | Custom sky dome with ray-marched cumulus clouds, cloud shadows and haze |
| ✈️ | **Seaplane** | Arcade flight with a chase camera |
| ⚡ | **Performance** | Tile streaming and adaptive resolution; about 20–50 FPS on an Intel UHD 620 laptop |

## 📸 Gallery

| 🌴 Palm forest and lagoon | ⚓ Island harbour |
|:---:|:---:|
| ![Palm covered island with a white beach](docs/images/palms.jpg) | ![Maafushi with its concrete harbour](docs/images/harbour.jpg) |
| 🛫 **Velana runway 18** | 🌉 **Sinamalé Bridge** |
| ![Runway markings at Velana International Airport](docs/images/runway.jpg) | ![Bridge from Malé to the airport island](docs/images/bridge.jpg) |
| 🛣️ **Addu link road** | ✈️ **Seaplane mode** |
| ![Road linking the islands of Addu](docs/images/addu.jpg) | ![Seaplane flying over an island](docs/images/flight.jpg) |
| ☁️ **Atolls from 6 km** | 🗺️ **Archipelago from 90 km** |
| ![Ring shaped reefs under scattered clouds](docs/images/atoll.jpg) | ![Atolls seen from high altitude](docs/images/country.jpg) |

## 🚀 Quick start

You need [Node.js](https://nodejs.org) and a browser with WebGL 2. There is nothing to install and nothing to build: three.js is included in `public/vendor/`.

```bash
git clone https://github.com/siyamex/Maldives-3D-Map.git
cd Maldives-3D-Map
node scripts/serve.mjs
```

Then open **http://localhost:5199/**

> Opening `index.html` directly from disk will not work, because browsers block module and data loading from `file://`.

## 🎮 Controls

| Action | Map view | Seaplane mode |
|---|---|---|
| Look around | 🖱️ Drag | Camera follows the plane |
| Zoom | Scroll | — |
| Move / speed | `W` `A` `S` `D` or arrows | `W` faster, `S` slower |
| Turn | Drag | `A` left, `D` right |
| Up | `E` or `Space` | `E` or `Space` climb |
| Down | `Q` or `Shift` | `Q` or `Shift` dive |
| Island details | Click an island | — |

Buttons at the top left jump to Malé, Hulhumalé, Maafushi, Addu City, Baa and the full archipelago.

## 🧠 How it works

```mermaid
flowchart LR
  subgraph Sources
    A[OneMap Maldives]
    B[OpenStreetMap]
    C[Allen Coral Atlas]
  end
  A --> D[Python scripts]
  B --> D
  C --> D
  D --> E[(public/data)]
  E --> F[MaldivesWorld<br/>islands, buildings, harbours,<br/>roads, trees]
  E --> G[SeaMap<br/>depth and seabed on the GPU]
  G --> H[OceanSystem<br/>water shader]
  F --> I[three.js scene]
  H --> I
  J[SkyAndClouds] --> I
```

- **One water surface.** A grid centred on the camera reads depth and seabed type from "SeaMap" textures baked on the GPU at several zoom levels.
- **Streaming.** Islands, buildings, reef tiles, harbours and roads load as you approach and unload behind you.
- **Shared atmosphere.** Haze and cloud shadows are one piece of GLSL, so land, water and trees match.
- **Coordinates.** Metres, with the origin at 73.2207° E, 3.2028° N. `+x` is east and `-z` is north.

The water and sky are this project's own shaders. No third-party water library is used.

### 📁 Project structure

```
├── index.html               # page and HUD
├── src/
│   ├── main.js              # renderer, camera, controls, labels
│   ├── environment/         # ocean, seabed maps, sky, clouds, atmosphere
│   ├── world/               # islands, buildings, trees, harbours, roads, airports
│   └── game/Seaplane.js     # flight model and aircraft
├── scripts/                 # local server and data processing
├── public/data/             # processed map data used by the app
├── data_raw/                # source downloads the scripts read
└── public/vendor/three/     # bundled three.js
```

## 🔧 Rebuilding the map data

Both the processed data and the source downloads (`data_raw/`, about 165 MB) are in the repository, so you only need this to refresh them.

```bash
pip install numpy pillow
python scripts/process_roads.py      # roads, bridges, airports (OpenStreetMap)
python scripts/process_harbours.py   # harbours (OpenStreetMap)
python scripts/process_habitat.py    # reefs and sea depth (Allen Coral Atlas, OneMap)
```

Delete the matching file in `data_raw/` to download a fresh copy.

> ⚠️ **Do not run `process_maldives_data.py` for now.** It writes an older, cell-based layout that does not match the data in this repository. Updating it is a [good first task](#-roadmap).

## 🗺️ Data and credits

| Data | Source | Terms |
|---|---|---|
| Buildings, harbours, roads, bridges, airports | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/) |
| Reef zones and seabed cover | © [Allen Coral Atlas](https://allencoralatlas.org) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Island, reef and lagoon outlines, sea depth | OneMap Maldives, Maldives Land and Survey Authority | ⚠️ No licence terms stated |
| Administrative boundaries (`data_raw/`) | [HDX](https://data.humdata.org) | See the dataset page |
| 3D engine | [three.js](https://threejs.org) | MIT |

**Keep the credit line** shown at the bottom of the app if you reuse the data. Check the OneMap terms with the Maldives Land and Survey Authority before using that data elsewhere, especially commercially.

Reef depths are typical values for each reef type, and bridge heights are estimates. **This map is for games and visualisation only, never for navigation.**

## 🛣️ Roadmap

- [ ] 🛬 Water landings and take-offs with float physics
- [ ] 🛩️ A detailed Twin Otter seaplane model and engine sound
- [ ] 🎯 Missions: resort transfers between water lanes
- [ ] 🌅 Time of day and weather controls
- [ ] 📱 Touch and gamepad controls
- [ ] 🏗️ Make `vite build` include the map data
- [ ] 🔁 Update `process_maldives_data.py` to the current data layout
- [ ] 🕌 Landmarks: Islamic Centre, ferry terminals, resort details
- [ ] ©️ Show Google's attribution for the optional satellite layer, or remove that option

## 🤝 Contributing

Contributions are welcome: shaders, flight physics, models, missions, performance, or fixing the map where you know the island.

1. 🍴 Fork the repository
2. 🌿 Create a branch: `git checkout -b feature/water-landing`
3. 💾 Commit your change
4. 🚀 Open a pull request with a screenshot

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. A missing road or building is best fixed in [OpenStreetMap](https://www.openstreetmap.org), then pulled in with the scripts above.

## 📄 Licence

The **code** is released under the [MIT licence](LICENSE).

The **map data** in `public/data/` and `data_raw/` is **not** covered by the MIT licence. Each source keeps its own terms, listed under [Data and credits](#️-data-and-credits).

<div align="center">

Made with 🌊 in the Maldives style · ⭐ Star the repo if you like it

</div>
