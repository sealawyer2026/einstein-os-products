#!/usr/bin/env node
/**
 * S2 数据构建：把 S1 的三个数据源 + 县界归属，编译成前端一次加载的 data/hex_yields.json
 *
 * 用法：node tools/build_yields.mjs [--pretty]
 * 产出：
 *   data/hex_yields.json  { meta, counties, hexes }
 *     counties[code] = 县名/城市/省/GDP/人口/面积/AQI/密度/人均GDP/四大yield/质量标记
 *     hexes["q,r"]   = { county, share, yields:[金币,食物,生产力,环境], composite }
 *   meta.stats = 各透镜 p5/p95（用于色阶，避免极端值把中间压成一片）
 *
 * 权威性：GDP 县码对齐走 src/yields.js::resolveGdpCounties（地级市上下文三级解析），
 *        修正 S1 同名区错配；直辖市市辖区由 data/gdp_supplement.json 补缺并单独标注来源。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeYields, resolveGdpCounties, matchAqiCity, buildHexYields,
  quantile, LENSES,
} from '../src/yields.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PRETTY = process.argv.includes('--pretty');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

const admin = readJson('data/admin_codes.json');
const census = readJson('data/census_county.json');
const gdpRaw = readJson('data/gdp_county.json');
const aqiRaw = readJson('data/aqi_city.json');
const hexRaw = readJson('data/hex_to_county.json');
const areaRaw = readJson('data/county_area.json');
const supplement = readJson('data/gdp_supplement.json');
const supplement2 = readJson('data/gdp_supplement2.json');
const gdpHistoryAll = supplement2.gdp_history_all || {};

// ---------- 1. GDP 县码对齐（修正同名区错配） ----------
const { byCode: gdpByCode, diag: gdpDiag } = resolveGdpCounties(gdpRaw.counties, admin);

// ---------- 2. 补直辖市市辖区 ----------
let supplementUsed = 0;
for (const [code, rec] of Object.entries(supplement.counties || {})) {
  const existing = gdpByCode[code];
  if (existing && Number.isFinite(existing.gdp_yi)) continue;
  gdpByCode[code] = {
    name: rec.name, city: rec.city, province: rec.province,
    gdp_yi: rec.gdp_yi, gdp_year: supplement.meta.year,
    _supplement: true, county_code: code,
  };
  supplementUsed++;
}

// ---------- 2b. S3 强县补充源（红黑 gdpsrnd 主表回填，仅补缺） ----------
let supplement2Used = 0;
for (const [code, rec] of Object.entries(supplement2.counties || {})) {
  const existing = gdpByCode[code];
  if (existing && Number.isFinite(existing.gdp_yi)) continue;
  gdpByCode[code] = {
    name: rec.name, city: rec.city, province: rec.province,
    gdp_yi: rec.gdp_yi, gdp_year: rec.gdp_year,
    _supplement2: true, county_code: code,
  };
  supplement2Used++;
}

// ---------- 3. AQI 城市索引 ----------
const aqiByKey = new Map(Object.entries(aqiRaw.cities || {}));
const aqiMatched = new Set();

// ---------- 4. 县事实表（只保留 hex 用到的县） ----------
const adminByCode = new Map((admin.counties || []).map(c => [c.code, c]));
const adminCityByCode = new Map((admin.cities || []).map(c => [c.code, c]));
// 县事实表覆盖「格内出现过的所有县」（含次要多县格），面板可下钻；tile 归属仍按 share 最大县。
const usedCodes = new Set();
for (const h of Object.values(hexRaw.hexes || {})) {
  if (h.county) usedCodes.add(h.county);
  for (const x of h.counties || []) if (x.code) usedCodes.add(x.code);
}

const counties = {};
const audit = {
  usedCounties: usedCodes.size,
  withAdmin: 0, withGdp: 0, withGdpCounty: 0, withGdpSupplement: 0, withGdpSupplement2: 0,
  withPop: 0, withArea: 0, withAreaGeojson: 0, withAqi: 0, fullData: 0,
  noAdmin: [],
};
const hexCountByCounty = new Map();
const shareHexCountByCounty = new Map();
for (const h of Object.values(hexRaw.hexes || {})) {
  if (h.county) hexCountByCounty.set(h.county, (hexCountByCounty.get(h.county) || 0) + 1);
  for (const x of h.counties || []) {
    if (x.code) shareHexCountByCounty.set(x.code, (shareHexCountByCounty.get(x.code) || 0) + 1);
  }
}

for (const code of usedCodes) {
  const adm = adminByCode.get(code);
  const cen = (census.counties || {})[code];
  const g = gdpByCode[code];
  audit.withAdmin += adm ? 1 : 0;
  if (!adm) audit.noAdmin.push(code);

  // 东莞/中山等「不设区的地级市」在县界库里用市码当县码，名称回退到市名
  const cityRec = adminCityByCode.get(code);
  const name = adm?.name || cityRec?.name || g?.name || code;
  const city = adm?.city || cityRec?.name || g?.city || '';
  const province = adm?.province || cityRec?.province || g?.province || '';

  let gdpYi = Number.isFinite(g?.gdp_yi) ? g.gdp_yi : null;
  let gdpYear = Number.isFinite(g?.gdp_year) ? g.gdp_year : null;
  let gdpSource = g ? (g._supplement ? 'supplement' : (g._supplement2 ? 'supplement2' : 'county')) : null;
  if (gdpYi == null) gdpSource = null; // 有页面但没解析出 GDP 值 → 不冒充有源

  let popWan = Number.isFinite(g?.pop_wan) ? g.pop_wan : null;
  let popYear = popWan != null ? gdpYear : null;
  if (popWan == null && Number.isFinite(cen?.pop_2020)) {
    popWan = Math.round((cen.pop_2020 / 1e4) * 100) / 100;
    popYear = 2020;
  }
  // 面积：优先 GDP 源官方值，缺失时用县界 GeoJSON 派生面积（标注 area_source）
  let areaKm2 = Number.isFinite(g?.area_km2) && g.area_km2 > 0 ? g.area_km2 : null;
  let areaSource = areaKm2 != null ? 'gdp_source' : null;
  if (areaKm2 == null && Number.isFinite(areaRaw.areas?.[code]) && areaRaw.areas[code] > 0) {
    areaKm2 = Math.round(areaRaw.areas[code] * 100) / 100;
    areaSource = 'geojson';
    audit.withAreaGeojson++;
  }

  // 人均 GDP：优先源值，否则 GDP/人口 现算
  let perCapita = Number.isFinite(g?.gdp_per_capita) ? g.gdp_per_capita : null;
  if (perCapita == null && gdpYi != null && popWan) {
    perCapita = Math.round((gdpYi * 1e8) / (popWan * 1e4));
  }

  // AQI：优先昨日日均（稳定），没有再用实时
  // 省直辖县级单位（仙桃/潜江/济源/五指山…）的 city 字段是「省直辖县级行政单位」，
  // 第一轮匹配不到时用县名再匹配一次（AQI 源按城市短名索引）。
  let aqiKey = matchAqiCity(city, province, aqiByKey);
  if (!aqiKey) aqiKey = matchAqiCity(name, province, aqiByKey);
  const aq = aqiKey ? aqiByKey.get(aqiKey) : null;
  if (aqiKey) aqiMatched.add(aqiKey);
  const aqi = aq ? (Number.isFinite(aq.aqi_daily) ? aq.aqi_daily : (Number.isFinite(aq.aqi_realtime) ? aq.aqi_realtime : null)) : null;
  const aqiLevel = aq ? (Number.isFinite(aq.aqi_daily) ? aq.level_daily : aq.level_realtime) : null;

  const factsInput = {
    gdp_yi: gdpYi, gdp_per_capita: perCapita, pop_wan: popWan, area_km2: areaKm2, aqi,
    gold_quality: gdpSource || 'fallback',
    food_quality: (popWan != null && areaKm2 != null) ? 'real' : (popWan != null ? 'partial' : 'fallback'),
    production_quality: perCapita != null ? 'real' : 'fallback',
  };
  const y = computeYields(factsInput);

  counties[code] = {
    code, name, city, province,
    gdp_yi: gdpYi, gdp_year: gdpYear, gdp_source: gdpSource,
    pop_wan: popWan, pop_year: popYear,
    area_km2: areaKm2, area_source: areaSource,
    density: (popWan != null && areaKm2) ? Math.round((popWan * 1e4) / areaKm2) : null,
    per_capita: y.perCapita,
    aqi, aqi_level: aqiLevel, aqi_city: aqiKey, aqi_date: aq?.daily_date || null,
    yields: {
      gold: y.gold, food: y.food, production: y.production,
      environment: y.environment, composite: y.composite, quality: y.quality,
    },
    n_hexes: hexCountByCounty.get(code) || 0,
    share_hexes: shareHexCountByCounty.get(code) || 0,
    ...(Number.isFinite(gdpYi) && gdpHistoryAll[code] && Object.keys(gdpHistoryAll[code]).length >= 2
      ? { gdp_history: gdpHistoryAll[code] } : {}),
  };
  if (gdpYi != null) {
    audit.withGdp++;
    if (gdpSource === 'supplement') audit.withGdpSupplement++;
    else if (gdpSource === 'supplement2') audit.withGdpSupplement2++;
    else audit.withGdpCounty++;
  }
  if (popWan != null) audit.withPop++;
  if (areaKm2 != null) audit.withArea++;
  if (aqi != null) audit.withAqi++;
  if (gdpYi != null && popWan != null && areaKm2 != null && aqi != null) audit.fullData++;
}

// 县名冲突：不同省同名县在面板需带省/市，避免「朝阳区」歧义
const nameDupes = new Map();
for (const c of Object.values(counties)) nameDupes.set(c.name, (nameDupes.get(c.name) || 0) + 1);
const ambiguousNames = [...nameDupes].filter(([, n]) => n > 1).length;

// ---------- 5. hex → yield ----------
const built = buildHexYields(hexRaw.hexes, counties);

// ---------- 6. 透镜色阶统计（按 hex 加权，地图视觉分布更均匀） ----------
function hexWeightedValues(pick) {
  const vals = [];
  for (const h of Object.values(built.hexes)) {
    const c = counties[h.county];
    const v = c ? pick(c) : null;
    if (Number.isFinite(v) && v > 0) vals.push(v);
  }
  return vals.sort((a, b) => a - b);
}
const gdpVals = hexWeightedValues(c => c.gdp_yi);
const popVals = hexWeightedValues(c => c.pop_wan);
const pcVals = hexWeightedValues(c => c.per_capita);
const aqiVals = hexWeightedValues(c => c.aqi);

const round2 = (v) => v == null ? null : Math.round(v * 100) / 100;
const stats = {
  gdp: { p5: round2(quantile(gdpVals, 0.05)), p50: round2(quantile(gdpVals, 0.5)), p95: round2(quantile(gdpVals, 0.95)) },
  pop: { p5: round2(quantile(popVals, 0.05)), p50: round2(quantile(popVals, 0.5)), p95: round2(quantile(popVals, 0.95)) },
  gdppc: { p5: round2(quantile(pcVals, 0.05)), p50: round2(quantile(pcVals, 0.5)), p95: round2(quantile(pcVals, 0.95)) },
  aqi: { p5: round2(quantile(aqiVals, 0.05)), p50: round2(quantile(aqiVals, 0.5)), p95: round2(quantile(aqiVals, 0.95)) },
};

// ---------- 7. 审计直方图 ----------
function histogram(field) {
  const h = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, 0]));
  for (const c of Object.values(counties)) h[c.yields[field]]++;
  return h;
}

const out = {
  meta: {
    version: 'S2-1',
    generated_at: new Date().toISOString(),
    grid: { hex_count: Object.keys(built.hexes).length, hex_source: 'data/hex_to_county.json', hex_r_km: hexRaw.meta?.hex_r_km ?? 25 },
    counties: Object.keys(counties).length,
    lenses: LENSES.map(l => l.id),
    stats,
    formula: {
      gold: 'ln(gdp_yi+1) 归一化，1亿~6000亿 → 1..12 档',
      food: '人口密度对数钟形（峰值300人/km², σ=0.9）×0.75 + 人口规模 ln 归一 ×0.25',
      production: 'ln(人均GDP) 归一化，0.8万~30万元 → 1..12 档',
      environment: 'AQI 20→12 档，180→1 档（线性反序）',
      composite: '金币0.35 + 生产力0.25 + 食物0.20 + 环境0.20',
    },
    sources: {
      census: census.meta,
      gdp: gdpRaw.meta,
      aqi: aqiRaw.meta,
      supplement: supplement.meta,
      supplement2: { purpose: supplement2.purpose, fills_count: supplement2.fills_count, misses_count: supplement2.misses_count, source: supplement2.sources?.[0], match_rules: supplement2.match_rules },
    },
    quality_note: 'quality=fallback 表示该指标缺数据，按中性兜底档位渲染并在 City View 标注；environment=city 表示 AQI 为城市级数据下放到县。',
    audit: {
      ...audit,
      gdp_resolver: gdpDiag,
      supplement_used: supplementUsed,
      aqi_cities_matched: aqiMatched.size,
      aqi_cities_total: aqiByKey.size,
      ambiguous_county_names: ambiguousNames,
      hex_mixed: built.diag.mixed,
      histograms: { gold: histogram('gold'), food: histogram('food'), production: histogram('production'), environment: histogram('environment') },
    },
  },
  counties,
  hexes: built.hexes,
};

const outPath = path.join(ROOT, 'data/hex_yields.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, PRETTY ? 2 : 0) + '\n');
const bytes = fs.statSync(outPath).size;

console.log('=== build_yields ===');
console.log('counties used:', audit.usedCounties, '| hexes with data:', built.diag.land, '/', built.diag.total);
console.log('GDP:', audit.withGdp, '(county', audit.withGdpCounty, '+ supplement', audit.withGdpSupplement, ')',
  '| pop:', audit.withPop, '| area:', audit.withArea, '| AQI:', audit.withAqi, '| full:', audit.fullData);
console.log('GDP resolver:', JSON.stringify(gdpDiag));
console.log('AQI matched cities:', aqiMatched.size, '/', aqiByKey.size);
console.log('stats:', JSON.stringify(stats));
for (const f of ['gold', 'food', 'production', 'environment']) {
  console.log('hist', f, JSON.stringify(histogram(f)));
}
console.log('sample 西城:', JSON.stringify(counties['110102']));
console.log('sample 南山:', JSON.stringify(counties['440305']));
console.log('sample 漠河:', JSON.stringify(counties['232701']));
console.log('wrote', outPath, bytes, 'bytes');
