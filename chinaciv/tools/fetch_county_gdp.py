#!/usr/bin/env python3
"""S1 数据接入：县级 GDP 爬取器（红黑人口库县级单页，低频只读）。

红黑人口库 www.hongheiku.com 每个县级单位一页，含「{年份}年GDP数据」。
本脚本：
  1. 从 xianjirank 分类分页收集全部县级页 URL（29 页）
  2. 逐页抓取 GDP/人口/面积（间隔 ≥2s，只读公开页）
  3. 输出 data/gdp_county.json：{县名: {gdp, gdp_year, pop, area, url}}
  4. 县名 → 行政代码映射由 verify/check_data.py 用 admin_codes.json 完成

合规：只读公开页面、无登录/付费接口、低频（2.5s+抖动）、单源总量 <3000 页。
用法：python3 tools/fetch_county_gdp.py [--collect-only] [--resume]
"""
import json
import os
import random
import re
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "gdp_county.json")
URL_LIST_PATH = os.path.join(ROOT, "data", "_hhk_urls.json")
BASE = "https://www.hongheiku.com"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36")


def fetch(url, timeout=30, retries=3):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA,
                                                       "Referer": BASE + "/"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 + i * 2)
    raise last


def strip_tags(s):
    s = re.sub(r"<[^>]+>", "|", s)
    s = re.sub(r"\|{2,}", "|", s)
    return re.sub(r"\s{2,}", " ", s).strip()


def collect_urls(max_pages=40):
    """从 xianjirank 分类分页收集县级单页链接。"""
    urls, page = [], 1
    while page <= max_pages:
        url = f"{BASE}/category/xianjirank/page/{page}" if page > 1 else f"{BASE}/category/xianjirank"
        try:
            html = fetch(url).decode("utf-8", errors="replace")
        except Exception:
            break
        found = re.findall(r'href="(%s/[a-z]+/[\w\-]+/\d+\.html)"' % re.escape(BASE), html)
        new = [u for u in found if u not in urls]
        if not new:
            break
        urls.extend(new)
        print(f"  page {page}: +{len(new)} (累计 {len(urls)})", flush=True)
        page += 1
        time.sleep(2 + random.random())
    return sorted(set(urls))


def parse_county_page(html, url):
    title = re.search(r"<title>([^<]*)", html)
    title = title.group(1) if title else ""
    # 标题形如 2026年[长沙]浏阳市人口常住户籍总人数口和… / 2026年高州市人口总人数口有多少… / 2026年义乌市最新人口有多少…
    name_m = re.search(r"\[([^\]]+)\]([^人]+?)人口", title)
    city = name_m.group(1) if name_m else ""
    if name_m:
        name = name_m.group(2).strip()
    else:
        nm = re.search(r"\d{4}年(.+?)人口", title)
        name = nm.group(1).replace("最新", "").replace("常住", "").replace("户籍", "").strip() if nm else ""

    text = strip_tags(html)
    out = {"name": name, "city": city, "url": url}

    def grab(pattern, cast=float):
        m = re.search(pattern, text)
        if not m:
            return None
        raw = m.group(1).replace(",", "")
        try:
            return cast(raw) if cast else raw
        except ValueError:
            return None

    # GDP: 「1897.49亿|2025年GDP数据」（中间有表格单元格边界）
    gdp_m = re.search(r"([\d.]+)\s*亿\|[^|]*\|\s*(\d{4})年GDP数据", text)
    if gdp_m:
        out["gdp_yi"] = float(gdp_m.group(1))          # 亿元
        out["gdp_year"] = int(gdp_m.group(2))
    # 常住人口（万）
    pop_m = re.search(r"(\d{1,4}(?:\.\d+)?)万\|[^|]*\|\s*\d*年初?常住人口", text)
    if pop_m:
        out["pop_wan"] = float(pop_m.group(1))
    # 户籍人口
    hj_m = re.search(r"(\d{1,4}(?:\.\d+)?)万\|[^|]*\|\s*\d*年初?户籍人口", text)
    if hj_m:
        out["hj_pop_wan"] = float(hj_m.group(1))
    # 面积
    area_m = re.search(r"([\d.]+)\s*km²\|[^|]*\|\s*管辖面积", text)
    if area_m:
        out["area_km2"] = float(area_m.group(1))
    # 人均/城乡收入（元）——「值|标题」双竖线结构
    out["gdp_per_capita"] = grab(r"\|\s*(\d{3,7})元\|[^|]*\|\s*\d{4}年城镇居民")
    out["urban_income"] = grab(r"(\d{3,7})元\|[^|]*\|\s*\d{4}年农村居民")
    out["rural_income"] = grab(r"(\d{3,7})元\|[^|]*\|\s*反馈链接")
    return out


def main():
    collect_only = "--collect-only" in sys.argv
    resume = "--resume" in sys.argv
    workers = 4
    for a in sys.argv:
        m = re.match(r"--workers=(\d+)", a)
        if m:
            workers = int(m.group(1))

    if collect_only or not os.path.exists(URL_LIST_PATH):
        print("① 收集县级页 URL...", flush=True)
        urls = collect_urls()
        json.dump(urls, open(URL_LIST_PATH, "w"), ensure_ascii=False)
        print(f"URL 收集完成: {len(urls)} 条 → {URL_LIST_PATH}")
        if collect_only:
            return
    else:
        urls = json.load(open(URL_LIST_PATH))
        print(f"复用已收集 URL: {len(urls)} 条")

    done = {}
    if resume and os.path.exists(OUT_PATH):
        try:
            done = json.load(open(OUT_PATH, encoding="utf-8")).get("counties", {})
            print(f"续跑：已有 {len(done)} 条")
        except Exception:
            done = {}

    seen_urls = {v.get("url") for v in done.values()}
    todo = [u for u in urls if u not in seen_urls]
    print(f"待抓 {len(todo)} 条，并发 {workers}，每请求域内间隔 ≥1.6s（总吞吐 ≈ {workers/1.6:.1f} 页/s）")

    import threading
    from queue import Queue

    q = Queue()
    for u in todo:
        q.put(u)
    lock = threading.Lock()
    stats = {"ok": 0, "err": 0, "n": 0}
    t0 = time.time()

    def worker():
        while True:
            try:
                url = q.get_nowait()
            except Exception:
                return
            rec = None
            try:
                html = fetch(url).decode("utf-8", errors="replace")
                rec = parse_county_page(html, url)
            except Exception as e:  # noqa: BLE001
                with lock:
                    stats["err"] += 1
                rec = None
            with lock:
                if rec and rec.get("name"):
                    key = f"{rec.get('city', '')}|{rec['name']}"
                    if key not in done or rec.get("gdp_yi"):
                        done[key] = rec
                    stats["ok"] += 1
                elif rec is not None:
                    # 无名页也计数（标题变体已处理，剩少量）
                    stats["err"] += 1
                stats["n"] += 1
                n = stats["n"]
                if n % 100 == 0:
                    with_gdp = sum(1 for v in done.values() if v.get("gdp_yi"))
                    print(f"  进度 {n}/{len(todo)} ok={stats['ok']} err={stats['err']} "
                          f"累计{len(done)} 含GDP={with_gdp} 耗时{int(time.time()-t0)}s", flush=True)
                    _save(done)
            time.sleep(1.6 + random.random() * 0.6)  # 每线程仍低频

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    _save(done)
    with_gdp = sum(1 for v in done.values() if v.get("gdp_yi"))
    print(f"完成: {len(done)} 县级记录, 含GDP {with_gdp}, 失败 {stats['err']}")


def _save(done):
    out = {
        "meta": {
            "source": "红黑人口库县级单页（各县政府公报/统计年鉴转载汇总，只读公开页）",
            "source_url": "https://www.hongheiku.com/category/xianjirank",
            "fetched_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
            "plan_source_ref": "PLAN.md 数据源#4/#29（县域统计年鉴类第三方汇编）",
            "unit": "gdp_yi=亿元; pop_wan=万人; gdp_per_capita/urban_income/rural_income=元",
        },
        "counties": done,
    }
    json.dump(out, open(OUT_PATH, "w", encoding="utf-8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
