import { writeFile, rename } from "node:fs/promises";

const DATA_URL = "https://speedcams.us/data/cameras.json";
const CITY_URL = "https://speedcams.us/city/new-york/new-york/";
const TYPES = new Map([
  [0, "speed"],
  [1, "red_light"],
  [3, "school_zone"],
]);

const response = await fetch(DATA_URL);
if (!response.ok) throw new Error(`Camera download failed: ${response.status}`);
const data = await response.json();
if (!Array.isArray(data.rows) || !Array.isArray(data.sources)) {
  throw new Error("Unexpected SpeedCams.us data format");
}

const cityRows = data.rows.filter(
  (row) => row[7] === "New York City" && row[8] === "new-york",
);
const elements = cityRows.map((row) => {
  const kind = TYPES.get(row[3]);
  const lat = row[1];
  const lon = row[2];
  if (
    !kind ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < 40.48 ||
    lat > 40.95 ||
    lon < -74.3 ||
    lon > -73.65 ||
    !data.sources[row[10]]
  ) {
    throw new Error(`Invalid NYC camera row: ${row[0]}`);
  }
  return {
    id: String(row[0]),
    lat,
    lon,
    kind,
    name: String(row[4] || ""),
    direction: String(row[6] || ""),
    speedLimit: String(row[5] || ""),
    source: data.sources[row[10]],
  };
});

const counts = Object.fromEntries(
  [...TYPES.values()].map((kind) => [kind, elements.filter((item) => item.kind === kind).length]),
);
if (
  elements.length < 2000 ||
  new Set(elements.map((item) => item.id)).size !== elements.length ||
  counts.speed < 10 ||
  counts.school_zone < 1000 ||
  counts.red_light < 100
) {
  throw new Error(`Camera count failed validation: ${JSON.stringify(counts)}`);
}

const output = {
  source: "SpeedCams.us",
  sourceUrl: CITY_URL,
  datasetUrl: DATA_URL,
  generatedAt: new Date(data.generatedAt).toISOString(),
  note: "NYC ticket-derived sites are approximate intersections, not camera poles.",
  elements,
};
const temporaryFile = new URL("../public/cameras.json.tmp", import.meta.url);
const outputFile = new URL("../public/cameras.json", import.meta.url);
await writeFile(temporaryFile, JSON.stringify(output, null, 2) + "\n");
await rename(temporaryFile, outputFile);
console.log(`Saved ${elements.length} NYC cameras: ${JSON.stringify(counts)}`);
