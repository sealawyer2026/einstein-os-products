// ChinaCiv S2 · 数据→tile yield 计算层
// 设计原则：
//   1) 纯函数：不读文件、不碰 DOM、不依赖 Phaser —— 浏览器 / Node 单测 / 构建脚本共用同一套公式
//   2) 对数压缩：GDP / 人均 GDP 跨 4 个数量级，线性归一化会让沿海少数县吃掉所有档位
//   3) 每一档 1..12，缺数据给「中性兜底」并在 quality 里标注，绝不静默当 0
// 对应 PLAN.md §2.1 产量映射；食物无县级农业数据时用「人口密度钟形曲线 + 人口规模」代理。

export const YIELD_MIN = 1;
export const YIELD_MAX = 12;

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------- 基础归一化 ----------

/** 对数归一化到 0..1（value/lo/hi 必须 >0）。返回 null 表示数据不可用。 */
export function logNorm(value, lo, hi) {
  if (!isNum(value) || value <= 0 || !isNum(lo) || !isNum(hi) || hi <= lo) return null;
  const t = (Math.log(value) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return clamp(t, 0, 1);
}

/** 0..1 → 1..12 整数档 */
export function toYield(t) {
  if (t == null) return null;
  return clamp(Math.round(YIELD_MIN + (YIELD_MAX - YIELD_MIN) * clamp(t, 0, 1)), YIELD_MIN, YIELD_MAX);
}

// ---------- 四大 yield 公式 ----------

// 金币：县级 GDP（亿元）。锚点 1 亿 ~ 6000 亿（6000 亿≈西城/海淀级）。
export const GOLD_LO_GDP_YI = 1;
export const GOLD_HI_GDP_YI = 6000;

export function goldFromGdp(gdpYi) {
  if (!isNum(gdpYi) || gdpYi < 0) return null;
  const lo = Math.log(GOLD_LO_GDP_YI + 1);
  const hi = Math.log(GOLD_HI_GDP_YI + 1);
  const t = (Math.log(gdpYi + 1) - lo) / (hi - lo);
  return toYield(t);
}

// 食物：无县级农业数据 → 人口密度钟形曲线（峰值 300 人/km²，华北平原农业县典型值）
//       + 人口规模（农业劳动力/产出总量代理）。超大城市核心区密度极高 → 食物回落到 2~3。
export const FOOD_PEAK_DENSITY = 300; // 人/km²
export const FOOD_DENSITY_SIGMA = 0.9; // 对数标准差
export const FOOD_POP_FULL_WAN = 1500; // 人口规模封顶（万人）

export function foodFromPopArea(popWan, areaKm2) {
  if (!isNum(popWan) || popWan < 0) return null;
  const popScore = clamp(Math.log(popWan + 1) / Math.log(FOOD_POP_FULL_WAN + 1), 0, 1);
  if (!isNum(areaKm2) || areaKm2 <= 0) return toYield(0.5 * popScore); // 面积缺失：只用人口，权重减半
  const density = (popWan * 1e4) / areaKm2;
  const x = Math.log(Math.max(density, 0.01) / FOOD_PEAK_DENSITY) / FOOD_DENSITY_SIGMA;
  const densityScore = Math.exp(-0.5 * x * x);
  return toYield(0.75 * densityScore + 0.25 * popScore);
}

// 生产力：人均 GDP（元）。锚点 8000 ~ 300000 元（30 万≈西城/黄浦级）。
export const PROD_LO_PER_CAPITA = 8000;
export const PROD_HI_PER_CAPITA = 300000;

export function productionFromGdpPerCapita(perCapita) {
  const t = logNorm(perCapita, PROD_LO_PER_CAPITA, PROD_HI_PER_CAPITA);
  return t == null ? null : toYield(t);
}

// 环境/宜居：AQI 越低越好。20 以下满分，180 以上 1 档。
export const AQI_BEST = 20;
export const AQI_WORST = 180;

export function environmentFromAqi(aqi) {
  if (!isNum(aqi) || aqi < 0) return null;
  const t = clamp((AQI_WORST - aqi) / (AQI_WORST - AQI_BEST), 0, 1);
  return toYield(t);
}

// ---------- 综合评分 ----------

export const COMPOSITE_WEIGHTS = Object.freeze({
  gold: 0.35, production: 0.25, food: 0.2, environment: 0.2,
});

export function compositeFromYields(y) {
  let sum = 0, wsum = 0;
  for (const [k, w] of Object.entries(COMPOSITE_WEIGHTS)) {
    if (isNum(y[k])) { sum += y[k] * w; wsum += w; }
  }
  return wsum > 0 ? Math.round((sum / wsum) * 100) / 100 : null;
}

// 缺数据兜底：宁可给低档 + 明确标注，也不假装是真实值
export const FALLBACK_YIELD = Object.freeze({ gold: 2, food: 3, production: 3, environment: 6 });

/** 由县级事实对象计算四大 yield。facts: {gdp_yi, gdp_per_capita, pop_wan, area_km2, aqi, gdp_source} */
export function computeYields(facts = {}) {
  const perCapita = isNum(facts.gdp_per_capita)
    ? facts.gdp_per_capita
    : (isNum(facts.gdp_yi) && isNum(facts.pop_wan) && facts.pop_wan > 0
      ? (facts.gdp_yi * 1e8) / (facts.pop_wan * 1e4) : null);

  const raw = {
    gold: goldFromGdp(facts.gdp_yi),
    food: foodFromPopArea(facts.pop_wan, facts.area_km2),
    production: productionFromGdpPerCapita(perCapita),
    environment: environmentFromAqi(facts.aqi),
  };
  const yields = {};
  const quality = {};
  for (const k of Object.keys(FALLBACK_YIELD)) {
    if (raw[k] == null) {
      yields[k] = FALLBACK_YIELD[k];
      quality[k] = 'fallback';
    } else {
      yields[k] = raw[k];
      quality[k] = k === 'environment' ? 'city' : (facts[k + '_quality'] || 'real');
    }
  }
  yields.composite = compositeFromYields(yields);
  return { ...yields, perCapita, quality };
}

// ---------- 行政区索引 & GDP 县码对齐（S1 数据修正）----------
// S1 的 gdp_county.json 里 county_code 是按「县名」全国匹配的，同名区会错配
// （长春朝阳区→北京朝阳区110105、南通通州区→北京通州区110112）。
// 这里用「地级市上下文 + 最长县名后缀 + 全国唯一名」三级解析重建县码。

export function cityShortName(name) {
  if (!name) return '';
  let s = String(name).replace(/[☆★\s]/g, '');
  for (const suf of ['特别行政区', '自治州', '自治县', '地区', '盟', '市']) {
    if (s.endsWith(suf) && s.length > suf.length) return s.slice(0, -suf.length);
  }
  return s;
}

export function cleanGdpName(name) {
  return String(name || '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/(最新|常住户籍|常住人口|户籍人口|GDP数据)$/g, '')
    .trim();
}

export function buildAdminIndex(admin) {
  const counties = admin.counties || [];
  const cities = admin.cities || [];
  const countyByCode = new Map();
  const countiesByName = new Map();
  const countiesByCityName = new Map();
  const cityNamesByShort = new Map();
  for (const c of counties) {
    countyByCode.set(c.code, c);
    if (!countiesByName.has(c.name)) countiesByName.set(c.name, []);
    countiesByName.get(c.name).push(c);
    if (!countiesByCityName.has(c.city)) countiesByCityName.set(c.city, []);
    countiesByCityName.get(c.city).push(c);
  }
  for (const c of cities) {
    const s = cityShortName(c.name);
    if (!cityNamesByShort.has(s)) cityNamesByShort.set(s, []);
    cityNamesByShort.get(s).push(c.name);
    if (!cityNamesByShort.has(c.name)) cityNamesByShort.set(c.name, []);
    cityNamesByShort.get(c.name).push(c.name);
  }
  return { counties, cities, countyByCode, countiesByName, countiesByCityName, cityNamesByShort };
}

export function resolveGdpCounties(gdpCounties, admin) {
  const idx = buildAdminIndex(admin);
  const byCode = {};
  const diag = { total: 0, city: 0, unique: 0, code: 0, dropped: 0, codeFixed: 0 };
  for (const rec of Object.values(gdpCounties || {})) {
    diag.total++;
    const nm = cleanGdpName(rec.name_clean || rec.name);
    const recCity = rec.city || '';
    let resolved = null, how = '';

    // 1) 地级市上下文内做「全等 / 最长后缀」匹配（解决同名区）
    const cityCandidates = idx.cityNamesByShort.get(recCity) || [];
    const local = [];
    for (const cityName of cityCandidates) {
      for (const c of idx.countiesByCityName.get(cityName) || []) {
        // 地级市上下文内允许「包含」：如「黄岛区（西海岸新区）」→ 黄岛区
        if (nm === c.name || nm.endsWith(c.name) || nm.includes(c.name)) local.push(c);
      }
    }
    if (local.length) {
      local.sort((a, b) => b.name.length - a.name.length);
      resolved = local[0]; how = 'city';
    }

    // 2) 全国唯一县名
    if (!resolved) {
      const exact = idx.countiesByName.get(nm) || [];
      if (exact.length === 1) { resolved = exact[0]; how = 'unique'; }
    }

    // 3) 回退：保留原县码，但要求县名一致（防止同名错配扩散）
    if (!resolved && rec.county_code && idx.countyByCode.has(rec.county_code)) {
      const c = idx.countyByCode.get(rec.county_code);
      if (nm === c.name || nm.endsWith(c.name)) { resolved = c; how = 'code'; }
    }

    if (!resolved) { diag.dropped++; continue; }
    if (rec.county_code && rec.county_code !== resolved.code) diag.codeFixed++;
    diag[how]++;
    const old = byCode[resolved.code];
    const score = (r) => ['gdp_yi', 'pop_wan', 'area_km2', 'gdp_per_capita']
      .reduce((n, f) => n + (isNum(r[f]) ? 1 : 0), 0);
    if (!old || score(rec) > score(old)) byCode[resolved.code] = rec;
  }
  return { byCode, diag };
}

// ---------- AQI 城市匹配 ----------
// AQI 源按「城市短名」索引（三亚/临夏回族自治州/北京），行政区表是「三亚市/北京市」。
// 匹配顺序：全等 → 去后缀全等 → 前缀（长名以短名开头）→ 直辖市特判。

export function buildAqiCityIndex(aqiCities) {
  const byKey = new Map();
  for (const [k, v] of Object.entries(aqiCities || {})) byKey.set(k, v);
  return byKey;
}

export function matchAqiCity(cityName, provinceName, aqiByKey) {
  if (!cityName) return null;
  if (aqiByKey.has(cityName)) return cityName;
  const short = cityShortName(cityName);
  if (aqiByKey.has(short)) return short;
  let best = null;
  for (const k of aqiByKey.keys()) {
    if (cityName.startsWith(k) || k.startsWith(short)) {
      if (!best || k.length > best.length) best = k;
    }
  }
  if (best) return best;
  if (provinceName) {
    const ps = cityShortName(provinceName);
    if (aqiByKey.has(ps)) return ps;
  }
  return null;
}

// ---------- 六边形 → 县 → yield ----------

export function buildHexYields(hexes, countyFacts) {
  const out = {};
  const diag = { total: 0, land: 0, missingCounty: 0, mixed: 0 };
  for (const [key, h] of Object.entries(hexes || {})) {
    diag.total++;
    const code = h.county;
    const f = code ? countyFacts[code] : null;
    if (!f) { diag.missingCounty++; continue; }
    diag.land++;
    if ((h.counties || []).length > 1 && (h.share ?? 1) < 0.95) diag.mixed++;
    const others = (h.counties || [])
      .filter(x => x.code && x.code !== code && (x.share ?? 0) >= 0.03)
      .sort((a, b) => (b.share ?? 0) - (a.share ?? 0))
      .slice(0, 4)
      .map(x => [x.code, Math.round((x.share ?? 0) * 1000) / 1000]);
    out[key] = {
      county: code,
      share: h.share ?? 1,
      yields: [f.yields.gold, f.yields.food, f.yields.production, f.yields.environment],
      composite: f.yields.composite,
      ...(others.length ? { others } : {}),
    };
  }
  return { hexes: out, diag };
}

// ---------- 透镜 ----------

export const LENSES = Object.freeze([
  { id: 'composite', name: '综合评分', icon: '★', desc: '金币35% + 生产力25% + 食物20% + 环境20%',
    palette: [0x10131f, 0x26305e, 0x3f6f8f, 0x7fb69a, 0xe9d8a0], lowLabel: '1 档', highLabel: '12 档' },
  { id: 'gold', name: '金币', icon: '🪙', desc: '县级 GDP 对数压缩（1亿~6000亿元 → 1~12 档）',
    palette: [0x1f1500, 0x5a3d00, 0xa87400, 0xf2c14e, 0xffe9a3], lowLabel: '1 档', highLabel: '12 档' },
  { id: 'food', name: '食物', icon: '🌾', desc: '人口密度钟形曲线 + 人口规模（无农业数据时的代理）',
    palette: [0x0b1f10, 0x14532d, 0x2e7d32, 0x7cb342, 0xc5e1a5], lowLabel: '1 档', highLabel: '12 档' },
  { id: 'production', name: '生产力', icon: '⚡', desc: '人均 GDP 对数压缩（0.8万~30万元 → 1~12 档）',
    palette: [0x101826, 0x1e3a5f, 0x2f6f9f, 0x4fa3c7, 0xa5e3f5], lowLabel: '1 档', highLabel: '12 档' },
  { id: 'environment', name: '环境', icon: '🌿', desc: '城市 AQI 反序（20 以下满分，180 以上 1 档）',
    palette: [0x06201f, 0x0b4f4a, 0x0f766e, 0x2dd4bf, 0xa7f3e8], lowLabel: '差', highLabel: '优' },
  { id: 'gdp', name: 'GDP', icon: '¥', desc: '县级 GDP 绝对值（对数色阶，p5~p95）',
    palette: [0x1a0f1f, 0x4a1d5c, 0x8e2f8a, 0xd45fa8, 0xffc2e2], lowLabel: '低', highLabel: '高' },
  { id: 'pop', name: '人口', icon: '👥', desc: '县级常住人口（对数色阶，p5~p95）',
    palette: [0x1a1208, 0x4a3512, 0x8a6a1f, 0xd4a63a, 0xffe08a], lowLabel: '少', highLabel: '多' },
  { id: 'aqi', name: 'AQI', icon: '💨', desc: '城市空气质量（越红越污染）',
    palette: [0x0b3d2e, 0x2e7d32, 0xd4b106, 0xe07b19, 0xc62828], lowLabel: '优', highLabel: '重污染' },
  { id: 'gdppc', name: '人均GDP', icon: '📈', desc: '人均 GDP（对数色阶，p5~p95）',
    palette: [0x0d1b2a, 0x1b4965, 0x2a9d8f, 0x8ecae6, 0xe0fbfc], lowLabel: '低', highLabel: '高' },
]);

export const LENS_BY_ID = Object.freeze(Object.fromEntries(LENSES.map(l => [l.id, l])));

/** 单 hex 在某透镜下的 0..1 色阶值；null = 无数据（画灰色）。 */
export function lensValue(hex, county, lensId, stats) {
  if (!hex || !county) return null;
  const y = hex.yields || [];
  const c = county;
  const q = (k) => stats?.[k] || {};
  switch (lensId) {
    case 'gold': return (y[0] - 1) / 11;
    case 'food': return (y[1] - 1) / 11;
    case 'production': return (y[2] - 1) / 11;
    case 'environment': return (y[3] - 1) / 11;
    case 'composite': return c.yields?.composite != null ? (c.yields.composite - 1) / 11 : null;
    case 'gdp': return logNorm(c.gdp_yi, q('gdp').p5, q('gdp').p95);
    case 'pop': return logNorm(c.pop_wan, q('pop').p5, q('pop').p95);
    case 'gdppc': return logNorm(c.per_capita, q('gdppc').p5, q('gdppc').p95);
    case 'aqi': {
      if (!isNum(c.aqi)) return null;
      const lo = q('aqi').p5 ?? 20, hi = q('aqi').p95 ?? 150;
      return 1 - clamp((c.aqi - lo) / Math.max(1, hi - lo), 0, 1);
    }
    default: return null;
  }
}

/** 调色板线性插值 → 0xRRGGBB */
export function rampColor(palette, t) {
  if (t == null) return 0x2a3242;
  const x = clamp(t, 0, 1) * (palette.length - 1);
  const i = Math.floor(x), f = x - i;
  const a = palette[i], b = palette[Math.min(i + 1, palette.length - 1)];
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * f) << 16) |
         (Math.round(ag + (bg - ag) * f) << 8) |
         Math.round(ab + (bb - ab) * f);
}

export function cssColor(n) { return '#' + n.toString(16).padStart(6, '0'); }

export function quantile(sortedValues, p) {
  if (!sortedValues.length) return null;
  const idx = clamp((sortedValues.length - 1) * p, 0, sortedValues.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (idx - lo);
}
