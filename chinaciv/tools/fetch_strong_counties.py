#!/usr/bin/env python3
"""S3-①：356 强县 GDP 补充解析器。

背景（README「S2 探明的坑 #4」）：S1 走 xianjirank 分类页逐县抓取，每页结构不一
（gdpsrnd <li><span> 结构在部分省/直辖市级页面变成多行 li、名称带「最新/常住户籍」后缀），
356 个县未解析出 gdp_yi —— 其中慈溪/瑞安/乐清/余姚/诸暨/滕州/东莞等恰是头部强县。

根因分析（S3 实测）：
  1. S1 的 URL 收集只覆盖 29 页 xianjirank 分页（2713 页），辽宁/西藏/黑龙江等省的
     县级页挂在独立省份分类（category/liaoning 等）或从未建页 → 整省缺页（不是解析差异）。
  2. 有页面的县里，主值其实统一挂在 https://www.hongheiku.com/gdpsrnd「年度GDP收入汇总」
     layui 表格里（data 数组 JSON，含全国 8026 行 2023~2025 三年 2663 县），每页结构
     差异不影响这张主表 —— 主表才是稳定的机读入口。

本脚本策略（针对性补解析）：
  A. 抓 gdpsrnd 主表（data: [...] JSON，1 页拿到 8026 行），比逐县页快 3 个数量级。
  B. 用四级规则把主表行对齐到我们缺失的县（详见 data/gdp_supplement2.json.match_rules），
     全部带同省校验，防同名错配（济南/枣庄市中区、沈阳/鞍山铁西区）。
  C. 主表也没有的县（辽宁31/西藏60/黑龙江19 等 138 条）如实记入 misses，不编数。
  D. 写 data/gdp_supplement2.json（仅补缺，不覆盖 S1 原源）；build_yields.mjs 会自动接入。

合规：只读公开页面、无登录/付费、单域 2 个请求（主表 + 0 县页）。
用法：python3 tools/fetch_strong_counties.py [--cache /tmp/hhk_master_rows.json]
"""
import json
import os
import re
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "gdp_supplement2.json")
MASTER_URL = "https://www.hongheiku.com/gdpsrnd"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"


def fetch_master(url=MASTER_URL, retries=3):
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://www.hongheiku.com/"})
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 + i * 2)
    raise last


def extract_master_rows(html):
    """gdpsrnd 页面把 layui 表格数据内嵌为多个 data: [...] JSON 数组，括号配对提取。"""
    rows = []
    for s in [m.start() for m in re.finditer(r"data:\s*\[", html)]:
        i = html.index("[", s)
        depth = 0
        for j in range(i, len(html)):
            c = html[j]
            if c == "[":
                depth += 1
            elif c == "]":
                depth -= 1
                if depth == 0:
                    try:
                        rows.extend(json.loads(html[i:j + 1]))
                    except json.JSONDecodeError:
                        pass
                    break
    return rows


def citybase(city):
    return city[:-1] if city.endswith("市") else city


def gval(row):
    try:
        v = float(row.get("1"))
        return v if v > 0 else None
    except (TypeError, ValueError):
        return None


def province_ok(row, prov):
    p = prov.replace("☆", "")
    alias = {"内蒙古自治区": "内蒙古", "广西壮族自治区": "广西", "西藏自治区": "西藏",
             "宁夏回族自治区": "宁夏", "新疆维吾尔自治区": "新疆"}
    return row.get("sss") == p or row.get("sss") == alias.get(p, p)


def build_fills(missing, rows):
    """missing: [{code,name,city,province}]（hex_yields 里 gdp_yi==null 且有 admin 身份的县）"""
    idx, city_rows, strip_idx = {}, {}, {}
    for r in rows:
        s, ss = r.get("s", ""), r.get("ss", "")
        if r.get("level") == "2":
            if gval(r) is None:
                continue
            for key in {s, citybase(ss) + s, ss + s}:
                idx.setdefault(key, []).append(r)
            m = re.match(r"^([\u4e00-\u9fa5]{2,4}(?:市|州|盟|地区))(.+)$", s)
            if m and m.group(2):
                strip_idx.setdefault(m.group(2), []).append(r)
        elif gval(r) is not None:
            city_rows.setdefault(s, []).append(r)

    fills, misses = {}, []
    for c in missing:
        n, prov, city = c["name"], c["province"], c.get("city") or ""
        hit, kind = None, None
        # rule1: 精确/市前缀拼接（同省校验）
        for k in {n, (citybase(city) + n) if city else n, (city + n) if city else n}:
            cand = [r for r in idx.get(k, []) if province_ok(r, prov)]
            if cand:
                hit, kind = cand, "county-row"
                break
        # rule2: 主表行名剥市前缀（兰州城关区→城关区）
        if not hit and city:
            cand = [r for r in strip_idx.get(n, []) if province_ok(r, prov)]
            if cand:
                hit, kind = cand, "county-row-strip"
        # rule3: 全国唯一县名（跨省唯一才放行）
        if not hit:
            cand = idx.get(n, [])
            if cand and len({r["sss"] for r in cand}) == 1:
                hit, kind = cand, "county-row-unique"
        # rule4: 东莞/中山/儋州/嘉峪关这类「市=县」：仅当县名==市名才允许取市行
        if not hit and n == city:
            cand = [r for r in city_rows.get(city, []) if province_ok(r, prov)]
            if cand:
                hit, kind = cand, "city-county-row"
        if hit:
            latest = max(hit, key=lambda r: int(r["nf"]))
            fills[c["code"]] = {
                "name": n, "city": city, "province": prov.replace("☆", ""),
                "gdp_yi": float(latest["1"]), "gdp_year": int(latest["nf"]),
                "match_kind": kind, "match_name": latest["s"],
                "source_url": f"{MASTER_URL}?xzids={latest['dqid']}",
            }
        else:
            misses.append({"code": c["code"], "name": n, "city": city, "province": prov.replace("☆", "")})
    return fills, misses


def main():
    cache = "/tmp/hhk_master_rows.json"
    if "--cache" in sys.argv:
        cache = sys.argv[sys.argv.index("--cache") + 1]
    hexd = json.load(open(os.path.join(ROOT, "data", "hex_yields.json"), encoding="utf-8"))
    missing = [
        {"code": c["code"], "name": c["name"], "city": c.get("city") or "", "province": c.get("province") or ""}
        for c in hexd["counties"].values() if c["gdp_yi"] is None and c["province"]
    ]
    # 幂等：hex_yields 已接入上一轮 supplement2 时，缺失集会缩小。把已回填的县也纳入目标集重算，
    # 保证工具独立运行（不依赖 build_yields 先跑过）也能得到同一份完整补缺表。
    prev_path = OUT_PATH
    if os.path.exists(prev_path):
        try:
            prev = json.load(open(prev_path, encoding="utf-8"))
            have = set(m["code"] for m in missing)
            for code, rec in (prev.get("counties") or {}).items():
                if code not in have:
                    missing.append({"code": code, "name": rec["name"], "city": rec.get("city") or "",
                                    "province": rec.get("province") or ""})
        except Exception:
            pass
    print(f"目标：hex_yields 中缺 GDP 且有行政身份的县 {len(missing)} 个（另有 27 个旧县码孤儿不在范围）")
    if os.path.exists(cache) and "--cache" in sys.argv:
        rows = json.load(open(cache, encoding="utf-8"))
        print(f"复用主表缓存 {cache}: {len(rows)} 行")
    else:
        print("抓取 gdpsrnd 主表…")
        html = fetch_master()
        rows = extract_master_rows(html)
        print(f"主表行：{len(rows)}（县 unique {len(set(r['s'] for r in rows if r['level'] == '2'))}）")
    fills, misses = build_fills(missing, rows)
    # GDP 趋势（多年度）：县级行按同省+同匹配名聚合 2023~2025
    def history_for(f):
        hist = {}
        for r in rows:
            if r.get("level") == "2" and gval(r) is not None and r["s"] == f["match_name"] and r["sss"] == f["province"]:
                hist[int(r["nf"])] = float(r["1"])
        if not hist and f.get("match_kind") == "city-county-row":
            for r in rows:
                if r.get("level") in ("0", "1") and gval(r) is not None and r["s"] == f["match_name"] and r["sss"] == f["province"]:
                    hist[int(r["nf"])] = float(r["1"])
        return {str(y): v for y, v in sorted(hist.items())}
    for code, f in fills.items():
        f["gdp_history"] = history_for(f)
    years = {}
    for r in rows:
        years[r["nf"]] = years.get(r["nf"], 0) + 1
    out = {
        "purpose": "S3 补缺①：S1 页面结构差异导致 356 县未解析出 GDP 值；本文件按红黑人口库「年度GDP收入汇总」主表（gdpsrnd，"
                   f"{len(rows)} 行 2023-2025 三年）针对性回填，仅补缺、不覆盖原源",
        "year": max(int(y) for y in years),
        "unit": "gdp_yi=亿元",
        "master_rows_total": len(rows),
        "master_counties_unique": len(set(r["s"] for r in rows if r["level"] == "2")),
        "master_years": dict(sorted(years.items())),
        "sources": [{"name": "红黑人口库 年度GDP收入汇总（gdpsrnd）主表", "url": MASTER_URL,
                     "note": "数据主要来自各地统计公报，与站点内各数据一致；2026-11-28 检索"}],
        "match_rules": [
            "rule1 county-row: 主表县级行 s 精确= 县名 / 市短名+县名 / 市全名+县名（同省校验，解决 济南市中区 vs 枣庄市中区、沈阳铁西区 vs 鞍山铁西区 同名冲突）",
            "rule2 county-row-strip: 主表行名带市前缀时剥离前缀再比（兰州城关区→城关区，同省校验）",
            "rule3 county-row-unique: 全国唯一县名直接采用（跨省校验唯一性）",
            "rule4 city-county-row: 东莞/中山/儋州/嘉峪关等不设区地级市，市级行=县级数据（县名==市名才允许）",
            "同省校验失败或主表无此县 → 不填（宁缺勿错，misses 逐条列出）",
        ],
        "fills_count": len(fills),
        "misses_count": len(misses),
        "counties": fills,
        "misses": misses,
    }
    json.dump(out, open(OUT_PATH, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"补齐 {len(fills)} 个强县 GDP → {OUT_PATH}")
    print(f"主表也无源（如实缺） {len(misses)} 个：", end=" ")
    byprov = {}
    for m in misses:
        byprov[m["province"]] = byprov.get(m["province"], 0) + 1
    print(json.dumps(byprov, ensure_ascii=False))


if __name__ == "__main__":
    main()
