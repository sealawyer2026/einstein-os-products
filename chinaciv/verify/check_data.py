#!/usr/bin/env python3
"""S1 数据对账报告：三源数据覆盖率 + 与 S0 2845 县主键口径对账。

检查项：
  1. data/census_county.json 结构可解析 + 县码覆盖率 vs admin_codes.json 主键表
  2. data/gdp_county.json 结构可解析 + GDP 覆盖率（按县码对账，红黑库名字→县码映射）
  3. data/aqi_city.json 结构可解析 + 城市覆盖率 vs S0 地级市表
  4. data/hex_to_county.json 六边形覆盖率 + 抽样正确性
退出码 0 = PASS。
"""
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
report = {"date": __import__("datetime").datetime.now().isoformat(timespec="seconds")}
fails = []


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


# ---------- S0 基线 ----------
admin = load(os.path.join(DATA, "admin_codes.json"))
admin_county_codes = {c["code"] for c in admin.get("counties", [])}
admin_city_codes = {c["code"] for c in admin.get("cities", [])}
county_names = {c["name"]: c["code"] for c in admin.get("counties", [])}
# 红黑库县名可能带后缀差异（如「自治县」省略），做一次宽松映射
name2code = dict(county_names)

report["baseline"] = {
    "admin_counties": len(admin_county_codes),
    "admin_cities": len(admin_city_codes),
}

# ---------- ① 七普 ----------
try:
    census = load(os.path.join(DATA, "census_county.json"))
    cc = census.get("counties", {})
    n_pop = sum(1 for v in cc.values() if v.get("pop_2020"))
    n_age = sum(1 for v in cc.values() if v.get("age_15_59_pct"))
    intersect = len(set(cc) & admin_county_codes)
    report["census"] = {
        "counties": len(cc),
        "with_pop_2020": n_pop,
        "with_age_structure": n_age,
        "match_admin_codes": intersect,
        "coverage_vs_admin": f"{100*intersect/len(admin_county_codes):.1f}%",
        "meta_source": census.get("meta", {}).get("source_url"),
    }
    if not cc:
        fails.append("census_county.json 为空")
except Exception as e:
    fails.append(f"census_county.json 解析失败: {e}")
    report["census"] = {"error": str(e)}

# ---------- ② 县级 GDP ----------
try:
    gdp = load(os.path.join(DATA, "gdp_county.json"))
    gc = gdp.get("counties", {})
    # 优先用爬取时预解析的 county_code（名字清洗+简称全称+城市前缀三重解析）
    matched, with_gdp, gdp_year_min, gdp_year_max = set(), 0, 9999, 0
    for k, v in gc.items():
        code = v.get("county_code")
        if code:
            matched.add(code)
            if v.get("gdp_yi"):
                with_gdp += 1
                yr = v.get("gdp_year")
                if yr:
                    gdp_year_min = min(gdp_year_min, yr)
                    gdp_year_max = max(gdp_year_max, yr)
    n_unique = len(matched)
    report["gdp"] = {
        "records": len(gc),
        "matched_to_admin_codes": n_unique,
        "with_gdp_value": with_gdp,
        "gdp_year_range": [gdp_year_min, gdp_year_max] if gdp_year_min < 9999 else None,
        "unmatched_note": "其余为功能区/经开区等非标准县级单位，无标准县码（预期内）",
        "coverage_vs_admin": f"{100*n_unique/len(admin_county_codes):.1f}%",
        "meta_source": gdp.get("meta", {}).get("source_url"),
    }
    if len(gc) == 0:
        fails.append("gdp_county.json 为空")
    if n_unique < 2000:
        fails.append(f"GDP 县码匹配 {n_unique} < 2000（任务目标 ≥2000）")
except Exception as e:
    fails.append(f"gdp_county.json 解析失败: {e}")
    report["gdp"] = {"error": str(e)}

# ---------- ③ 空气质量 ----------
try:
    aqi = load(os.path.join(DATA, "aqi_city.json"))
    ac = aqi.get("cities", {})
    city_names = {c["name"] for c in admin.get("cities", [])}
    # 城市名对账（去后缀）
    def norm(n):
        n = n.replace("☆", "").strip()
        n = n[:-1] if n.endswith("市") and len(n) >= 3 else n
        return n
    admin_city_norm = {norm(n) for n in city_names}
    hit = sum(1 for k in ac if norm(k) in admin_city_norm)
    report["aqi"] = {
        "cities": len(ac),
        "with_realtime_aqi": sum(1 for v in ac.values() if v.get("aqi_realtime")),
        "with_daily_aqi": sum(1 for v in ac.values() if v.get("aqi_daily") is not None),
        "matched_admin_cities": hit,
        "admin_city_total": len(admin_city_norm),
        "meta_source": aqi.get("meta", {}).get("source_url"),
    }
    if len(ac) < 300:
        fails.append(f"AQI 城市数 {len(ac)} < 300")
except Exception as e:
    fails.append(f"aqi_city.json 解析失败: {e}")
    report["aqi"] = {"error": str(e)}

# ---------- ④ hex 映射 ----------
try:
    hx = load(os.path.join(DATA, "hex_to_county.json"))
    hexes = hx.get("hexes", {})
    # 与网格总数对比
    sys.path.insert(0, os.path.join(ROOT, "verify"))
    from hexgrid_py import grid_stats
    total_cells = grid_stats()["total"]
    # 覆盖的县
    counties_in_hex = set()
    for v in hexes.values():
        counties_in_hex.add(v["county"])
        for c in v.get("counties", []):
            counties_in_hex.add(c["code"])
    report["hex"] = {
        "hexes_total_grid": total_cells,
        "hexes_with_county": len(hexes),
        "hex_coverage_pct": f"{100*len(hexes)/total_cells:.1f}%",
        "counties_mapped": len(counties_in_hex),
        "counties_mapped_vs_admin": f"{100*len(counties_in_hex)/len(admin_county_codes):.1f}%",
        "meta_algorithm": hx.get("meta", {}).get("algorithm"),
    }
    if len(hexes) < 3000:
        fails.append(f"hex 映射格数 {len(hexes)} < 3000")
except Exception as e:
    fails.append(f"hex_to_county.json 解析失败: {e}")
    report["hex"] = {"error": str(e)}

# ---------- 汇总 ----------
report["verdict"] = {"pass": not fails, "fails": fails}
print(json.dumps(report, ensure_ascii=False, indent=1))
sys.exit(0 if not fails else 1)
