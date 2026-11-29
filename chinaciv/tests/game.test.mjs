// S4-PLUS P1+P2 游戏核心规则单测（node --test）
// 覆盖：初始资源映射 / 决策卡 / 回合结算 / 邻县 AI / 奇观解锁 / 单位招募
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PlayerState, DECISION_CARDS, UNITS, WONDER_KIND_RANK,
  initialResourcesFor, seasonOf, aiEvolveNeighbor, aiStyleName, neighborCodesOf,
} from '../src/game/PlayerState.js';

// ---- 真实数据形状的最小县对象（对齐 hex_yields.counties 条目） ----
const XICHENG = {
  code: '110102', name: '西城区', city: '北京市', province: '北京市',
  gdp_yi: 6038, pop_wan: 110.62, aqi: 96,
  yields: { gold: 12, food: 3, production: 12, environment: 7, composite: 9.2 },
};
const NANS = { code: '440305', name: '南山区', gdp_yi: 10102.38, pop_wan: 186.97, aqi: 41,
  yields: { gold: 12, food: 3, production: 9, environment: 11, composite: 9.25 } };
const CIXI = { code: '330282', name: '慈溪市', gdp_yi: 3013.87, pop_wan: 182.95, aqi: 43,
  yields: { gold: 11, food: 5, production: 10, environment: 10, composite: 9.35 } };

function mkPlayer(county = XICHENG, neighbors = [NANS, CIXI]) {
  return new PlayerState(county, {
    neighbors: neighbors.map(n => ({ ...n, aiBias: 0.5 })),
  });
}

test('initialResourcesFor: 真实县情 → 初始资源映射', () => {
  const r = initialResourcesFor(XICHENG);
  assert.equal(r.gold, Math.round(6038 * 0.06));
  assert.equal(r.popM, 1.11);
  assert.equal(r.aqi, 96);
  assert.ok(r.food > 0 && r.tech > 0);
  assert.equal(r.culture, 0);
});

test('seasonOf: 回合 → 年份季节', () => {
  assert.deepEqual(seasonOf(0), { year: 2025, quarter: 1, label: '2025 年 Q1 · 春' });
  assert.equal(seasonOf(5).year, 2026);
  assert.equal(seasonOf(5).label, '2026 年 Q2 · 夏');
});

test('PlayerState 构造：主城 + 邻县', () => {
  const p = mkPlayer();
  assert.equal(p.countyCode, '110102');
  assert.equal(p.neighbors.length, 2);
  assert.equal(p.turn, 0);
  assert.ok(p.gold >= 50);
});

test('决策卡：发牌 4 张 / 选卡上限 2 / 金币不足拒绝', () => {
  const p = mkPlayer();
  const hand = p.dealCards();
  assert.equal(hand.length, 4);
  assert.ok(hand.every(c => DECISION_CARDS.some(x => x.id === c.id)));

  assert.equal(p.toggleCard(hand[0].id).ok, true);
  assert.equal(p.toggleCard(hand[1].id).ok, true);
  const third = p.toggleCard(hand[2].id);
  assert.equal(third.ok, false);
  assert.equal(third.reason, 'max-2');

  // 金币不足场景
  p.gold = 1;
  p.selectedCards = [];
  const r = p.toggleCard(hand[2].id);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-gold');
});

test('回合结算：决策生效 + 产出 + 邻县演化 + 排行', () => {
  const p = mkPlayer();
  p.dealCards();
  // 稳定性：若发牌没抽到产业卡，重发直到有（发牌本身已单独测试过）
  for (let i = 0; i < 30 && !p.pendingCards.find(c => c.id === 'industry'); i++) p.dealCards();
  assert.ok(p.pendingCards.find(c => c.id === 'industry'), '30 次重发必有产业卡');
  const gdp0 = p.gdpYi;
  const gold0 = p.gold;
  p.toggleCard('industry'); // +GDP +AQI
  const res = p.endTurn();
  assert.equal(res.ok, true);
  assert.equal(p.turn, 1);
  assert.ok(p.gdpYi > gdp0, '产业投资后 GDP 应上升');
  // AQI：决策 +6，自然回归 -2（96→102→100）→ 净恶化；确定性断言
  assert.equal(p.aqi, 100, '产业投资后 AQI 应为 96+6-2=100');
  assert.ok(p.gold < gold0, '决策消耗金币');
  assert.ok(res.yields.gold > 0);
  assert.equal(res.ai.length, 2);
  assert.ok(res.ranking.length === 3 && res.ranking[0].gdp >= res.ranking[1].gdp);
  assert.ok(p.history.length === 1);
  assert.ok(p.pendingCards.length === 4, '结算后自动发下一回合的牌');
});

test('邻县 AI：按权重演化且范围合理', () => {
  const hot = aiEvolveNeighbor({ gdp_yi: 100, pop_wan: 50, aqi: 60, aiBias: 0.9 });
  assert.equal(hot.applied.gdp, +(100 * (1 + hot.gdpRate)).toFixed(2));
  assert.ok(hot.gdpRate > 0.02 - 1e-9);
  const green = aiEvolveNeighbor({ gdp_yi: 100, pop_wan: 50, aqi: 60, aiBias: 0.1 });
  assert.ok(green.aqiDelta <= 0);
  assert.equal(aiStyleName(0.9), '激进工业');
  assert.equal(aiStyleName(0.5), '均衡发展');
  assert.equal(aiStyleName(0.3), '生态优先');
  assert.equal(aiStyleName(0.1), '慢稳农业');
});

test('奇观解锁：文化门槛 / 金币门槛 / 解锁后加成生效', () => {
  const p = mkPlayer();
  p.dealCards();
  const w = { id: 'w1', name: '测试奇观', kind: 'world-heritage', icon: '⭐', rank: 6,
    ownerCode: '110102', neighbor: false, cultureCost: 152, goldCost: 350,
    boosts: { culturePerTurn: 10, goldPerTurn: 6 }, label: '世界遗产' };
  // 文化/金币都不够
  assert.equal(p.unlockWonder(w).ok, false);
  p.culture = 200;
  p.gold = 100;
  assert.equal(p.unlockWonder(w).reason, 'need-gold');
  p.gold = 500;
  const r = p.unlockWonder(w);
  assert.equal(r.ok, true);
  assert.equal(p.wonders.length, 1);
  assert.equal(p.culture, 200 - 152);
  assert.equal(p.gold, 500 - 350);
  // 再解锁同一个 → 拒绝
  assert.equal(p.unlockWonder(w).reason, 'already');
  // 产出应带上奇观加成
  const inc = p.collectYields();
  assert.ok(inc.culture >= 10);
  assert.ok(inc.gold >= 6);
});

test('单位招募：人口/金币门槛 + 上限 5 + 效果结算', () => {
  const p = mkPlayer();
  p.dealCards();
  const merchant = UNITS[0];
  p.gold = 500;
  const r = p.recruitUnit(merchant);
  assert.equal(r.ok, true);
  assert.ok(p.popM < 1.11, '招募消耗人口');
  assert.equal(p.units.length, 1);
  // 上限
  p.gold = 5000;
  for (let i = 0; i < 5; i++) p.recruitUnit(merchant);
  assert.equal(p.units.filter(u => u.id === 'merchant').length, 5);
  assert.equal(p.recruitUnit(merchant).reason, 'max-units');
  // 效果
  const inc = p.collectYields();
  assert.ok(inc.gold >= 8);
});

test('buildUnlockableWonders：从真实 wonders 数据构建解锁列表', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const wonders = JSON.parse(fs.readFileSync(path.join(root, 'data/wonders.json'), 'utf8'));
  const { buildWonderIndex } = await import('../src/wonders.js');
  const idx = buildWonderIndex(wonders);
  const { buildUnlockableWonders } = await import('../src/game/PlayerState.js');
  const list = buildUnlockableWonders(wonders, idx, '110102');
  assert.ok(list.length > 400, '应有 400+ 可解锁奇观');
  assert.ok(list.every(w => w.cultureCost > 0 && w.goldCost > 0));
  // 已按成本排序
  for (let i = 1; i < list.length; i++) {
    assert.ok(list[i - 1].cultureCost <= list[i].cultureCost);
  }
  // 本县奇观应在列
  assert.ok(list.some(w => !w.neighbor && w.ownerCode === '110102'));
});

test('neighborCodesOf：六方向邻格县去重', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const ds = JSON.parse(fs.readFileSync(path.join(root, 'data/hex_yields.json'), 'utf8'));
  const hexes = ds.hexes, counties = ds.counties;
  // 用 counties 构建 countyBest（与 HexMapScene 同规则）
  const countyBest = new Map();
  for (const [key, d] of Object.entries(hexes)) {
    const cur = countyBest.get(d.county);
    if (!cur || (d.share ?? 0) > (cur.share ?? 0)) countyBest.set(d.county, { key, q: +key.split(',')[0], r: +key.split(',')[1], share: d.share ?? 1 });
  }
  const nb = neighborCodesOf('110102', hexes, countyBest);
  assert.ok(nb.length >= 1 && nb.length <= 6, '西城邻县 1~6 个');
  assert.ok(!nb.includes('110102'));
  assert.ok(nb.every(c => counties[c]));
});

test('完整 8 回合模拟：无异常 + 数值健康', () => {
  const p = mkPlayer();
  p.dealCards();
  for (let t = 0; t < 8; t++) {
    // 简单策略：买得起就全选（含产业/农业等，模拟真实玩法）
    p.selectedCards = [];
    for (const c of p.pendingCards || []) {
      if (p.selectedCards.length < 2 && p.cardCost(c) <= p.gold) p.selectedCards.push(c.id);
    }
    const r = p.endTurn();
    assert.equal(r.ok, true);
    assert.ok(Number.isFinite(p.gdpYi) && p.gdpYi > 0);
    assert.ok(Number.isFinite(p.gold));
    assert.ok(p.aqi >= 8 && p.aqi <= 250);
    assert.ok(p.food >= 0, '粮食不为负');
  }
  assert.equal(p.turn, 8);
  assert.equal(p.history.length, 8);
  const snap = p.snapshot();
  assert.equal(snap.turn, 8);
  assert.ok(snap.ranking.length === 3);
});
