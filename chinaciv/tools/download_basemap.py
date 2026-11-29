#!/usr/bin/env python3
"""ChinaCiv 县界 GeoJSON 下载器（PLAN.md 数据源 #20：民政部国家地名信息库）。

URL 模式：https://dmfw.mca.gov.cn/js/map/subject/city/<4位市代码>.json
  - <4位市代码> = 地级市/州/盟 6 位区划码前 4 位（如 1101=北京市、4401=广州市）
  - 返回 FeatureCollection：每县一个 feature，properties 含 XZQH(6位县码)/TSMC(县名)/TYPE
  - 直连 403，需 UA + Referer 伪装（低频抓取，间隔 ≥1s，只读公开接口，合规）

用法：
  python3 tools/download_basemap.py                # 下载全部（跳过已有）
  python3 tools/download_basemap.py 1101 4401      # 指定市
  python3 tools/download_basemap.py --force        # 强制重下
  python3 tools/download_basemap.py --list-only    # 只列出计划，不下载

输出：data/basemap/city/<4位>.geojson + data/basemap/_download_log.json（溯源三元组）
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "data", "basemap", "city")
LOG_PATH = os.path.join(ROOT, "data", "basemap", "_download_log.json")

BASE = "https://dmfw.mca.gov.cn/js/map/subject/city/{code}.json"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Referer": "https://dmfw.mca.gov.cn/",
    "Accept": "*/*",
}

# 334 个地级行政区（含直辖市/自治区/兵团）4 位市代码表——来源：国家统计局 2023 版区划代码体系
# 11 北京 12 天津 13 河北 14 山西 15 内蒙古 21 辽宁 22 吉林 23 黑龙江
# 31 上海 32 江苏 33 浙江 34 安徽 35 福建 36 江西 37 山东 41 河南 42 湖北 43 湖南
# 44 广东 45 广西 46 海南 50 重庆 51 四川 52 贵州 53 云南 54 西藏 61 陕西 62 甘肃
# 63 青海 64 宁夏 65 新疆 71 台湾(民政部库无县界) 81 香港 82 澳门
# 与民政部库实测口径对齐（2026-11-27 S0 校准）：
# 部分历史计划码在民政部县界库中不存在（如 1510/1512/3409/659001-010 等），
# 民政部按地级汇总（兵团 6590 一片）。缺的市码 = 该市在库中无独立县界文件。
PROVINCE_PREFIX = {
    "11": 1, "12": 1, "13": 11, "14": 11, "15": 9, "21": 14, "22": 7, "23": 12,
    "31": 1, "32": 13, "33": 11, "34": 16, "35": 9, "36": 11, "37": 16, "41": 17,
    "42": 12, "43": 13, "44": 21, "45": 14, "46": 4, "50": 1, "51": 20, "52": 9,
    "53": 16, "54": 6, "61": 10, "62": 12, "63": 7, "64": 5, "65": 14,
}
CITY_SERIES = [
    "11", "12", "13", "14", "15", "21", "22", "23", "31", "32", "33", "34", "35",
    "36", "37", "41", "42", "43", "44", "45", "46", "50", "51", "52", "53", "54",
    "61", "62", "63", "64", "65",
]
# 直辖市单列码
SPECIAL = {"11", "12", "31", "50"}
# 新疆兵团按 6590 汇总片下载（民政部口径）
XPCC = ["6590"]


def all_city_codes():
    """全国地级市 4 位代码清单——以 data/admin_codes.json（民政部平台实测）为唯一真相源，
    加上直辖市 1101/1201/3101/5001 与兵团汇总码 6590。"""
    return [
    "1101",
    "1201",
    "1301",
    "1302",
    "1303",
    "1304",
    "1305",
    "1306",
    "1307",
    "1308",
    "1309",
    "1310",
    "1311",
    "1401",
    "1402",
    "1403",
    "1404",
    "1405",
    "1406",
    "1407",
    "1408",
    "1409",
    "1410",
    "1411",
    "1501",
    "1502",
    "1503",
    "1504",
    "1505",
    "1506",
    "1507",
    "1508",
    "1509",
    "1522",
    "1525",
    "1529",
    "2101",
    "2102",
    "2103",
    "2104",
    "2105",
    "2106",
    "2107",
    "2108",
    "2109",
    "2110",
    "2111",
    "2112",
    "2113",
    "2114",
    "2201",
    "2202",
    "2203",
    "2204",
    "2205",
    "2206",
    "2207",
    "2208",
    "2224",
    "2301",
    "2302",
    "2303",
    "2304",
    "2305",
    "2306",
    "2307",
    "2308",
    "2309",
    "2310",
    "2311",
    "2312",
    "2327",
    "3101",
    "3201",
    "3202",
    "3203",
    "3204",
    "3205",
    "3206",
    "3207",
    "3208",
    "3209",
    "3210",
    "3211",
    "3212",
    "3213",
    "3301",
    "3302",
    "3303",
    "3304",
    "3305",
    "3306",
    "3307",
    "3308",
    "3309",
    "3310",
    "3311",
    "3401",
    "3402",
    "3403",
    "3404",
    "3405",
    "3406",
    "3407",
    "3408",
    "3410",
    "3411",
    "3412",
    "3413",
    "3415",
    "3416",
    "3417",
    "3418",
    "3501",
    "3502",
    "3503",
    "3504",
    "3505",
    "3506",
    "3507",
    "3508",
    "3509",
    "3601",
    "3602",
    "3603",
    "3604",
    "3605",
    "3606",
    "3607",
    "3608",
    "3609",
    "3610",
    "3611",
    "3701",
    "3702",
    "3703",
    "3704",
    "3705",
    "3706",
    "3707",
    "3708",
    "3709",
    "3710",
    "3711",
    "3713",
    "3714",
    "3715",
    "3716",
    "3717",
    "4101",
    "4102",
    "4103",
    "4104",
    "4105",
    "4106",
    "4107",
    "4108",
    "4109",
    "4110",
    "4111",
    "4112",
    "4113",
    "4114",
    "4115",
    "4116",
    "4117",
    "4201",
    "4202",
    "4203",
    "4205",
    "4206",
    "4207",
    "4208",
    "4209",
    "4210",
    "4211",
    "4212",
    "4213",
    "4228",
    "4301",
    "4302",
    "4303",
    "4304",
    "4305",
    "4306",
    "4307",
    "4308",
    "4309",
    "4310",
    "4311",
    "4312",
    "4313",
    "4331",
    "4401",
    "4402",
    "4403",
    "4404",
    "4405",
    "4406",
    "4407",
    "4408",
    "4409",
    "4412",
    "4413",
    "4414",
    "4415",
    "4416",
    "4417",
    "4418",
    "4419",
    "4420",
    "4451",
    "4452",
    "4453",
    "4501",
    "4502",
    "4503",
    "4504",
    "4505",
    "4506",
    "4507",
    "4508",
    "4509",
    "4510",
    "4511",
    "4512",
    "4513",
    "4514",
    "4601",
    "4602",
    "4603",
    "4604",
    "5001",
    "5101",
    "5103",
    "5104",
    "5105",
    "5106",
    "5107",
    "5108",
    "5109",
    "5110",
    "5111",
    "5113",
    "5114",
    "5115",
    "5116",
    "5117",
    "5118",
    "5119",
    "5120",
    "5132",
    "5133",
    "5134",
    "5201",
    "5202",
    "5203",
    "5204",
    "5205",
    "5206",
    "5223",
    "5226",
    "5227",
    "5301",
    "5303",
    "5304",
    "5305",
    "5306",
    "5307",
    "5308",
    "5309",
    "5323",
    "5325",
    "5326",
    "5328",
    "5329",
    "5331",
    "5333",
    "5334",
    "5401",
    "5402",
    "5403",
    "5404",
    "5405",
    "5406",
    "5425",
    "6101",
    "6102",
    "6103",
    "6104",
    "6105",
    "6106",
    "6107",
    "6108",
    "6109",
    "6110",
    "6201",
    "6202",
    "6203",
    "6204",
    "6205",
    "6206",
    "6207",
    "6208",
    "6209",
    "6210",
    "6211",
    "6212",
    "6229",
    "6230",
    "6301",
    "6302",
    "6322",
    "6323",
    "6325",
    "6326",
    "6327",
    "6328",
    "6401",
    "6402",
    "6403",
    "6404",
    "6405",
    "6501",
    "6502",
    "6504",
    "6505",
    "6523",
    "6527",
    "6528",
    "6529",
    "6530",
    "6531",
    "6532",
    "6540",
    "6542",
    "6543",
    "6590"
]


def fetch(code, timeout=25):
    url = BASE.format(code=code)
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def normalize_featurecollection(raw_bytes):
    """校验并标准化 GeoJSON：过滤空几何，去重（库内同名同码重复面保留首条），统计县数。"""
    d = json.loads(raw_bytes.decode("utf-8"))
    if not isinstance(d, dict) or d.get("type") != "FeatureCollection":
        raise ValueError("not a FeatureCollection")
    feats = []
    seen_codes = set()
    for f in d.get("features", []):
        geom = f.get("geometry")
        props = f.get("properties") or {}
        if not geom or not geom.get("coordinates"):
            continue
        code = props.get("XZQH")
        # 民政部库存在同县多面记录（如南京鼓楼区 Polygon+MultiPolygon 两条），取首条
        if code:
            if code in seen_codes:
                continue
            seen_codes.add(code)
        feats.append({
            "type": "Feature",
            "properties": {
                "code": code,
                "name": props.get("TSMC"),
                "type": props.get("TYPE"),
                "lon": props.get("X"),
                "lat": props.get("Y"),
            },
            "geometry": geom,
        })
    return {"type": "FeatureCollection", "features": feats}


def load_log():
    if os.path.exists(LOG_PATH):
        with open(LOG_PATH, encoding="utf-8") as f:
            return json.load(f)
    return {"sources": [], "files": {}}


def save_log(log):
    with open(LOG_PATH, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)


def main():
    argv = sys.argv[1:]
    force = "--force" in argv
    list_only = "--list-only" in argv
    codes = [a for a in argv if a and not a.startswith("-")]
    if not codes:
        codes = all_city_codes()

    os.makedirs(OUT_DIR, exist_ok=True)
    log = load_log()

    ok = skip = fail = 0
    total_counties = 0
    for i, code in enumerate(codes):
        dest = os.path.join(OUT_DIR, f"{code}.geojson")
        if list_only:
            print(f"[plan] {code} -> {os.path.relpath(dest, ROOT)}")
            continue
        if os.path.exists(dest) and not force:
            try:
                with open(dest, encoding="utf-8") as f:
                    n = len(json.load(f)["features"])
                skip += 1
                total_counties += n
                print(f"[skip] {code} 已有 ({n} 县)")
                continue
            except Exception:
                pass  # 损坏文件重新下载
        if os.path.exists(dest) and force:
            os.remove(dest)
        try:
            raw = fetch(code)
            fc = normalize_featurecollection(raw)
            n = len(fc["features"])
            if n == 0:
                raise ValueError("empty feature collection (无县界数据)")
            with open(dest, "w", encoding="utf-8") as f:
                json.dump(fc, f, ensure_ascii=False, separators=(",", ":"))
            entry = {
                "url": BASE.format(code=code),
                "fetched_at": datetime.now().isoformat(timespec="seconds"),
                "bytes": len(raw),
                "counties": n,
            }
            log["files"][code] = entry
            log["sources"] = sorted({*log.get("sources", []),
                                     "民政部·国家地名信息库 dmfw.mca.gov.cn"})
            save_log(log)
            ok += 1
            total_counties += n
            print(f"[ok]   {code} {n}县 {len(raw)//1024}KB")
        except urllib.error.HTTPError as e:
            fail += 1
            print(f"[fail] {code} HTTP {e.code}")
        except Exception as e:
            fail += 1
            print(f"[fail] {code} {type(e).__name__}: {e}")
        time.sleep(1.0)  # 低频合规间隔
        if (i + 1) % 40 == 0:
            print(f"  …进度 {i+1}/{len(codes)} 成功{ok} 跳过{skip} 失败{fail}")

    print(f"\n汇总：成功 {ok}  跳过 {skip}  失败 {fail}  累计县数 {total_counties}")
    if codes and not list_only:
        print(f"日志：{os.path.relpath(LOG_PATH, ROOT)}")
    sys.exit(0 if fail == 0 else 1)


if __name__ == "__main__":
    main()
