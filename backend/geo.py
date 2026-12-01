"""
AquaPilot Real-World Geospatial Engine
Handles:
- Geocoding & locality search (OpenStreetMap Nominatim + offline demonstration presets + disk cache)
- Overpass API retrieval for real roads, building footprints, and public facilities with rate-limit caching
- EPANET [COORDINATES] & [VERTICES] inspection, coordinate classification (WGS84, Projected UTM, Local Schematic, Missing)
- Pure-Python WGS84 <-> UTM inverse projection and documented local-anchor affine transformation
- Conservative OSM facility matching without fabricating unverified hydraulic connections
"""

from __future__ import annotations

import json
import logging
import math
import re
import time
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

logger = logging.getLogger("aquapilot.geo")

CACHE_PATH = Path(__file__).resolve().parent / "data" / "geo_cache.json"
CACHE_TTL_SECONDS = 24 * 3600  # 24 hours

DEFAULT_DEMO_LOCATION: Dict[str, Any] = {
    "location_name": "Vijayanagar, Mysuru, Karnataka, India",
    "short_name": "Vijayanagar, Mysuru",
    "lat": 12.333285,
    "lon": 76.612560,
    "stage_hint": "Vijayanagar 1st–4th Stage",
    "default_epsg": 32643,
}

PRESET_LOCATIONS: List[Dict[str, Any]] = [
    {
        "location_name": "Vijayanagar, Mysuru, Karnataka, India",
        "display_name": "Vijayanagar, Mysuru, Karnataka, India (Demonstration Anchor)",
        "lat": 12.333285,
        "lon": 76.612560,
        "type": "locality",
        "source": "preset",
    },
    {
        "location_name": "Vijayanagar 1st Stage, Mysuru, Karnataka, India",
        "display_name": "Vijayanagar 1st Stage, Mysuru, Karnataka, India",
        "lat": 12.3269,
        "lon": 76.6164,
        "type": "neighbourhood",
        "source": "preset",
    },
    {
        "location_name": "Vijayanagar 2nd Stage, Mysuru, Karnataka, India",
        "display_name": "Vijayanagar 2nd Stage, Mysuru, Karnataka, India",
        "lat": 12.3333,
        "lon": 76.6126,
        "type": "neighbourhood",
        "source": "preset",
    },
    {
        "location_name": "Vijayanagar 3rd Stage, Mysuru, Karnataka, India",
        "display_name": "Vijayanagar 3rd Stage, Mysuru, Karnataka, India",
        "lat": 12.3372,
        "lon": 76.6052,
        "type": "neighbourhood",
        "source": "preset",
    },
    {
        "location_name": "Vijayanagar 4th Stage, Mysuru, Karnataka, India",
        "display_name": "Vijayanagar 4th Stage, Mysuru, Karnataka, India",
        "lat": 12.3408,
        "lon": 76.5978,
        "type": "neighbourhood",
        "source": "preset",
    },
    {
        "location_name": "Mysuru City Centre, Karnataka, India",
        "display_name": "Mysuru City Centre, Mysuru, Karnataka, India",
        "lat": 12.3052,
        "lon": 76.6552,
        "type": "city",
        "source": "preset",
    },
    {
        "location_name": "Bengaluru, Karnataka, India",
        "display_name": "Bengaluru, Karnataka, India",
        "lat": 12.9716,
        "lon": 77.5946,
        "type": "city",
        "source": "preset",
    },
]

_MEM_CACHE: Dict[str, Any] = {"search": {}, "features": {}}
_CACHE_LOADED = False


def _load_disk_cache() -> Dict[str, Any]:
    global _MEM_CACHE, _CACHE_LOADED
    if _CACHE_LOADED:
        return _MEM_CACHE
    _CACHE_LOADED = True
    try:
        if CACHE_PATH.exists():
            data = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                _MEM_CACHE["search"] = data.get("search", {})
                _MEM_CACHE["features"] = data.get("features", {})
    except Exception as exc:
        logger.warning(f"Failed loading geo_cache.json: {exc}")
    return _MEM_CACHE


def _save_disk_cache() -> None:
    try:
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(json.dumps(_MEM_CACHE, ensure_ascii=False), encoding="utf-8")
    except Exception as exc:
        logger.warning(f"Failed writing geo_cache.json: {exc}")


# =========================================================
# 1. Geocoding / Location Search (Nominatim + Cached Presets)
# =========================================================
def search_locations(query: str, limit: int = 6) -> Dict[str, Any]:
    """
    Searches geographic localities using OpenStreetMap Nominatim with local caching
    and offline demonstration presets. Never invents fake coordinates if offline and unmatched.
    """
    q = (query or "").strip()
    if not q:
        return {"query": "", "results": PRESET_LOCATIONS[:limit], "provider": "preset", "cached": True}

    q_lower = q.lower()
    preset_matches = [
        p for p in PRESET_LOCATIONS
        if q_lower in p["location_name"].lower() or q_lower in p["display_name"].lower()
    ]

    cache = _load_disk_cache()
    cache_key = f"{q_lower}:{limit}"
    now = time.time()
    cached_entry = cache["search"].get(cache_key)
    if cached_entry and (now - cached_entry.get("ts", 0)) < CACHE_TTL_SECONDS:
        return {
            "query": q,
            "results": cached_entry["results"],
            "provider": cached_entry.get("provider", "nominatim_cache"),
            "cached": True,
        }

    results: List[Dict[str, Any]] = []
    provider_status = "nominatim"
    warning_msg: Optional[str] = None

    try:
        resp = httpx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": q, "format": "jsonv2", "addressdetails": 1, "limit": limit},
            headers={"User-Agent": "AquaPilot-GIS/1.0 (municipal-digital-twin)"},
            timeout=8.0,
        )
        if resp.status_code == 200:
            payload = resp.json()
            for item in payload:
                try:
                    lat_v = float(item["lat"])
                    lon_v = float(item["lon"])
                    disp = str(item.get("display_name") or item.get("name") or q)
                    short = str(item.get("name") or disp.split(",")[0]).strip()
                    results.append({
                        "location_name": disp,
                        "short_name": short,
                        "display_name": disp,
                        "lat": round(lat_v, 6),
                        "lon": round(lon_v, 6),
                        "type": str(item.get("type") or item.get("addresstype") or "place"),
                        "boundingbox": item.get("boundingbox"),
                        "source": "nominatim",
                    })
                except Exception:
                    continue
        else:
            provider_status = "nominatim_http_error"
            warning_msg = f"Nominatim returned HTTP {resp.status_code}."
    except Exception as exc:
        provider_status = "offline_fallback"
        warning_msg = f"Nominatim unavailable ({type(exc).__name__}); using cached/preset locations."

    # Merge unique preset matches cleanly without duplicating coordinates
    seen_coords = {(round(r["lat"], 3), round(r["lon"], 3)) for r in results}
    for pm in preset_matches:
        key = (round(pm["lat"], 3), round(pm["lon"], 3))
        if key not in seen_coords:
            results.append(pm)
            seen_coords.add(key)

    if results and provider_status == "nominatim":
        cache["search"][cache_key] = {"ts": now, "results": results, "provider": "nominatim"}
        _save_disk_cache()

    return {
        "query": q,
        "results": results[:limit],
        "provider": provider_status,
        "cached": False,
        "warning": warning_msg,
    }


# =========================================================
# 2. Real OSM Map Features via Overpass API (Cached & Bounded)
# =========================================================
def _classify_osm_facility(tags: Dict[str, Any]) -> Tuple[str, str]:
    amenity = str(tags.get("amenity", "")).lower()
    healthcare = str(tags.get("healthcare", "")).lower()
    shop = str(tags.get("shop", "")).lower()
    office = str(tags.get("office", "")).lower()
    man_made = str(tags.get("man_made", "")).lower()
    landuse = str(tags.get("landuse", "")).lower()
    building = str(tags.get("building", "")).lower()

    if amenity == "hospital" or healthcare == "hospital" or building == "hospital":
        return "Hospital", "Hospital"
    if amenity in ("clinic", "doctors", "dentist") or healthcare in ("clinic", "centre", "doctor"):
        return "Clinic", "Clinic"
    if amenity == "fire_station":
        return "Fire Station", "Fire Station"
    if amenity == "police":
        return "Police Station", "Police Station"
    if amenity in ("school", "kindergarten"):
        return "School", "School"
    if amenity in ("college", "university"):
        return "College", "College"
    if man_made in ("water_tower", "reservoir_covered", "water_works") or landuse == "reservoir" or amenity == "water_point":
        return "Water Storage", "Water Infrastructure"
    if amenity in ("townhall", "courthouse", "community_centre", "public_building") or office == "government":
        return "Government Building", "Government / Civic"
    if amenity in ("marketplace", "pharmacy") or shop:
        return "Shop", f"Commercial ({shop or amenity})"
    return "Public Facility", "Public Infrastructure"


def _clamp_bbox(south: float, west: float, north: float, east: float, max_span: float = 0.028) -> Tuple[float, float, float, float]:
    c_lat = (south + north) / 2.0
    c_lon = (west + east) / 2.0
    half_lat = min(max_span / 2.0, max(0.0045, abs(north - south) / 2.0))
    half_lon = min(max_span / 2.0, max(0.0045, abs(east - west) / 2.0))
    return (
        round(c_lat - half_lat, 4),
        round(c_lon - half_lon, 4),
        round(c_lat + half_lat, 4),
        round(c_lon + half_lon, 4),
    )


def fetch_real_osm_features(
    lat: float,
    lon: float,
    south: Optional[float] = None,
    west: Optional[float] = None,
    north: Optional[float] = None,
    east: Optional[float] = None,
    radius_m: int = 850,
) -> Dict[str, Any]:
    """
    Retrieves real mapped roads, building footprints, and facilities (hospitals, clinics,
    schools, colleges, police stations, fire stations, shops, public buildings, water towers)
    from OpenStreetMap Overpass API within a bounded area, with 24h local caching.
    """
    if south is None or west is None or north is None or east is None:
        dlat = max(0.004, min(0.015, radius_m / 111320.0))
        dlon = max(0.004, min(0.015, radius_m / (111320.0 * max(0.2, math.cos(math.radians(lat))))))
        south, west, north, east = lat - dlat, lon - dlon, lat + dlat, lon + dlon

    s, w, n, e = _clamp_bbox(south, west, north, east)
    cache_key = f"{s:.4f},{w:.4f},{n:.4f},{e:.4f}"
    cache = _load_disk_cache()
    now = time.time()

    cached = cache["features"].get(cache_key)
    if cached and (now - cached.get("ts", 0)) < CACHE_TTL_SECONDS:
        payload = dict(cached["data"])
        payload["cached"] = True
        return payload

    overpass_query = f"""
[out:json][timeout:18];
(
  way["highway"~"primary|secondary|tertiary|residential|unclassified|living_street"]({s},{w},{n},{e});
  way["building"]({s},{w},{n},{e});
  node["amenity"~"hospital|clinic|doctors|school|college|university|police|fire_station|townhall|marketplace|pharmacy|water_point"]({s},{w},{n},{e});
  way["amenity"~"hospital|clinic|doctors|school|college|university|police|fire_station|townhall|marketplace|pharmacy|water_point"]({s},{w},{n},{e});
  node["healthcare"]({s},{w},{n},{e});
  way["healthcare"]({s},{w},{n},{e});
  node["shop"]({s},{w},{n},{e});
  way["shop"]({s},{w},{n},{e});
  node["office"="government"]({s},{w},{n},{e});
  way["office"="government"]({s},{w},{n},{e});
  node["man_made"~"water_tower|reservoir_covered|water_works"]({s},{w},{n},{e});
  way["man_made"~"water_tower|reservoir_covered|water_works"]({s},{w},{n},{e});
  way["landuse"="reservoir"]({s},{w},{n},{e});
);
out center geom qt;
""".strip()

    endpoints = [
        "https://overpass.kumi.systems/api/interpreter",
        "https://overpass-api.de/api/interpreter",
    ]
    raw_elements: Optional[List[Dict[str, Any]]] = None
    last_err: Optional[str] = None
    used_endpoint: Optional[str] = None

    for url in endpoints:
        try:
            resp = httpx.post(
                url,
                data={"data": overpass_query},
                headers={"User-Agent": "AquaPilot-GIS/1.0 (municipal-digital-twin)"},
                timeout=7.0,
            )
            if resp.status_code == 200:
                data = resp.json()
                raw_elements = data.get("elements", [])
                used_endpoint = url
                break
            last_err = f"HTTP {resp.status_code}"
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {str(exc)[:80]}"

    # Fast official OpenStreetMap API v0.6 /map fallback when Overpass mirrors are busy/timed out
    if raw_elements is None:
        ms, mw, mn, me = _clamp_bbox(s, w, n, e, max_span=0.012)
        try:
            osm_resp = httpx.get(
                "https://api.openstreetmap.org/api/0.6/map",
                params={"bbox": f"{mw},{ms},{me},{mn}"},
                headers={"Accept": "application/json", "User-Agent": "AquaPilot-GIS/1.0 (municipal-digital-twin)"},
                timeout=12.0,
            )
            if osm_resp.status_code == 200:
                raw_osm = osm_resp.json().get("elements", [])
                node_coords = {
                    el["id"]: (el["lat"], el["lon"])
                    for el in raw_osm
                    if el.get("type") == "node" and "lat" in el and "lon" in el
                }
                for el in raw_osm:
                    if el.get("type") == "way" and isinstance(el.get("nodes"), list):
                        pts = [
                            {"lat": node_coords[nid][0], "lon": node_coords[nid][1]}
                            for nid in el["nodes"]
                            if nid in node_coords
                        ]
                        if pts:
                            el["geometry"] = pts
                            el["center"] = {
                                "lat": sum(p["lat"] for p in pts) / len(pts),
                                "lon": sum(p["lon"] for p in pts) / len(pts),
                            }
                raw_elements = raw_osm
                used_endpoint = "https://api.openstreetmap.org/api/0.6/map"
            else:
                last_err = f"OSM v0.6 HTTP {osm_resp.status_code}"
        except Exception as exc:
            last_err = f"{type(exc).__name__}: {str(exc)[:80]}"

    if raw_elements is None:
        return {
            "provider_status": "unavailable",
            "provider": "OpenStreetMap / Overpass API",
            "attribution": "© OpenStreetMap contributors",
            "bbox": {"south": s, "west": w, "north": n, "east": e},
            "roads": [],
            "building_footprints": [],
            "facilities": [],
            "counts": {"roads": 0, "building_footprints": 0, "facilities": 0},
            "cached": False,
            "warning": f"Real GIS feature lookup unavailable ({last_err}). OpenStreetMap street tiles and hydraulic simulation remain active.",
        }

    roads: List[Dict[str, Any]] = []
    building_footprints: List[Dict[str, Any]] = []
    facilities: List[Dict[str, Any]] = []
    seen_fac_ids = set()

    tracked_amenities = {
        "hospital", "clinic", "doctors", "dentist", "school", "college", "university",
        "kindergarten", "police", "fire_station", "townhall", "courthouse",
        "community_centre", "public_building", "marketplace", "pharmacy", "water_point",
    }

    for el in raw_elements:
        el_type = el.get("type")
        el_id = el.get("id")
        tags = el.get("tags") or {}
        geom = el.get("geometry")

        # Facilities (curated civic, medical, education, emergency, shop & water infrastructure)
        amenity_val = str(tags.get("amenity", "")).lower()
        man_made_val = str(tags.get("man_made", "")).lower()
        is_fac = (
            (amenity_val in tracked_amenities)
            or ("healthcare" in tags)
            or ("shop" in tags)
            or (str(tags.get("office", "")).lower() == "government")
            or (man_made_val in ("water_tower", "reservoir_covered", "water_works"))
            or (str(tags.get("landuse", "")).lower() == "reservoir")
        )

        if is_fac:
            f_lat = el.get("lat")
            f_lon = el.get("lon")
            if f_lat is None or f_lon is None:
                center = el.get("center") or {}
                f_lat = center.get("lat")
                f_lon = center.get("lon")
            if f_lat is not None and f_lon is not None:
                cat, subcat = _classify_osm_facility(tags)
                fac_uid = f"osm-{el_type}-{el_id}"
                if fac_uid not in seen_fac_ids:
                    seen_fac_ids.add(fac_uid)
                    disp_name = tags.get("name") or tags.get("brand") or f"Mapped {cat}"
                    addr_parts = [
                        tags.get("addr:housenumber"),
                        tags.get("addr:street"),
                        tags.get("addr:suburb") or tags.get("addr:neighbourhood"),
                        tags.get("addr:city"),
                    ]
                    addr_str = ", ".join([p for p in addr_parts if p])
                    facilities.append({
                        "id": fac_uid,
                        "osm_id": el_id,
                        "osm_type": el_type,
                        "name": disp_name,
                        "category": cat,
                        "subcategory": subcat,
                        "lat": round(float(f_lat), 6),
                        "lon": round(float(f_lon), 6),
                        "address": addr_str or None,
                        "tags": {
                            k: v for k, v in tags.items()
                            if k in ("name", "amenity", "healthcare", "shop", "office", "man_made", "building", "phone", "opening_hours")
                        },
                        "data_tier": "real_osm",
                        "verified_service_connection": False,
                        "connected_junction": None,
                        "connection_note": "Real OpenStreetMap feature. Service connection unverified (geographical proximity does not prove hydraulic connection).",
                    })

        # Building footprints (polygons)
        if el_type == "way" and "building" in tags and isinstance(geom, list) and len(geom) >= 3:
            if len(building_footprints) < 700:
                coords = [[round(float(pt["lat"]), 6), round(float(pt["lon"]), 6)] for pt in geom if "lat" in pt and "lon" in pt]
                if len(coords) >= 3:
                    building_footprints.append({
                        "id": f"bldg-{el_id}",
                        "name": tags.get("name"),
                        "building_kind": tags.get("building", "yes"),
                        "coords": coords,
                    })

        # Mapped roads
        if el_type == "way" and "highway" in tags and isinstance(geom, list) and len(geom) >= 2:
            if len(roads) < 350:
                coords = [[round(float(pt["lat"]), 6), round(float(pt["lon"]), 6)] for pt in geom if "lat" in pt and "lon" in pt]
                if len(coords) >= 2:
                    roads.append({
                        "id": f"road-{el_id}",
                        "name": tags.get("name"),
                        "highway": tags.get("highway"),
                        "coords": coords,
                    })

    result = {
        "provider_status": "ok",
        "provider": f"OpenStreetMap / Overpass API ({used_endpoint})",
        "attribution": "© OpenStreetMap contributors",
        "bbox": {"south": s, "west": w, "north": n, "east": e},
        "roads": roads,
        "building_footprints": building_footprints,
        "facilities": facilities[:350],
        "counts": {
            "roads": len(roads),
            "building_footprints": len(building_footprints),
            "facilities": min(len(facilities), 350),
        },
        "cached": False,
        "warning": None,
    }

    cache["features"][cache_key] = {"ts": now, "data": result}
    _save_disk_cache()
    return result


# =========================================================
# 3. EPANET [COORDINATES] & [VERTICES] Inspection + CRS Conversion
# =========================================================
def parse_inp_sections(file_path: str) -> Dict[str, Any]:
    """
    Directly inspects raw [TITLE], [COORDINATES], and [VERTICES] sections in an EPANET .inp file.
    """
    text = Path(file_path).read_text(encoding="utf-8", errors="ignore")
    section = None
    title_lines: List[str] = []
    coordinates: Dict[str, Tuple[float, float]] = {}
    vertices: Dict[str, List[Tuple[float, float]]] = {}
    epsg_hint: Optional[int] = None
    synthetic_hint = False

    epsg_re = re.compile(r"EPSG[:\s_-]*(\d{4,5})", re.IGNORECASE)

    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            continue

        # Inspect comments for CRS / EPSG or synthetic disclaimers
        if stripped.startswith(";"):
            low = stripped.lower()
            if "synthetic" in low or "demonstration only" in low or "not an as-built" in low:
                synthetic_hint = True
            m = epsg_re.search(stripped)
            if m:
                try:
                    epsg_hint = int(m.group(1))
                except ValueError:
                    pass
            if section == "TITLE":
                title_lines.append(stripped.lstrip("; ").strip())
            continue

        # Strip inline semicolon comments
        code_part = stripped.split(";", 1)[0].strip()
        if not code_part:
            continue

        if code_part.startswith("[") and code_part.endswith("]"):
            section = code_part.strip("[]").strip().upper()
            continue

        if section == "TITLE":
            title_lines.append(code_part)
            if "demonstration" in code_part.lower() or "synthetic" in code_part.lower():
                synthetic_hint = True
            m = epsg_re.search(code_part)
            if m:
                try:
                    epsg_hint = int(m.group(1))
                except ValueError:
                    pass
        elif section == "COORDINATES":
            parts = code_part.split()
            if len(parts) >= 3:
                try:
                    coordinates[parts[0]] = (float(parts[1]), float(parts[2]))
                except ValueError:
                    pass
        elif section == "VERTICES":
            parts = code_part.split()
            if len(parts) >= 3:
                try:
                    vertices.setdefault(parts[0], []).append((float(parts[1]), float(parts[2])))
                except ValueError:
                    pass

    return {
        "title": " | ".join([t for t in title_lines if t][:3]),
        "coordinates": coordinates,
        "vertices": vertices,
        "epsg_hint": epsg_hint,
        "synthetic_hint": synthetic_hint,
    }


def utm_to_wgs84(easting: float, northing: float, zone: int = 43, northern_hemisphere: bool = True) -> Tuple[float, float]:
    """
    Accurate pure-Python inverse Transverse Mercator projection converting WGS84 UTM (Easting, Northing)
    to geographic (lat, lon) in decimal degrees (Snyder / Karney series).
    """
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    e_prime2 = e2 / (1.0 - e2)
    k0 = 0.9996

    x = easting - 500000.0
    y = northing if northern_hemisphere else (northing - 10000000.0)

    M = y / k0
    mu = M / (a * (1.0 - e2 / 4.0 - 3.0 * (e2 ** 2) / 64.0 - 5.0 * (e2 ** 3) / 256.0))

    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    j1 = 3.0 * e1 / 2.0 - 27.0 * (e1 ** 3) / 32.0
    j2 = 21.0 * (e1 ** 2) / 16.0 - 55.0 * (e1 ** 4) / 32.0
    j3 = 151.0 * (e1 ** 3) / 96.0
    j4 = 1097.0 * (e1 ** 4) / 512.0

    fp = mu + j1 * math.sin(2.0 * mu) + j2 * math.sin(4.0 * mu) + j3 * math.sin(6.0 * mu) + j4 * math.sin(8.0 * mu)

    sin_fp = math.sin(fp)
    cos_fp = math.cos(fp)
    tan_fp = math.tan(fp)

    C1 = e_prime2 * (cos_fp ** 2)
    T1 = tan_fp ** 2
    R1 = a * (1.0 - e2) / ((1.0 - e2 * (sin_fp ** 2)) ** 1.5)
    N1 = a / math.sqrt(1.0 - e2 * (sin_fp ** 2))
    D = x / (N1 * k0)

    Q1 = N1 * tan_fp / R1
    Q2 = (D ** 2) / 2.0
    Q3 = (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * (C1 ** 2) - 9.0 * e_prime2) * (D ** 4) / 24.0
    Q4 = (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * (T1 ** 2) - 252.0 * e_prime2 - 3.0 * (C1 ** 2)) * (D ** 6) / 720.0
    lat_rad = fp - Q1 * (Q2 - Q3 + Q4)

    Q5 = D
    Q6 = (1.0 + 2.0 * T1 + C1) * (D ** 3) / 6.0
    Q7 = (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * (C1 ** 2) + 8.0 * e_prime2 + 24.0 * (T1 ** 2)) * (D ** 5) / 120.0
    lon0_deg = (zone - 1) * 6 - 180 + 3
    lon_rad = math.radians(lon0_deg) + (Q5 - Q6 + Q7) / max(1e-9, cos_fp)

    return round(math.degrees(lat_rad), 7), round(math.degrees(lon_rad), 7)


def classify_coordinates(
    coords: List[Tuple[float, float]],
    epsg_hint: Optional[int] = None,
    coord_mode: str = "auto",
) -> str:
    """
    Classifies EPANET coordinates strictly into:
    - 'geographic_wgs84'
    - 'projected_utm'
    - 'local_schematic'
    - 'missing_or_invalid'
    Never silently classifies small local schematic grids (like 0..100 or 0..1000) as WGS84 GPS.
    """
    non_zero = [(x, y) for (x, y) in coords if x is not None and y is not None and not (abs(x) < 1e-12 and abs(y) < 1e-12)]
    # Check even if one node is (0, 0) as in J001 (0, 0) alongside non-zero coords
    if len(coords) == 0 or len(non_zero) == 0:
        return "missing_or_invalid"

    mode = (coord_mode or "auto").lower()
    if mode in ("geographic", "geographic_wgs84", "wgs84"):
        return "geographic_wgs84"
    if mode in ("projected", "projected_utm", "utm"):
        return "projected_utm"
    if mode in ("local", "local_schematic", "anchored"):
        return "local_schematic"

    if epsg_hint == 4326:
        return "geographic_wgs84"
    if epsg_hint and ((32601 <= epsg_hint <= 32660) or (32701 <= epsg_hint <= 32760)):
        return "projected_utm"

    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    span_x = max_x - min_x
    span_y = max_y - min_y

    # Projected UTM meter range heuristic
    if (100000.0 <= min_x <= 950000.0) and (0.0 <= min_y <= 10000000.0) and (span_x > 20.0 or span_y > 20.0):
        return "projected_utm"

    # Strict WGS84 geographic check:
    # Must fall within lat/lon degree bounds, cover realistic city/district degree span (< 5°),
    # and NOT be simple small positive CAD boxes like 0..100 or 10..90 integers.
    in_deg_box = (-180.0 <= min_x <= 180.0) and (-180.0 <= max_x <= 180.0) and (-90.0 <= min_y <= 90.0) and (-90.0 <= max_y <= 90.0)
    if in_deg_box and (0.0 < max(span_x, span_y) < 5.0):
        has_fine_decimals = any((abs(x - round(x, 2)) > 1e-4) or (abs(y - round(y, 2)) > 1e-4) for x, y in non_zero)
        looks_like_small_cad = (0.0 <= min_x <= 100.0 and 0.0 <= max_x <= 100.0 and 0.0 <= min_y <= 100.0 and 0.0 <= max_y <= 100.0 and not has_fine_decimals)
        if has_fine_decimals and not looks_like_small_cad:
            return "geographic_wgs84"

    return "local_schematic"


def transform_xy_to_latlon(
    x: float,
    y: float,
    classification: str,
    anchor_lat: float,
    anchor_lon: float,
    origin_x: float,
    origin_y: float,
    scale_m_per_unit: float = 1.0,
    rotation_deg: float = 0.0,
    epsg_code: Optional[int] = None,
) -> Tuple[float, float]:
    """
    Transforms a raw coordinate (x, y) into WGS84 (lat, lon) using the classified CRS
    or an explicit local-anchor affine transformation.
    """
    if classification == "geographic_wgs84":
        return round(float(y), 7), round(float(x), 7)

    if classification == "projected_utm":
        code = epsg_code or DEFAULT_DEMO_LOCATION["default_epsg"]
        northern = True
        zone = 43
        if 32601 <= code <= 32660:
            zone = code - 32600
            northern = True
        elif 32701 <= code <= 32760:
            zone = code - 32700
            northern = False
        return utm_to_wgs84(float(x), float(y), zone=zone, northern_hemisphere=northern)

    # Local schematic / fallback layout -> documented metric offset from geographic anchor
    dx_m = (float(x) - origin_x) * scale_m_per_unit
    dy_m = (float(y) - origin_y) * scale_m_per_unit

    if abs(rotation_deg) > 1e-6:
        rad = math.radians(rotation_deg)
        cos_r, sin_r = math.cos(rad), math.sin(rad)
        rx = dx_m * cos_r - dy_m * sin_r
        ry = dx_m * sin_r + dy_m * cos_r
        dx_m, dy_m = rx, ry

    meters_per_deg_lat = 111320.0
    meters_per_deg_lon = max(1000.0, 111320.0 * math.cos(math.radians(anchor_lat)))
    lat = anchor_lat + (dy_m / meters_per_deg_lat)
    lon = anchor_lon + (dx_m / meters_per_deg_lon)
    return round(lat, 7), round(lon, 7)


# =========================================================
# 4. Conservative Facility Matching (Never Fabricate Hydraulic Links)
# =========================================================
def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def match_facilities_with_osm(
    hydraulic_facilities: List[Dict[str, Any]],
    osm_facilities: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """
    Matches uploaded/registered network facilities against real OpenStreetMap facilities
    ONLY when names strongly align (or verified coordinates match closely).
    Never invents real coordinates for unmatched simulated/model facilities.
    """
    matched_results: List[Dict[str, Any]] = []
    for fac in hydraulic_facilities:
        f_name = str(fac.get("name") or "").strip()
        f_type = str(fac.get("facility_type") or "").strip().lower()
        f_lat = fac.get("lat")
        f_lon = fac.get("lon")
        best_osm = None
        best_score = 0.0

        for osm in osm_facilities:
            o_name = str(osm.get("name") or "").strip()
            if not o_name or o_name.startswith("Mapped "):
                continue
            name_sim = SequenceMatcher(None, f_name.lower(), o_name.lower()).ratio()
            o_cat = str(osm.get("category") or "").lower()
            cat_bonus = 0.08 if (f_type and (f_type in o_cat or o_cat in f_type)) else 0.0
            score = name_sim + cat_bonus

            # Proximity check if hydraulic facility came with coordinates (e.g. GeoJSON/CSV)
            if f_lat is not None and f_lon is not None:
                dist = haversine_m(float(f_lat), float(f_lon), float(osm["lat"]), float(osm["lon"]))
                if dist <= 120.0 and cat_bonus > 0:
                    score = max(score, 0.85)
                elif dist > 1200.0:
                    score -= 0.25

            if score > best_score:
                best_score = score
                best_osm = osm

        if best_osm and best_score >= 0.78:
            matched_results.append({
                "hydraulic_facility": fac,
                "matched": True,
                "confidence": round(min(1.0, best_score), 2),
                "osm_facility": best_osm,
            })
        else:
            matched_results.append({
                "hydraulic_facility": fac,
                "matched": False,
                "confidence": round(best_score, 2),
                "osm_facility": None,
            })
    return matched_results
