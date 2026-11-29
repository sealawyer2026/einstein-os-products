#!/usr/bin/env python3
"""ChinaCiv 覆盖率自检（S0 骨架，PLAN.md §3.3 verify/ 是全管线灵魂）。

当前检查项（S0 阶段）：
  1. 县界下载覆盖率：已下载市数 / 全国地级市总数，已下载县数 / 目标 3400
  2. 每文件 GeoJSON 结构合法性 + 县码 6 位数字 + 无重复
  3. 网格生成自检：全国 25km 网格格数（对比 PLAN 预期 ~4800）
  4. 下载日志溯源三元组完整性（URL + 时间 + 字节）

用法：python3 verify/check_coverage.py [--json]
退出码：0 = 通过；1 = 存在 FAIL 项。
"""
import json
import os
import sys
import glob

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASEMAP_DIR = os.path.join(ROOT, "data", "basemap", "city")
LOG_PATH = os.path.join(ROOT, "data", "basemap", "_download_log.json")
ADMIN_CODES = os.path.join(ROOT, "data", "admin_codes.json")

TARGET_COUNTIES = 2844  # 官方县级行政区口径（2023 年版，S0 实测民政部平台 = 2845）；PLAN 的 3400+ 口径待 S1 对账
TOTAL_CITIES = 338  # 民政部平台实测地级前缀数（333 地级 + 直辖市拆分 + 兵团 6590 汇总）


def check_basemap():
    files = sorted(glob.glob(os.path.join(BASEMAP_DIR, "*.geojson")))
    total_counties = 0
    problems = []
    codes_seen = {}
    for fp in files:
        code = os.path.basename(fp).split(".")[0]
        try:
            with open(fp, encoding="utf-8") as f:
                d = json.load(f)
        except Exception as e:
            problems.append(f"{code}: JSON 解析失败 {e}")
            continue
        if d.get("type") != "FeatureCollection":
            problems.append(f"{code}: 非 FeatureCollection")
            continue
        feats = d.get("features", [])
        total_counties += len(feats)
        for feat in feats:
            c = feat.get("properties", {}).get("code")
            if not (isinstance(c, str) and len(c) == 6 and c.isdigit()):
                problems.append(f"{code}: 非法县码 {c!r}")
            elif c in codes_seen:
                problems.append(f"{code}: 县码重复 {c} (已在 {codes_seen[c]})")
            else:
                codes_seen[c] = code
    return files, total_counties, problems, codes_seen


def check_log(files):
    if not os.path.exists(LOG_PATH):
        return ["下载日志缺失（溯源三元组不全）"]
    with open(LOG_PATH, encoding="utf-8") as f:
        log = json.load(f)
    problems = []
    for fp in files:
        code = os.path.basename(fp).split(".")[0]
        entry = log.get("files", {}).get(code)
        if not entry:
            problems.append(f"{code}: 日志无溯源记录")
            continue
        for key in ("url", "fetched_at", "bytes"):
            if key not in entry:
                problems.append(f"{code}: 日志缺 {key}")
    return problems


def check_grid():
    sys.path.insert(0, os.path.join(ROOT, "verify"))
    try:
        from hexgrid_py import grid_stats
        s = grid_stats()
        return s, []
    except Exception as e:
        return None, [f"网格生成失败: {e}"]


def check_admin_codes():
    if not os.path.exists(ADMIN_CODES):
        return None, [f"区划代码表缺失：{os.path.relpath(ADMIN_CODES, ROOT)}（运行 tools/download_admin_codes.py）"]
    with open(ADMIN_CODES, encoding="utf-8") as f:
        data = json.load(f)
    n = len(data.get("counties", []))
    problems = []
    if n == 0:
        problems.append("主键表为空")
    # 6 位纯数字校验 + 去重
    seen = set()
    dup = 0
    for c in data.get("counties", []):
        code = c.get("code", "")
        if not (isinstance(code, str) and len(code) == 6 and code.isdigit()):
            problems.append(f"非法县码 {code!r}")
        elif code in seen:
            dup += 1
        else:
            seen.add(code)
    if dup:
        problems.append(f"重复县码 {dup} 条")
    return data, problems


def main():
    as_json = "--json" in sys.argv
    report = {"date": __import__("datetime").datetime.now().isoformat(timespec="seconds")}

    files, counties, problems, codes_seen = check_basemap()
    report["basemap"] = {
        "cities_downloaded": len(files),
        "cities_total": TOTAL_CITIES,
        "city_coverage_pct": round(100 * len(files) / TOTAL_CITIES, 1),
        "counties_total": counties,
        "counties_unique": len(codes_seen),
        "county_target": TARGET_COUNTIES,
        "county_coverage_pct": round(100 * counties / TARGET_COUNTIES, 1),
        "problems": problems[:20],
    }

    log_problems = check_log(files)
    report["provenance"] = {"issues": log_problems[:10], "ok": not log_problems}

    grid, grid_problems = check_grid()
    report["grid"] = {"tiles": grid["total"] if grid else None,
                      "expected_range": [4000, 20000],
                      "problems": grid_problems}

    admin, admin_problems = check_admin_codes()
    report["admin_codes"] = {
        "county_count": len(admin.get("counties", [])) if admin else None,
        "official_county_baseline": TARGET_COUNTIES,
        "plan_target": "PLAN.md 写 3400+，与官方 2844 口径差约 550，待 S1 用统计局表对账",
        "problems": admin_problems,
    }

    # 汇总判定
    fails = []
    if counties < 100:
        fails.append("县界覆盖不足（S0 验收线：≥10 市 ≈ ≥100 县）")
    if len(files) < 10:
        fails.append("地级市覆盖不足（S0 验收线：≥10 市）")
    if problems:
        fails.append(f"县界数据问题 {len(problems)} 条")
    if grid_problems or not grid:
        fails.append("网格自检失败")
    if not (grid and 4000 <= grid["total"] <= 20000):
        fails.append("网格格数超出预期区间")
    if admin_problems:
        fails.append("区划代码表问题（S1 会话解决，S0 提示级）")
    admin_n = len(admin.get("counties", [])) if admin else 0
    if admin and admin_n < TARGET_COUNTIES * 0.97:
        fails.append(f"主键表县数 {admin_n} 低于官方基线 {TARGET_COUNTIES}")

    report["verdict"] = {"pass": not fails, "fails": fails}

    print(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if not fails else 1)


if __name__ == "__main__":
    main()
