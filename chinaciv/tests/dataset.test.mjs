// S2 数据集验收：真实数据是否真的落到了 tile / 县 / 透镜上
// 运行：node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ds = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/hex_yields.json'), 'utf8'));

test('数据集规模：2863 县 / 5193 有归属格', () => {
  assert.ok(Object.keys(ds.counties).length >= 2800, 'county facts 应覆盖全部出现过的县');
  assert.ok(Object.keys(ds.hexes).length >= 5000, 'hex 数据应覆盖全部有归属格');
  assert.equal(ds.meta.counties, Object.keys(ds.counties).length);
  assert.ok(ds.meta.stats.gdp.p5 < ds.meta.stats.gdp.p95);
  assert.ok(ds.meta.stats.pop.p5 < ds.meta.stats.pop.p95);
  assert.ok(ds.meta.stats.gdppc.p5 < ds.meta.stats.gdppc.p95);
});

test('北京西城：真实 GDP 与四大 yield（验收样例）', () => {
  const c = ds.counties['110102'];
  assert.ok(c, '西城区必须存在');
  assert.equal(c.name, '西城区');
  assert.equal(c.gdp_yi, 6038);
  assert.equal(c.gdp_source, 'supplement');
  assert.ok(c.pop_wan > 100 && c.pop_wan < 120);
  assert.ok(c.area_km2 > 45 && c.area_km2 < 55);
  assert.equal(c.yields.gold, 12);
  assert.equal(c.yields.production, 12);
  assert.equal(c.yields.composite, 9.2);
  assert.equal(c.aqi_city, '北京');
});

test('深圳南山：未主归属任何格，但应出现在多县格 share 里（可下钻）', () => {
  const c = ds.counties['440305'];
  assert.ok(c, '南山区应存在');
  assert.equal(c.gdp_yi, 10102.38);
  assert.equal(c.n_hexes, 0);
  assert.ok(c.share_hexes >= 1, '应参与至少一个多县格');
  const found = Object.entries(ds.hexes).find(([, h]) => (h.others || []).some(([code]) => code === '440305'));
  assert.ok(found, '应有一格把南山列入 others');
});

test('每个 hex 的 yield 合法、县码可解析', () => {
  let n = 0;
  for (const [key, h] of Object.entries(ds.hexes)) {
    assert.ok(/^-?\d+,-?\d+$/.test(key), 'hex key 格式');
    assert.ok(ds.counties[h.county], `hex ${key} 的县 ${h.county} 应有 facts`);
    assert.equal(h.yields.length, 4, `hex ${key} 应有 4 个 yield`);
    for (const v of h.yields) {
      assert.ok(Number.isInteger(v) && v >= 1 && v <= 12, `hex ${key} yield 越界: ${v}`);
    }
    assert.ok(h.composite >= 1 && h.composite <= 12);
    n++;
  }
  assert.ok(n >= 5000);
});

test('县级覆盖率与质量标记', () => {
  const all = Object.values(ds.counties);
  const withGdp = all.filter(c => c.gdp_yi != null).length;
  const withPop = all.filter(c => c.pop_wan != null).length;
  const withAqi = all.filter(c => c.aqi != null).length;
  assert.ok(withGdp / all.length > 0.85, `GDP 覆盖率应 >85%，实际 ${(withGdp / all.length * 100).toFixed(1)}%`);
  assert.ok(withPop / all.length > 0.9, `人口覆盖率应 >90%，实际 ${(withPop / all.length * 100).toFixed(1)}%`);
  assert.ok(withAqi / all.length > 0.9, `AQI 覆盖率应 >90%，实际 ${(withAqi / all.length * 100).toFixed(1)}%`);
  // 缺 GDP 的县必须有 fallback 标记，不允许静默 0
  for (const c of all) {
    if (c.gdp_yi == null) assert.equal(c.yields.quality.gold, 'fallback');
    for (const k of ['gold', 'food', 'production', 'environment']) {
      assert.ok(Number.isInteger(c.yields[k]) && c.yields[k] >= 1 && c.yields[k] <= 12);
    }
  }
});

test('GDP 源错配修正：北京朝阳/通州不得被同名外地记录占用', () => {
  const beijingChaoyang = ds.counties['110105'];
  const beijingTongzhou = ds.counties['110112'];
  assert.equal(beijingChaoyang.gdp_yi, 9230.1, '北京朝阳应来自补充源，而非长春朝阳');
  assert.equal(beijingChaoyang.gdp_source, 'supplement');
  assert.equal(beijingTongzhou.gdp_yi, 1508.1, '北京通州应来自补充源，而非南通通州');
  assert.equal(beijingTongzhou.gdp_source, 'supplement');
});

test('S3 强县补缺：356→165，头部强县全部有值且有 3 年趋势', () => {
  const all = Object.values(ds.counties);
  const noGdp = all.filter(c => c.gdp_yi == null);
  assert.ok(noGdp.length <= 170, `缺 GDP 县应 ≤170（S3 补 191），实际 ${noGdp.length}`);
  for (const code of ['330282', '330382', '430181', '370481', '441900', '442000', '460400']) {
    const c = ds.counties[code];
    assert.ok(c && c.gdp_yi > 0, `${c?.name || code} 应有 GDP`);
    assert.ok(c.gdp_source === 'supplement2', `${c.name} 应标注 supplement2 源`);
    assert.ok(c.gdp_history && Object.keys(c.gdp_history).length >= 2, `${c.name} 应有多年度趋势`);
  }
});

test('S3 奇观数据：wonders.json 落盘且规则可查证', () => {
  const w = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/wonders.json'), 'utf8'));
  assert.ok(w.meta.rules.grand && w.meta.rules.natural && w.meta.rules.academy, '评选规则应写入 meta.rules');
  assert.equal(w.meta.counts.scenic_5a, 358, '5A 应 358 条');
  assert.equal(w.meta.counts.universities, 147, '双一流应 147 所');
  assert.equal(w.meta.counts.world_heritage, 59, '世界遗产应 59 项');
  assert.ok(w.meta.counts.a5_mapped >= 350, `5A 挂县应 ≥350，实际 ${w.meta.counts.a5_mapped}`);
  assert.ok(w.meta.counts.uni_mapped >= 145, `双一流挂县应 ≥145，实际 ${w.meta.counts.uni_mapped}`);
  assert.ok(Object.keys(w.county_index).length >= 480, `奇观县索引应 ≥480 县`);
  // 海淀区：清华北大等双一流 + 颐和园世界遗产
  const hd = w.county_index['110108'];
  assert.ok(hd && hd.length >= 20, `海淀区奇观数应 ≥20，实际 ${hd?.length}`);
  assert.ok(hd.some(x => x.name === '北京大学') && hd.some(x => x.name === '清华大学'));
  // 自然奇观 top34 规则可验证
  assert.ok(w.selection.natural_top34.length === 34);
  assert.ok(w.selection.human_top50.length === 50);
});
