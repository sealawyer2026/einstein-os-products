#!/usr/bin/env python3
"""S2 派生：从县界 GeoJSON 计算每个县的近似面积（km²），补 S1 GDP 源面积缺失。

方法：等距圆柱近似（以县质心纬度压缩经度），对每个环做 shoelace；
      Polygon = 外环 - 内环，MultiPolygon = 各多边形求和。精度约 ±2%，足够 tile yield 用。
输出：data/county_area.json { meta, areas: {code: km2} }
"""
import glob
import json
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = sorted(glob.glob(os.path.join(ROOT, "data", "basemap", "city", "*.geojson")))
OUT = os.path.join(ROOT, "data", "county_area.json")

KM_PER_DEG_LAT = 110.574
KM_PER_DEG_LON_EQ = 111.320


def ring_area_km2(ring, lat0):
    if len(ring) < 3:
        return 0.0
    kx = KM_PER_DEG_LON_EQ * math.cos(math.radians(lat0))
    ky = KM_PER_DEG_LAT
    s = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i][0] * kx, ring[i][1] * ky
        x2, y2 = ring[i + 1][0] * kx, ring[i + 1][1] * ky
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def polygon_area_km2(poly, lat0):
    if not poly:
        return 0.0
    a = ring_area_km2(poly[0], lat0)
    for hole in poly[1:]:
        a -= ring_area_km2(hole, lat0)
    return max(a, 0.0)


def feature_area_km2(geom):
    if not geom:
        return 0.0
    lat0 = 35.0
    # 用坐标均值做投影纬度（比固定 35N 更准）
    coords = geom.get("coordinates") or []
    try:
        if geom["type"] == "Polygon":
            pts = coords[0]
        else:
            pts = coords[0][0]
        if pts:
            lat0 = sum(p[1] for p in pts) / len(pts)
    except Exception:
        pass
    if geom["type"] == "Polygon":
        return polygon_area_km2(coords, lat0)
    if geom["type"] == "MultiPolygon":
        return sum(polygon_area_km2(p, lat0) for p in coords)
    return 0.0


def main():
    areas = {}
    names = {}
    dup = 0
    for f in FILES:
        try:
            d = json.load(open(f, encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            print("skip", f, e)
            continue
        for ft in d.get("features", []):
            p = ft.get("properties") or {}
            code = p.get("code")
            if not code:
                continue
            a = feature_area_km2(ft.get("geometry"))
            if code in areas and a > areas[code] * 1.2:
                # 同县多面重复（S1 已知问题）：同一几何重复出现时取最大，不累加
                dup += 1
            if a > areas.get(code, 0):
                areas[code] = a
                names[code] = p.get("name")
    areas = {k: round(v, 2) for k, v in areas.items() if v > 0}
    out = {
        "meta": {
            "source": "data/basemap/city/*.geojson（民政部国家地名信息库县界）",
            "method": "等距圆柱近似 + shoelace；Polygon 外环减内环，MultiPolygon 求和；同码取最大面",
            "generated_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
            "count": len(areas),
            "caveat": "派生面积，精度约 ±2%；panel 标注「县界测算」，仅用于缺失兜底与密度参考",
        },
        "areas": areas,
    }
    json.dump(out, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {OUT}: {len(areas)} counties, dup_features={dup}")
    for code in ["110102", "110108", "110115", "232701", "310106", "440305", "620102"]:
        print(code, names.get(code), areas.get(code))


if __name__ == "__main__":
    main()
