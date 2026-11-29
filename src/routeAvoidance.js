// Return mapped readers close to the proposed route, nearest first.
export function readersNearRoute(coordinates, readers, radiusMeters = 80) {
  if (coordinates.length < 2) return [];
  const hits = [];
  for (const reader of readers) {
    let closest = Infinity;
    const metersPerLon = 111320 * Math.cos(reader.lat * Math.PI / 180);
    for (let i = 1; i < coordinates.length; i += 1) {
      const [lonA, latA] = coordinates[i - 1];
      const [lonB, latB] = coordinates[i];
      if (reader.lat < Math.min(latA, latB) - .001 ||
          reader.lat > Math.max(latA, latB) + .001 ||
          reader.lon < Math.min(lonA, lonB) - .002 ||
          reader.lon > Math.max(lonA, lonB) + .002) continue;
      const ax = (lonA - reader.lon) * metersPerLon;
      const ay = (latA - reader.lat) * 111320;
      const dx = (lonB - lonA) * metersPerLon;
      const dy = (latB - latA) * 111320;
      const fraction = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      closest = Math.min(closest, Math.hypot(ax + fraction * dx, ay + fraction * dy));
    }
    if (closest <= radiusMeters) hits.push({ reader, distance: closest });
  }
  return hits.sort((a, b) => a.distance - b.distance);
}
