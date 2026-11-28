"""Serve the offline SQLite search index on localhost:2323."""

import argparse
import json
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse


ABBREV = {
    "st": "street", "ave": "avenue", "blvd": "boulevard", "rd": "road",
    "dr": "drive", "pl": "place", "ct": "court", "ln": "lane",
    "pkwy": "parkway", "hwy": "highway", "n": "north", "s": "south",
    "e": "east", "w": "west",
}


def build_query(text):
    tokens = re.findall(r"\w+", text.lower(), flags=re.UNICODE)
    if not tokens:
        return None
    parts = []
    for index, token in enumerate(tokens):
        token = ABBREV.get(token, token)
        parts.append(f'"{token}"*' if index == len(tokens) - 1 else f'"{token}"')
    return " ".join(parts)


def make_handler(db_path):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlparse(self.path)
            if url.path != "/search":
                self.send_error(404)
                return
            query = parse_qs(url.query).get("q", [""])[0].strip()
            if not query or len(query) > 160:
                self.send_error(400, "Enter a shorter address")
                return
            match = build_query(query)
            results, seen = [], set()
            if match:
                with sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True) as db:
                    cursor = db.execute(
                        "SELECT display, lat, lon FROM places WHERE places MATCH ? "
                        "ORDER BY rank LIMIT 50", (match,))
                    for display, lat, lon in cursor:
                        key = (display, round(lat, 5), round(lon, 5))
                        if key in seen:
                            continue
                        seen.add(key)
                        results.append({"display_name": display, "lat": lat, "lon": lon})
                        if len(results) == 5:
                            break
            body = json.dumps(results).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    return Handler


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("db", type=Path, nargs="?",
                        default=Path(__file__).with_name("geocoder.db"))
    parser.add_argument("--host", default="127.0.0.1",
                        help="Listen address (use 0.0.0.0 only inside a private container network)")
    args = parser.parse_args()
    db_path = args.db.resolve()
    if not db_path.is_file():
        parser.error(f"Index not found: {db_path}. Run build_geocoder.py first.")
    server = ThreadingHTTPServer((args.host, 2323), make_handler(db_path))
    print(f"Offline geocoder on {args.host}:2323 (db: {db_path})", flush=True)
    server.serve_forever()
