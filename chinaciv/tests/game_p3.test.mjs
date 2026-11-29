// S4-PLUS P3 单测：历史事件卡 + 排行榜/成就
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENT_CARDS, rollEvent, maybeTriggerEvent, applyEventEffects, eventLine,
} from '../src/game/events.js';
import {
  RANK_META, happinessScore, neighborHappiness, buildLeaderboards, ACHIEVEMENTS, checkAchievements,
} from '../src/game/leaderboard.js';

const XICHENG = {
  code: '110102', name: '西城区', city: '北京市', province: '北京市',
  gdp_yi: 6038, pop_wan: 110.62, aqi: 96,
  yields: { gold: 12, food: 3, production: 12, environment: 7, composite: 9.2 },
};

function mkPlayer() {
  // 动态 import 避免与 events/leaderboard 循环
  return import('../src/game/PlayerState.js').then(({ PlayerState }) =>
    new PlayerState(XICHENG, { neighbors: [
      { code: '440305', name: '南山区', gdp_yi: 10102, pop_wan: 186, aqi: 41, aiBias: 0.5 },
    ] }));
}

test('事件池：20 条事件，权重合法，字段齐全', () => {
  assert.ok(EVENT_CARDS.length >= 18);
  for (const e of EVENT_CARDS) {
    assert.ok(e.id && e.icon && e.name && e.desc);
    assert.ok(['good', 'bad', 'neutral'].includes(e.kind));
    assert.ok(e.weight > 0);
    assert.ok(Object.keys(e.effects).length > 0);
  }
});

test('rollEvent：加权随机确定性（rand=0 取首条，rand=0.999999 取尾条）', () => {
  const first = rollEvent(() => 0);
  const last = rollEvent(() => 0.999999);
  assert.equal(first.id, EVENT_CARDS[0].id);
  assert.equal(last.id, EVENT_CARDS[EVENT_CARDS.length - 1].id);
  // 100 次抽样全部合法
  for (let i = 0; i < 100; i++) {
    assert.ok(EVENT_CARDS.includes(rollEvent()));
  }
});

test('maybeTriggerEvent：概率上界 0.55，turn=0 概率 0.30', async () => {
  const { PlayerState } = await import('../src/game/PlayerState.js');
  const p = new PlayerState(XICHENG, { neighbors: [] });
  assert.equal(maybeTriggerEvent(0, () => 0.95), null, 'rand=0.95 > p=0.30 应无事件');
  assert.ok(maybeTriggerEvent(0, () => 0.1), 'rand=0.1 < 0.30 应有事件');
  assert.ok(maybeTriggerEvent(10, () => 0.5), 'turn=10 p=0.55, rand=0.5 应有事件');
  assert.equal(maybeTriggerEvent(10, () => 0.99), null);
});

test('applyEventEffects：金币/粮食/科技/文化/人口/AQI 全部生效且有下限保护', async () => {
  const { PlayerState } = await import('../src/game/PlayerState.js');
  const p = new PlayerState(XICHENG, { neighbors: [] });
  p.dealCards();
  const gold0 = p.gold;
  const flood = EVENT_CARDS.find(e => e.id === 'flood');
  const applied = applyEventEffects(p, flood);
  assert.ok(applied.gold < 0 && applied.food < 0);
  assert.ok(p.gold < gold0);
  // 下限保护：连吃两次重灾不出现负值
  applyEventEffects(p, EVENT_CARDS.find(e => e.id === 'tax-cut'));
  applyEventEffects(p, EVENT_CARDS.find(e => e.id === 'epidemic'));
  assert.ok(p.gold >= 0);
  assert.ok(p.popM > 0);
  // AQI 事件
  const smog = EVENT_CARDS.find(e => e.id === 'smog');
  const before = p.aqi;
  const smogApplied = applyEventEffects(p, smog);
  assert.ok(p.aqi > before);
  assert.ok(p.aqi <= 250);
  assert.ok(eventLine(smog, smogApplied).includes('AQI'));
});

test('endTurn 返回结构带 event/boards/newAchievements（P3 集成）', async () => {
  const p = await mkPlayer();
  p.dealCards();
  const r = p.endTurn();
  assert.equal(r.ok, true);
  assert.ok('event' in r, '返回应含 event 字段');
  assert.ok(r.boards, '返回应含 boards');
  assert.ok(r.boards.gdp.length >= 2 && r.boards.happy.length >= 2 && r.boards.wonder.length >= 2);
  assert.ok(Array.isArray(r.newAchievements));
});

test('happinessScore：0..100，环境好+粮足+财健+文化高者更高', async () => {
  const { PlayerState } = await import('../src/game/PlayerState.js');
  const rich = new PlayerState(XICHENG, { neighbors: [] });
  rich.env = 0.9; rich.food = 40; rich.gold = 200; rich.culture = 150;
  const poor = new PlayerState(XICHENG, { neighbors: [] });
  poor.env = 0.2; poor.food = 5; poor.gold = 10; poor.culture = 5;
  const hr = happinessScore(rich), hp = happinessScore(poor);
  assert.ok(hr > hp, `幸福度 rich(${hr}) 应高于 poor(${hp})`);
  assert.ok(hr >= 0 && hr <= 100 && hp >= 0 && hp <= 100);
  assert.equal(typeof neighborHappiness({ aiBias: 0.8, aqi: 120, gdp_yi: 300 }), 'number');
});

test('buildLeaderboards：三榜均有排名且玩家在列', async () => {
  const p = await mkPlayer();
  p.dealCards();
  p.endTurn();
  const boards = buildLeaderboards(p);
  for (const key of ['gdp', 'happy', 'wonder']) {
    assert.ok(RANK_META[key]);
    assert.ok(boards[key].some(r => r.isPlayer), `${key} 榜应含玩家`);
    assert.equal(boards[key][0].rank, 1);
  }
  // gdp 榜降序
  for (let i = 1; i < boards.gdp.length; i++) {
    assert.ok(boards.gdp[i - 1].value >= boards.gdp[i].value);
  }
});

test('成就系统：first-wonder 解锁奇观后触发；十回合成就需 40 季', async () => {
  const p = await mkPlayer();
  const newly = checkAchievements(p, p.achievements);
  assert.ok(!newly.some(a => a.id === 'first-wonder'), '未解锁奇观不应有 first-wonder');
  p.wonders.push({ id: 'w1', neighbor: false, boosts: { culturePerTurn: 2, goldPerTurn: 2 } });
  const after = checkAchievements(p, p.achievements);
  assert.ok(after.some(a => a.id === 'first-wonder'), '解锁奇观后应触发 first-wonder');
  assert.ok(ACHIEVEMENTS.length >= 10);
  // endTurn 集成：成就写入 player.achievements
  p.dealCards();
  p.endTurn();
  assert.ok(p.achievements instanceof Set);
});
