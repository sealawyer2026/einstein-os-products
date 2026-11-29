#!/usr/bin/env python3
"""S1 reconcile：县 ↔ 六边形归属映射（真实数据→游戏地图的桥接层）。

输入：
  data/basemap/city/*.geojson   S0 已下载的县界（GCJ-02/CGCS2000 经纬度）
输出：
  data/hex_to_county.json       {hex_key: {county_code, county_name, share, counties:[…]}}
  其中 hex_key = q,r（axial 坐标，与 src/hexgrid.js / verify/hexgrid_py.py 同公式）

算法：
  1. 每个县取其全部 ring 的顶点采样 + 质心，投影到 25km 六边形（point-in-hex）。
  2. 每个六边形记录落入的县及其顶点权重；归属县 = 权重最大者（面积占比代理）。
  3. 对大县跨多格的情况天然支持：一个县可出现在多个六边形里。
  4. share = 该县顶点权重 / 格内总权重（近似面积占比，S4 摊分用）。

已知取舍（v1）：
  用顶点密度近似面积权重，对狭长县略有偏差；精确版 S4 换 shapely 面积交集。
  全国 8879 格 × 2863 县边界环顶点（~200 万点）纯 Python 跑约 1-2 分钟，可接受。
"""
import glob
import json
import math
import os
import sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "verify"))
from hexgrid_py import (  # noqa: E402
    BBOX, HEX_R_KM, _axial_to_km, _km_to_axial, _project, grid_stats,
)

BASEMAP_DIR = os.path.join(ROOT, "data", "basemap", "city")
OUT_PATH = os.path.join(ROOT, "data", "hex_to_county.json")


def hex_center(q, r):
    """axial → 经纬度（km 平面反投影）。"""
    x, y = _axial_to_km(q, r)
    lon = x / (111.32 * math.cos(math.radians(35)))
    lat = -y / 111.32
    return lon, lat


def point_in_hex(lon, lat, q, r, tol_factor=1.0):
    """点是否在六边形内（以中心距离 + 内切圆半径判断，保守用外接圆）。"""
    clon, clat = hex_center(q, r)
    dx = (lon - clon) * 111.32 * math.cos(math.radians((lat + clat) / 2))
    dy = (lat - clat) * 111.32
    dist = math.hypot(dx, dy)
    # 外接圆半径 = HEX_R_KM；内切 = 0.866*R。用外接圆会重叠，用内切会漏。
    # 折中：外接圆判定，重叠格由 share 权重自然分摊。
    return dist <= HEX_R_KM * tol_factor


def main():
    # 1. 建网格索引 —— 注意：axial q/r 是斜轴，不能只取 bbox 对角两点；
    #    必须对 bbox 四角都投影取 q/r，再取包络矩形，否则东北/西北角被裁（漠河/喀什bug）
    stats = grid_stats()
    pmin_x, pmin_y = _project(BBOX["lonMin"], BBOX["latMax"])
    pmax_x, pmax_y = _project(BBOX["lonMax"], BBOX["latMin"])
    corners = [
        _km_to_axial(pmin_x, pmin_y),
        _km_to_axial(pmax_x, pmin_y),
        _km_to_axial(pmin_x, pmax_y),
        _km_to_axial(pmax_x, pmax_y),
    ]
    q0 = min(c[0] for c in corners) - 1
    q1 = max(c[0] for c in corners) + 1
    r0 = min(c[1] for c in corners) - 1
    r1 = max(c[1] for c in corners) + 1

    hex_cells = {}
    for r in range(r0, r1 + 1):
        for q in range(q0, q1 + 1):
            x, y = _axial_to_km(q, r)
            if x < pmin_x - HEX_R_KM * 2 or x > pmax_x + HEX_R_KM * 2:
                continue
            if y < pmin_y - HEX_R_KM * 2 or y > pmax_y + HEX_R_KM * 2:
                continue
            hex_cells[(q, r)] = {"counties": defaultdict(float), "n": 0}

    # 2. 逐县采样顶点+质心
    files = sorted(glob.glob(os.path.join(BASEMAP_DIR, "*.geojson")))
    print(f"载入 {len(files)} 个市片县界...")
    n_county = 0
    for fp in files:
        with open(fp, encoding="utf-8") as f:
            gj = json.load(f)
        for feat in gj.get("features", []):
            props = feat.get("properties", {})
            code = props.get("code")
            name = props.get("name", "")
            if not code:
                continue
            n_county += 1
            geom = feat.get("geometry", {})
            polys = []
            if geom.get("type") == "Polygon":
                polys = [geom["coordinates"]]
            elif geom.get("type") == "MultiPolygon":
                polys = geom["coordinates"]
            pts = []
            for poly in polys:
                for ring in poly:
                    pts.extend(ring)
            if not pts:
                continue
            # 质心（简单平均，v1 足够）
            clon = sum(p[0] for p in pts) / len(pts)
            clat = sum(p[1] for p in pts) / len(pts)
            # 顶点降采样（每环最多 60 点）+ 质心 + bbox 四角
            sample = pts[::max(1, len(pts) // 60)][:60]
            sample = sample + [(clon, clat)]
            w_vertex = 1.0 / len(sample)

            for lon, lat in sample:
                qf, rf = _km_to_axial(*_project(lon, lat))
                # 检查该点及其邻近格（顶点跨格）
                for qq in (qf - 1, qf, qf + 1):
                    for rr in (rf - 1, rf, rf + 1):
                        cell = hex_cells.get((qq, rr))
                        if cell and point_in_hex(lon, lat, qq, rr):
                            cell["counties"][code] += w_vertex
                            cell["n"] += 1

    # 3. 生成归属
    out = {"meta": {
        "source": "S0 县界 GeoJSON（民政部国家地名信息库）× 25km 六边形网格（verify/hexgrid_py.py 同公式）",
        "generated_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "hex_r_km": HEX_R_KM,
        "algorithm": "顶点+质心采样 → 外接圆 in-hex 判定 → 权重最大县为归属；share 为格内权重占比",
        "note": "v1 用顶点密度近似面积；狭长县偏差待 S4 shapely 精算",
    }, "hexes": {}}
    assigned = 0
    multi = 0
    for (q, r), cell in hex_cells.items():
        if not cell["counties"]:
            continue
        total = sum(cell["counties"].values())
        best_code, best_w = max(cell["counties"].items(), key=lambda kv: kv[1])
        counties = [
            {"code": c, "share": round(w / total, 4)}
            for c, w in sorted(cell["counties"].items(), key=lambda kv: -kv[1])
        ]
        out["hexes"][f"{q},{r}"] = {
            "county": best_code,
            "share": round(best_w / total, 4),
            "counties": counties[:8],
            "n_points": cell["n"],
        }
        assigned += 1
        if len(counties) > 1:
            multi += 1

    json.dump(out, open(OUT_PATH, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"县数 {n_county} | 六边形总数 {len(hex_cells)} | 有归属 {assigned} "
          f"| 多县格 {multi} → {OUT_PATH}")
    # 验证
    chk = json.load(open(OUT_PATH, encoding="utf-8"))
    print("验证 ✓ hexes:", len(chk["hexes"]))
    sample = list(chk["hexes"].items())[len(chk["hexes"]) // 2]
    print("样例:", sample[0], "→", sample[1]["county"], "share", sample[1]["share"])


if __name__ == "__main__":
    main()
