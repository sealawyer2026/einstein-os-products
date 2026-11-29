#!/usr/bin/env python3
"""ChinaCiv 六边形网格自检（Python 侧复算，与 src/hexgrid.js 同公式）。

用途：verify/check_coverage.py 调用；避免 Python 去 import JS。
公式必须与 src/hexgrid.js 保持一致（改动任一侧必须同步另一侧）。
"""
import math

HEX_R_KM = 25.0
KM_PER_DEG_LAT = 111.32
KM_PER_DEG_LON_AT_35N = 111.32 * math.cos(math.radians(35))
BBOX = {"lonMin": 73.0, "lonMax": 135.5, "latMin": 17.5, "latMax": 53.8}


def _project(lon, lat):
    return lon * KM_PER_DEG_LON_AT_35N, -lat * KM_PER_DEG_LAT


def _cube_round(qf, rf):
    sf = -qf - rf
    q, r, s = round(qf), round(rf), round(sf)
    dq, dr, ds = abs(q - qf), abs(r - rf), abs(s - sf)
    if dq > dr and dq > ds:
        q = -r - s
    elif dr > ds:
        r = -q - s
    return q, r


def _km_to_axial(x, y):
    q = ((math.sqrt(3) / 3) * x - (1 / 3) * y) / HEX_R_KM
    r = ((2 / 3) * y) / HEX_R_KM
    return _cube_round(q, r)


def _axial_to_km(q, r):
    x = HEX_R_KM * math.sqrt(3) * (q + r / 2)
    y = HEX_R_KM * 1.5 * r
    return x, y


def grid_stats():
    pmin_x, pmin_y = _project(BBOX["lonMin"], BBOX["latMax"])
    pmax_x, pmax_y = _project(BBOX["lonMax"], BBOX["latMin"])
    # axial 是斜轴系：四角都取 q/r 包络，只用对角两点会漏东北/西北边角（漠河/喀什bug）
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
    n = 0
    landish = 0
    for r in range(r0, r1 + 1):
        for q in range(q0, q1 + 1):
            x, y = _axial_to_km(q, r)
            if x < pmin_x - HEX_R_KM * 2 or x > pmax_x + HEX_R_KM * 2:
                continue
            if y < pmin_y - HEX_R_KM * 2 or y > pmax_y + HEX_R_KM * 2:
                continue
            n += 1
    return {"total": n, "hex_r_km": HEX_R_KM, "bbox": BBOX}


if __name__ == "__main__":
    import json
    print(json.dumps(grid_stats(), ensure_ascii=False))
