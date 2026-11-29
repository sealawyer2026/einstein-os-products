// S2 单元测试：yield 公式 + 县码解析 + 六边形归属 + 透镜色阶
// 运行：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  YIELD_MIN, YIELD_MAX, goldFromGdp, foodFromPopArea, productionFromGdpPerCapita,
  environmentFromAqi, compositeFromYields, computeYields,
  resolveGdpCounties, matchAqiCity, buildHexYields, lensValue, rampColor, quantile,
} from '../src/yields.js';

test('金币：GDP 对数压缩，1..12 档且单调', () => {
  assert.equal(goldFromGdp(6038), 12);   // 西城级
  assert.equal(goldFromGdp(1000), 10);
  assert.equal(goldFromGdp(50), 5);
  assert.equal(goldFromGdp(5), 3);
  assert.equal(goldFromGdp(0), 1);
  assert.equal(goldFromGdp(null), null);
  assert.equal(goldFromGdp(-1), null);
  let prev = 0;
  for (const gdp of [0.2, 1, 5, 10, 50, 100, 500, 1000, 3000, 6000, 20000]) {
    const v = goldFromGdp(gdp);
    assert.ok(v >= YIELD_MIN && v <= YIELD_MAX, `gold(${gdp})=${v} 越界`);
    assert.ok(v >= prev, `gold 应单调不降: gdp=${gdp}`);
    prev = v;
  }
});

test('食物：农业密度峰值高，超大城市核心区/荒漠低', () => {
  const farm = foodFromPopArea(120, 4000);   // 300 人/km² 华北平原
  const urban = foodFromPopArea(110.62, 50.28); // 西城 2.2 万人/km²
  const desert = foodFromPopArea(1, 100000);  // 0.1 人/km²
  assert.ok(farm >= 10, `农业县食物应高，实际 ${farm}`);
  assert.ok(urban <= 4, `城市核心区食物应低，实际 ${urban}`);
  assert.ok(desert <= 3, `荒漠食物应低，实际 ${desert}`);
  // 面积缺失：只用人口，权重减半
  const noArea = foodFromPopArea(120, null);
  assert.ok(noArea >= 1 && noArea <= 7);
  assert.equal(foodFromPopArea(null, 100), null);
});

test('生产力：人均 GDP 对数压缩', () => {
  assert.equal(productionFromGdpPerCapita(300000), 12);
  assert.equal(productionFromGdpPerCapita(8000), 1);
  assert.equal(productionFromGdpPerCapita(5000), 1);
  assert.equal(productionFromGdpPerCapita(30000), 5);
  assert.equal(productionFromGdpPerCapita(null), null);
  let prev = 0;
  for (const pc of [3000, 8000, 20000, 50000, 100000, 300000, 900000]) {
    const v = productionFromGdpPerCapita(pc);
    assert.ok(v >= prev);
    prev = v;
  }
});

test('环境：AQI 反序', () => {
  assert.equal(environmentFromAqi(20), 12);
  assert.equal(environmentFromAqi(10), 12);
  assert.equal(environmentFromAqi(180), 1);
  assert.equal(environmentFromAqi(300), 1);
  assert.equal(environmentFromAqi(96), 7);
  assert.equal(environmentFromAqi(null), null);
  assert.ok(environmentFromAqi(30) > environmentFromAqi(120));
});

test('综合评分：权重 35/25/20/20，缺项自动归一', () => {
  assert.equal(compositeFromYields({ gold: 12, food: 12, production: 12, environment: 12 }), 12);
  assert.equal(compositeFromYields({ gold: 12, food: 3, production: 12, environment: 9 }), 9.6);
  const partial = compositeFromYields({ gold: 10, food: null, production: 6, environment: null });
  assert.equal(partial, 8.33); // (10*.35 + 6*.25)/.6 = 8.333… → 8.33
});

test('computeYields：缺数据兜底并标注 quality', () => {
  const full = computeYields({ gdp_yi: 6038, pop_wan: 110.62, area_km2: 50.28, aqi: 96 });
  assert.equal(full.gold, 12);
  assert.equal(full.food, 3);
  assert.equal(full.production, 12);
  assert.equal(full.environment, 7);
  assert.equal(full.composite, 9.2);
  assert.equal(full.quality.gold, 'real');
  assert.equal(full.quality.environment, 'city');

  const missing = computeYields({});
  assert.deepEqual(
    { gold: missing.gold, food: missing.food, production: missing.production, environment: missing.environment },
    { gold: 2, food: 3, production: 3, environment: 6 },
  );
  assert.equal(missing.quality.gold, 'fallback');
  assert.equal(missing.quality.environment, 'fallback');
});

test('GDP 县码解析：同名区按地级市上下文纠正，不跨省错配', () => {
  const admin = {
    cities: [
      { code: '110100', name: '北京市' }, { code: '220100', name: '长春市' },
      { code: '320600', name: '南通市' }, { code: '440300', name: '深圳市' },
      { code: '230400', name: '鹤岗市' }, { code: '330200', name: '宁波市' },
    ],
    counties: [
      { code: '110105', name: '朝阳区', city: '北京市', province: '北京市' },
      { code: '220104', name: '朝阳区', city: '长春市', province: '吉林省' },
      { code: '110112', name: '通州区', city: '北京市', province: '北京市' },
      { code: '320612', name: '通州区', city: '南通市', province: '江苏省' },
      { code: '440305', name: '南山区', city: '深圳市', province: '广东省' },
      { code: '230404', name: '南山区', city: '鹤岗市', province: '黑龙江省' },
      { code: '330282', name: '慈溪市', city: '宁波市', province: '浙江省' },
    ],
  };
  const gdp = {
    a: { name: '长春朝阳区', name_clean: '长春朝阳区', city: '长春', county_code: '110105', gdp_yi: 900 },
    b: { name: '南通通州区', name_clean: '南通通州区', city: '南通', county_code: '110112', gdp_yi: 1800 },
    c: { name: '南山区', name_clean: '南山区', city: '鹤岗', county_code: '440305', gdp_yi: 90 },
    d: { name: String.fromCharCode(0x200b) + '慈溪市', name_clean: String.fromCharCode(0x200b) + '慈溪市', city: '宁波', county_code: '330282', gdp_yi: 2500 },
    e: { name: '朝阳区', name_clean: '朝阳区', city: '', county_code: null, gdp_yi: 1 },
  };
  const { byCode, diag } = resolveGdpCounties(gdp, admin);
  assert.equal(byCode['220104']?.gdp_yi, 900, '长春朝阳应落 220104');
  assert.equal(byCode['110105'], undefined, '不应错配到北京朝阳');
  assert.equal(byCode['320612']?.gdp_yi, 1800, '南通通州应落 320612');
  assert.equal(byCode['110112'], undefined);
  assert.equal(byCode['230404']?.gdp_yi, 90, '鹤岗南山应落 230404');
  assert.equal(byCode['440305'], undefined);
  assert.equal(byCode['330282']?.gdp_yi, 2500, '零宽字符县名应清洗');
  assert.ok(diag.codeFixed >= 3);
  assert.ok(diag.dropped >= 1, '同名且无城市上下文的记录应丢弃');
});

test('AQI 城市匹配：短名 / 全名 / 直辖市', () => {
  const keys = new Map([['北京', {}], ['三亚', {}], ['临夏回族自治州', {}], ['大兴安岭地区', {}]]);
  assert.equal(matchAqiCity('北京市', '北京市', keys), '北京');
  assert.equal(matchAqiCity('三亚市', '海南省', keys), '三亚');
  assert.equal(matchAqiCity('临夏回族自治州', '甘肃省', keys), '临夏回族自治州');
  assert.equal(matchAqiCity('大兴安岭地区', '黑龙江省', keys), '大兴安岭地区');
  assert.equal(matchAqiCity('三沙市', '海南省', keys), null);
});

test('六边形 → yield：主归属 + 多县 share', () => {
  const facts = {
    '110102': { yields: { gold: 12, food: 3, production: 12, environment: 7, composite: 9.2 } },
    '110105': { yields: { gold: 12, food: 3, production: 11, environment: 7, composite: 9.1 } },
  };
  const hexes = {
    '0,0': { county: '110102', share: 0.62, counties: [{ code: '110102', share: 0.62 }, { code: '110105', share: 0.38 }] },
    '1,0': { county: '999999', share: 1, counties: [] },
  };
  const { hexes: out, diag } = buildHexYields(hexes, facts);
  assert.equal(out['0,0'].county, '110102');
  assert.deepEqual(out['0,0'].yields, [12, 3, 12, 7]);
  assert.equal(out['0,0'].composite, 9.2);
  assert.deepEqual(out['0,0'].others, [['110105', 0.38]]);
  assert.equal(out['1,0'], undefined);
  assert.equal(diag.missingCounty, 1);
});

test('透镜色阶：所有透镜 0..1，缺数据 null', () => {
  const stats = {
    gdp: { p5: 20, p95: 800 }, pop: { p5: 2, p95: 90 },
    gdppc: { p5: 30000, p95: 72000 }, aqi: { p5: 28, p95: 122 },
  };
  const hex = { yields: [12, 3, 12, 7] };
  const county = {
    gdp_yi: 6038, pop_wan: 110, per_capita: 545833, aqi: 96,
    yields: { gold: 12, food: 3, production: 12, environment: 7, composite: 9.2 },
  };
  for (const id of ['gold', 'food', 'production', 'environment', 'composite', 'gdp', 'pop', 'gdppc', 'aqi']) {
    const t = lensValue(hex, county, id, stats);
    assert.ok(t != null && t >= 0 && t <= 1, `透镜 ${id} 色阶越界: ${t}`);
  }
  const noData = { gdp_yi: null, pop_wan: null, per_capita: null, aqi: null, yields: { composite: null } };
  assert.equal(lensValue(hex, noData, 'gdp', stats), null);
  assert.equal(lensValue(hex, noData, 'aqi', stats), null);
});

test('调色板与分位数', () => {
  assert.equal(rampColor([0x000000, 0xffffff], 0), 0x000000);
  assert.equal(rampColor([0x000000, 0xffffff], 1), 0xffffff);
  assert.equal(rampColor([0x000000, 0xffffff], 0.5), 0x808080);
  assert.equal(rampColor([0x000000], 0.7), 0x000000);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4, 5], 0), 1);
  assert.equal(quantile([1, 2, 3, 4, 5], 1), 5);
  assert.equal(quantile([], 0.5), null);
});
