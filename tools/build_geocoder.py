"""Build a small NYC search index from a New York OpenStreetMap PBF."""

import argparse
import sqlite3
from pathlib import Path

import osmium


WEST, SOUTH, EAST, NORTH = -74.30, 40.48, -73.65, 40.95
STREETS = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
    "unclassified", "residential", "living_street", "pedestrian",
}
POI_KEYS = ("amenity", "shop", "tourism", "leisure", "office", "historic")


def point_for(obj, street=False):
    if isinstance(obj, osmium.osm.Node):
        if obj.location.valid():
            return obj.location.lat, obj.location.lon
        return None
    points = [(node.location.lat, node.location.lon)
              for node in obj.nodes if node.location.valid()]
    if not points:
        return None
    if street:
        return points[len(points) // 2]
    return (sum(lat for lat, _ in points) / len(points),
            sum(lon for _, lon in points) / len(points))


def address(tags):
    number = tags.get("addr:housenumber")
    street = tags.get("addr:street")
    parts = [f"{number} {street}" if number else street] if street else []
    city = tags.get("addr:city")
    if city:
        parts.append(city)
    parts.append("NY " + tags["addr:postcode"] if tags.get("addr:postcode") else "NY")
    return ", ".join(parts)


def build(pbf, output):
    if not pbf.is_file():
        raise SystemExit(f"OSM file not found: {pbf}")
    output.parent.mkdir(parents=True, exist_ok=True)
    temp = output.with_suffix(output.suffix + ".building")
    temp.unlink(missing_ok=True)
    db = sqlite3.connect(temp)
    rows = []
    total = 0
    try:
        db.execute("CREATE VIRTUAL TABLE places USING fts5("
                   "display, lat UNINDEXED, lon UNINDEXED, "
                   "tokenize='unicode61 remove_diacritics 2')")

        def flush():
            nonlocal total
            if rows:
                db.executemany("INSERT INTO places(display, lat, lon) VALUES (?,?,?)", rows)
                total += len(rows)
                rows.clear()
                db.commit()
                print(f"{total:,} places indexed", flush=True)

        def add(display, point):
            if point is None:
                return
            lat, lon = point
            if WEST <= lon <= EAST and SOUTH <= lat <= NORTH:
                rows.append((display, lat, lon))
                if len(rows) >= 50_000:
                    flush()

        processor = (osmium.FileProcessor(str(pbf), osmium.osm.NODE | osmium.osm.WAY)
                     .with_locations()
                     .with_filter(osmium.filter.KeyFilter("addr:housenumber", "name")))
        for obj in processor:
            tags = obj.tags
            name = tags.get("name")
            if tags.get("addr:housenumber") and tags.get("addr:street"):
                line = address(tags)
                add(f"{name}, {line}" if name else line, point_for(obj))
            elif name and tags.get("place") and isinstance(obj, osmium.osm.Node):
                add(f"{name}, NY", point_for(obj))
            elif name and tags.get("highway") in STREETS and isinstance(obj, osmium.osm.Way):
                add(f"{name} (street), NY", point_for(obj, street=True))
            elif name and any(key in tags for key in POI_KEYS):
                add(f"{name}, {address(tags)}" if tags.get("addr:street") else f"{name}, NY",
                    point_for(obj))

        flush()
        db.execute("INSERT INTO places(places) VALUES('optimize')")
        db.commit()
    finally:
        db.close()
    temp.replace(output)
    print(f"Done: {total:,} places -> {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("output", type=Path, nargs="?",
                        default=Path(__file__).with_name("geocoder.db"))
    args = parser.parse_args()
    build(args.pbf, args.output)
