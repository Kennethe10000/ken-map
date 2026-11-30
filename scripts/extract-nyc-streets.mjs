import fs from "node:fs/promises";
import { File } from "node:buffer";
import { PMTiles, FileSource } from "pmtiles";
import { PbfReader } from "pbf";
import { VectorTile } from "@mapbox/vector-tile";

const mapPath = process.argv[2] || "public/nyc.pmtiles";
const outputPath = process.argv[3] || "nyc-streets.json";
const boundaryUrl = "https://services5.arcgis.com/GfwWNkhOj9bNBqoJ/ArcGIS/rest/services/v_NYC_Borough_Boundary/FeatureServer/0/query?where=1%3D1&outFields=BoroName&outSR=4326&f=geojson&maxAllowableOffset=0.001";
const response = await fetch(boundaryUrl);
if (!response.ok) throw new Error(`NYC boundary download failed: ${response.status}`);
const boundary = await response.json();
const polygons = boundary.features.flatMap((feature) =>
  feature.geometry.type === "MultiPolygon"
    ? feature.geometry.coordinates
    : [feature.geometry.coordinates],
);

function ringContains(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
        point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

function inCity(point) {
  return polygons.some((polygon) => ringContains(point, polygon[0]) &&
    !polygon.slice(1).some((hole) => ringContains(point, hole)));
}

const bytes = await fs.readFile(mapPath);
const pmtiles = new PMTiles(new FileSource(new File([bytes], "nyc.pmtiles")));
const zoom = 14;
const tileX = (lon) => Math.floor(((lon + 180) / 360) * 2 ** zoom);
const tileY = (lat) => Math.floor(((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2) * 2 ** zoom);
const names = new Set();
const drivingKinds = new Set(["minor_road", "major_road", "highway"]);

for (let x = tileX(-74.30); x <= tileX(-73.65); x++) {
  for (let y = tileY(40.95); y <= tileY(40.48); y++) {
    const tile = await pmtiles.getZxy(zoom, x, y);
    if (!tile) continue;
    const roads = new VectorTile(new PbfReader(new Uint8Array(tile.data))).layers.roads;
    if (!roads) continue;
    for (let i = 0; i < roads.length; i++) {
      const feature = roads.feature(i);
      if (!drivingKinds.has(feature.properties.kind)) continue;
      const geo = feature.toGeoJSON(x, y, zoom);
      const coordinates = geo.geometry.coordinates;
      const line = geo.geometry.type === "LineString" ? coordinates
        : geo.geometry.type === "MultiLineString" ? coordinates[0] : null;
      if (!line?.length || !inCity(line[Math.floor(line.length / 2)])) continue;
      for (const value of [feature.properties.name, feature.properties.ref]) {
        if (typeof value === "string" && value.trim()) names.add(value.trim());
      }
    }
  }
}

const streets = [...names].sort((a, b) => a.localeCompare(b, "en"));
await fs.writeFile(outputPath, JSON.stringify({
  format: "ken-map-nyc-streets-v1",
  source: mapPath,
  boundary: boundaryUrl,
  zoom,
  count: streets.length,
  streets,
}, null, 2));
console.log(`Saved ${streets.length} named driving roads to ${outputPath}`);
