#!/usr/bin/env python3
"""ChinaCiv 行政区划主键表下载器（PLAN.md 数据源 #19）。

主源：民政部·全国行政区划信息查询平台 xzqh.mca.gov.cn/selectJson（POST）
  - shengji=<省名(全角括号简称)>      -> 该省地级市列表 {quHuaDaiMa: 6位码, diji: 市名}
  - shengji=..&diji=<市名>            -> 该市县级列表 {quHuaDaiMa: 6位县码, xianji: 县名}
  - 直辖市（北京/天津/上海/重庆）省名直查即返回县级条目
备用源（S1 接入）：国家统计局区划代码页 stats.gov.cn/sj/tjbz（当前页面 404，改版中）

输出：data/admin_codes.json
  {
    "meta": {source, fetched_at, ...},
    "provinces": [{code, name}...31+3],
    "cities":    [{code, name, province}...],
    "counties":  [{code, name, city, province}...3400+]   ← 全局主键表
  }

用法：python3 tools/download_admin_codes.py [--force]
"""
import json
import os
import sys
import time
import urllib.request
import urllib.parse
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "admin_codes.json")

UA = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Referer": "http://xzqh.mca.gov.cn/map",
    "X-Requested-With": "XMLHttpRequest",
    "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
}
SELECT_URL = "http://xzqh.mca.gov.cn/selectJson"

# 省名 → 平台 selectJson 参数（页面上拉的官方写法，全角括号+简称）
PROVINCES = [
    ("11", "北京市（京）", "北京市"), ("12", "天津市（津）", "天津市"),
    ("13", "河北省（冀）", "河北省"), ("14", "山西省（晋）", "山西省"),
    ("15", "内蒙古自治区（蒙）", "内蒙古自治区"), ("21", "辽宁省（辽）", "辽宁省"),
    ("22", "吉林省（吉）", "吉林省"), ("23", "黑龙江省（黑）", "黑龙江省"),
    ("31", "上海市（沪）", "上海市"), ("32", "江苏省（苏）", "江苏省"),
    ("33", "浙江省（浙）", "浙江省"), ("34", "安徽省（皖）", "安徽省"),
    ("35", "福建省（闽）", "福建省"), ("36", "江西省（赣）", "江西省"),
    ("37", "山东省（鲁）", "山东省"), ("41", "河南省（豫）", "河南省"),
    ("42", "湖北省（鄂）", "湖北省"), ("43", "湖南省（湘）", "湖南省"),
    ("44", "广东省（粤）", "广东省"), ("45", "广西壮族自治区（桂）", "广西壮族自治区"),
    ("46", "海南省（琼）", "海南省"), ("50", "重庆市（渝）", "重庆市"),
    ("51", "四川省（川、蜀）", "四川省"), ("52", "贵州省（黔、贵）", "贵州省"),
    ("53", "云南省（滇、云）", "云南省"), ("54", "西藏自治区（藏）", "西藏自治区"),
    ("61", "陕西省（陕、秦）", "陕西省"), ("62", "甘肃省（甘、陇）", "甘肃省"),
    ("63", "青海省（青）", "青海省"), ("64", "宁夏回族自治区（宁）", "宁夏回族自治区"),
    ("65", "新疆维吾尔自治区（新）", "新疆维吾尔自治区"),
]
# 港澳台：平台含 810000/820000/710000，但无县级明细，保留省级条目即可
SAR = [("81", "香港特别行政区（港）", "香港特别行政区"),
       ("82", "澳门特别行政区（澳）", "澳门特别行政区"),
       ("71", "台湾省（台）", "台湾省")]

MUNICIPALITIES = {"北京市", "天津市", "上海市", "重庆市"}


def post_select(data: dict, timeout=15):
    body = urllib.parse.urlencode(data).encode()
    req = urllib.request.Request(SELECT_URL, data=body, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def main():
    force = "--force" in sys.argv
    if os.path.exists(OUT) and not force:
        print(f"[skip] {OUT} 已存在（--force 重抓）")
        with open(OUT, encoding="utf-8") as f:
            d = json.load(f)
        print(f"  现有：省{len(d.get('provinces', []))} 市{len(d.get('cities', []))} 县{len(d.get('counties', []))}")
        return

    provinces, cities, counties = [], [], []
    seen_city, seen_county = set(), set()

    for pcode, pqname, pname in PROVINCES:
        rows = post_select({"shengji": pqname})
        if not rows:
            print(f"[warn] {pname} 无返回")
            time.sleep(0.8)
            continue
        # 直辖市：直接返回县级条目
        if pname in MUNICIPALITIES:
            counties.append({"code": pcode + "000000"[2:] if False else None} )  # placeholder removed below
            counties.pop()
            for row in rows:
                cc = row.get("quHuaDaiMa") or ""
                name = row.get("xianji") or row.get("diji") or ""
                if not cc or not name:
                    continue
                if cc not in seen_county:
                    seen_county.add(cc)
                    counties.append({"code": cc, "name": name,
                                     "city": pname, "province": pname})
            continue
        for row in rows:
            city_code = row.get("quHuaDaiMa") or ""
            city_name = row.get("diji") or ""
            if not city_code or not city_name:
                continue
            if city_code not in seen_city:
                seen_city.add(city_code)
                cities.append({"code": city_code, "name": city_name, "province": pname})
            # 拉县级
            sub = post_select({"shengji": pqname, "diji": city_name})
            for crow in sub:
                cnty_code = crow.get("quHuaDaiMa") or ""
                cnty_name = crow.get("xianji") or ""
                if not cnty_code or not cnty_name:
                    continue
                if cnty_code not in seen_county:
                    seen_county.add(cnty_code)
                    counties.append({"code": cnty_code, "name": cnty_name,
                                     "city": city_name, "province": pname})
            time.sleep(0.6)  # 低频合规
        provinces.append({"code": pcode, "name": pname})
        print(f"[ok] {pname}: 市{len([c for c in cities if c['province']==pname])} 县{len([c for c in counties if c['province']==pname])}")

    for pcode, pqname, pname in SAR:
        provinces.append({"code": pcode, "name": pname})

    out = {
        "meta": {
            "source": "民政部·全国行政区划信息查询平台 xzqh.mca.gov.cn（selectJson 接口，只读公开查询）",
            "source_url": "http://xzqh.mca.gov.cn/map",
            "fetched_at": datetime.now().isoformat(timespec="seconds"),
            "backup_source_pending": "国家统计局 stats.gov.cn/sj/tjbz（页面改版中 404，S1 会话补抓对账）",
            "counts": {"provinces": len(provinces), "cities": len(cities), "counties": len(counties)},
        },
        "provinces": provinces,
        "cities": cities,
        "counties": counties,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(f"\n保存 {OUT}")
    print(f"省 {len(provinces)}  市 {len(cities)}  县 {len(counties)}")
    if len(counties) < 2800:
        print("[warn] 县数明显低于预期 3400+（可能省fetch失败），建议 --force 重跑")
        sys.exit(1)


if __name__ == "__main__":
    main()
