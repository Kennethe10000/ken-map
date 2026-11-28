const DEFAULT_GEOCODER_URL = "http://127.0.0.1:2323/search";

export function createGeocodeMiddleware({ fetchImpl = fetch } = {}) {
  const geocoderUrl = process.env.KEN_MAP_GEOCODER_URL || DEFAULT_GEOCODER_URL;
  const enabled = process.env.KEN_MAP_GEOCODER_ENABLED !== "false";
  const cache = new Map();
  const pending = new Map();
  async function search(query, key) {
    const request = (async () => {
      const url = new URL(geocoderUrl);
      url.searchParams.set("q", query);

      const response = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`Offline geocoder returned ${response.status}`);
      const results = await response.json();
      if (!Array.isArray(results)) throw new Error("Invalid geocoder response");

      const places = results
        .filter((item) =>
          Number.isFinite(Number(item.lat)) &&
          Number.isFinite(Number(item.lon)) &&
          typeof item.display_name === "string",
        )
        .slice(0, 5)
        .map(({ place_id, display_name, lat, lon }) => ({
          place_id,
          display_name,
          lat: Number(lat),
          lon: Number(lon),
        }));
      if (cache.size >= 500) cache.delete(cache.keys().next().value);
      cache.set(key, places);
      return places;
    })();

    pending.set(key, request);
    request.then(
      () => pending.delete(key),
      () => pending.delete(key),
    );
    return request;
  }

  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://ken-map.local");
    if (url.pathname !== "/geocode/search") return next();

    const send = (status, body) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(body));
    };
    if (req.method !== "GET") return send(405, { error: "Method not allowed" });
    if (!enabled) return send(503, { error: "Search unavailable" });

    const query = (url.searchParams.get("q") || "").trim().replace(/\s+/g, " ");
    if (!query || query.length > 160) return send(400, { error: "Enter a shorter address" });
    const key = query.toLowerCase();
    if (cache.has(key)) return send(200, cache.get(key));

    try {
      const places = await (pending.get(key) || search(query, key));
      send(200, places);
    } catch (error) {
      console.error("Geocoder request failed:", error);
      send(502, { error: "Search unavailable" });
    }
  };
}
