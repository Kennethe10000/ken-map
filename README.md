# Ken Map

The map tiles, labels, camera lists, alerts, and address search use local data. Routing also needs the local Valhalla server.

## iPhone on cellular, with the laptop off

The static phone build can be hosted free on GitHub Pages. It contains the NYC map, GPS dot, camera and plate reader dots, alerts while Ken Map is open, saved places, and a **Navigate with Apple Maps** button for a selected pin. The address box opens Apple Maps search. Ken Map's own route drawing and offline address search are not yet available in this build. When Apple Maps is in front, Ken Map's camera alerts cannot run in the background.

To publish it, create a **public** GitHub repository named `ken-map` and push this project to its `main` branch. Do not add `custom_files`, `tools/geocoder.db`, or any credentials; `.gitignore` excludes the first two. In repository **Settings → Pages**, set the source to **GitHub Actions**. The included workflow builds the phone edition and publishes it. The site will be at `https://YOUR_USERNAME.github.io/ken-map/`. GitHub Pages makes the app and its public map and camera data visible to anyone with the URL.

You can check the phone build locally with `npm run build:phone`, followed by `npm run preview`. This check does not publish it.

On the iPhone, open that HTTPS address in Safari over cellular. Tap **Share → Add to Home Screen**. Allow location access when prompted. Tap a map location to save it or start driving directions in Apple Maps. The laptop can be shut down. This edition still needs cellular service; offline phone maps and local routing/search are separate work.

## Start the app

From `C:\Users\kenne\Desktop\ken-map`, use two terminals:

```powershell
python tools\geocoder_server.py tools\geocoder.db
```

```powershell
npm run dev
```

Open the URL printed by Vite. Search runs when you press Enter. Select a result or tap the map to add a destination. The place card can save that destination to Favorites; dropped pins can be named when saved. Open Favorites from the **☰** menu to select or remove a saved place. Favorites stay in this browser's local storage, so clearing browser data removes them. The **×** beside the search box cancels the current route, clears the destination pin, and closes the place card. Search data comes from OpenStreetMap contributors.

The geocoder listens only on `127.0.0.1:2323`. Vite forwards `/geocode/search` requests to it, so a phone viewing the app through the Pi will search the Pi's local index.

## Rebuild the offline search index

The index lives in `tools/geocoder.db`, outside `public`, and is excluded from Git. Its source file is `custom_files/new-york-latest.osm.pbf`.

On Windows, install the build dependency in a local Python environment and run:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install osmium
.\.venv\Scripts\python.exe tools\build_geocoder.py custom_files\new-york-latest.osm.pbf
```

The resulting SQLite file can be copied to the Pi. Python's standard library is sufficient to run the geocoder server there. Build the index again when the OSM source file is updated. On the Pi, start it with `python3 tools/geocoder_server.py tools/geocoder.db`.
