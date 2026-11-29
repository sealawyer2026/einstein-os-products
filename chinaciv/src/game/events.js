// ChinaCiv S4-PLUS P3 · 历史事件卡
// 事件池 20 条：分为增益/挑战/中性三类；每条带权重、条件（可选）与效果函数。
// 设计原则：与 PlayerState 纯逻辑层同风格 —— 效果只操作 PlayerState 已有字段，
// 不碰 DOM/Phaser；每次回合结束 rollEvents() 按「回合数 30% + 恒定探底 35%」概率抽 0~1 条。

export const EVENT_CARDS = [
  // ---------- 增益 ----------
  {
    id: 'silk-road', icon: '🐪', name: '丝路商队过境',
    kind: 'good', weight: 10,
    desc: '西域商队途经本县，集市三日不散，税赋大涨。',
    effects: { gold: 40, culture: 3 },
  },
  {
    id: 'harvest', icon: '🌾', name: '风调雨顺大丰收',
    kind: 'good', weight: 10,
    desc: '全年无灾，粮仓充盈，四邻来籴。',
    effects: { food: 18, popM: 0.02 },
  },
  {
    id: 'scholar-visit', icon: '📜', name: '大儒讲学',
    kind: 'good', weight: 8,
    desc: '知名学者在本县书院开讲，士子云集。',
    effects: { tech: 6, culture: 5 },
  },
  {
    id: 'festival', icon: '🏮', name: '庙会盛况',
    kind: 'good', weight: 8,
    desc: '传统庙会引来八方游客，文旅口碑上涨。',
    effects: { culture: 8, gold: 15 },
  },
  {
    id: 'imperial-canal', icon: '⚖️', name: '朝廷修渠拨款',
    kind: 'good', weight: 6,
    desc: '朝廷拨款兴修水利，县库入账一笔。',
    effects: { gold: 60 },
  },
  {
    id: 'trade-hub', icon: '🚢', name: '商埠地位确立',
    kind: 'good', weight: 5,
    desc: '本县被定为区域商贸枢纽，商人纷至沓来。',
    effects: { gold: 30, popM: 0.03, aqi: 2 },
  },
  {
    id: 'good-rain-aqi', icon: '🌧', name: '连日喜雨',
    kind: 'good', weight: 7,
    desc: '降雨洗刷尘埃，空气质量明显好转。',
    effects: { aqi: -12 },
  },

  // ---------- 挑战 ----------
  {
    id: 'flood', icon: '🌊', name: '夏季洪涝',
    kind: 'bad', weight: 8,
    desc: '河水漫过堤岸，农田被淹，需拨款救灾。',
    effects: { food: -14, gold: -35, popM: -0.01 },
  },
  {
    id: 'drought', icon: '☀️', name: '大旱三个月',
    kind: 'bad', weight: 8,
    desc: '河床见底，禾苗枯黄，粮价飞涨。',
    effects: { food: -20, aqi: 6 },
  },
  {
    id: 'smog', icon: '🏭', name: '重污染天气预警',
    kind: 'bad', weight: 9,
    desc: '静稳天气叠加工业排放，AQI 爆表上热搜。',
    effects: { aqi: 18, culture: -2 },
  },
  {
    id: 'epidemic', icon: '😷', name: '时疫流行',
    kind: 'bad', weight: 5,
    desc: '疫病流行，市面萧条，人口外流。',
    effects: { popM: -0.04, gold: -25 },
  },
  {
    id: 'factory-accident', icon: '🔥', name: '工厂安全事故',
    kind: 'bad', weight: 6,
    desc: '化工厂发生事故，舆情汹涌，被约谈整改。',
    effects: { gold: -45, aqi: 10, culture: -3 },
  },
  {
    id: 'tax-cut', icon: '📉', name: '朝廷减税令',
    kind: 'bad', weight: 6,
    desc: '朝廷减免赋税三年，县库收入锐减。',
    effects: { gold: -55 },
  },
  {
    id: 'locust', icon: '🦗', name: '蝗灾过境',
    kind: 'bad', weight: 4,
    desc: '蝗群遮天蔽日，秋粮减产三成。',
    effects: { food: -25 },
  },

  // ---------- 中性/机遇抉择（简化为随机结果） ----------
  {
    id: 'merchant-guild', icon: '🏪', name: '商会请愿',
    kind: 'neutral', weight: 7,
    desc: '商会请愿减租扩市：答应则金减人增，回绝则人心浮动。',
    effects: { gold: -10, popM: 0.03, tech: 2 },
  },
  {
    id: 'border-dispute', icon: '⚔️', name: '边界勘定',
    kind: 'neutral', weight: 4,
    desc: '与邻县边界勘定完成，获一块飞地。',
    effects: { gold: 20, popM: 0.02, aqi: 3 },
  },
  {
    id: 'royal-visit', icon: '👑', name: '钦差巡视',
    kind: 'neutral', weight: 5,
    desc: '钦差巡视本县，接待开销不小，但留下好印象。',
    effects: { gold: -20, culture: 6 },
  },
  {
    id: 'new-road', icon: '🛣', name: '官道改线',
    kind: 'neutral', weight: 5,
    desc: '官道改经本县，车马喧嚣，机遇与尘土同来。',
    effects: { gold: 25, aqi: 8, popM: 0.02 },
  },
  {
    id: 'granary-fire', icon: '🕯', name: '粮仓走水',
    kind: 'bad', weight: 4,
    desc: '夜间粮仓走水，损失部分存粮。',
    effects: { food: -12 },
  },
  {
    id: 'artist-colony', icon: '🎨', name: '文人雅集',
    kind: 'good', weight: 6,
    desc: '书画名家结庐本县，文脉兴盛。',
    effects: { culture: 10, tech: 2 },
  },
];

const ALL_WEIGHT = EVENT_CARDS.reduce((s, e) => s + e.weight, 0);

/** 加权随机抽 1 条事件（不含重复过滤 —— 事件允许复现，历史上就是这么反复发生的） */
export function rollEvent(rand = Math.random) {
  let t = rand() * ALL_WEIGHT;
  for (const e of EVENT_CARDS) {
    t -= e.weight;
    if (t <= 0) return e;
  }
  return EVENT_CARDS[EVENT_CARDS.length - 1];
}

/**
 * 回合结束触发事件：概率 = 0.30 + min(0.25, turn * 0.03)（越往后越多事之秋）
 * 返回 null（无事发生）或 { event, applied }
 */
export function maybeTriggerEvent(turn, rand = Math.random) {
  const p = Math.min(0.55, 0.3 + turn * 0.03);
  if (rand() > p) return null;
  const event = rollEvent(rand);
  return { event, applied: null }; // applied 由 PlayerState.applyEventEffects 填
}

/** 事件效果 → PlayerState 状态变化（返回 applied 明细供日志/UI展示） */
export function applyEventEffects(state, event) {
  const e = event.effects || {};
  const applied = {};
  if (e.gold) { state.gold = Math.max(0, state.gold + e.gold); applied.gold = e.gold; }
  if (e.food) { state.food = Math.max(0, state.food + e.food); applied.food = e.food; }
  if (e.tech) { state.tech += e.tech; applied.tech = e.tech; }
  if (e.culture) { state.culture = Math.max(0, state.culture + e.culture); applied.culture = e.culture; }
  if (e.popM) { state.popM = Math.max(0.01, +(state.popM + e.popM).toFixed(3)); applied.popM = e.popM; }
  if (e.aqi) {
    state.aqi = Math.round(Math.min(250, Math.max(8, state.aqi + e.aqi)));
    state.env = Math.max(0.05, Math.min(1, state.env + (-e.aqi) / 200));
    applied.aqi = e.aqi;
  }
  return applied;
}

/** 事件卡 UI 用摘要行 */
export function eventLine(event, applied) {
  const parts = [];
  if (applied?.gold) parts.push(`金币${applied.gold > 0 ? '+' : ''}${applied.gold}`);
  if (applied?.food) parts.push(`粮${applied.food > 0 ? '+' : ''}${applied.food}`);
  if (applied?.tech) parts.push(`科技+${applied.tech}`);
  if (applied?.culture) parts.push(`文化${applied.culture > 0 ? '+' : ''}${applied.culture}`);
  if (applied?.popM) parts.push(`人口${applied.popM > 0 ? '+' : ''}${(applied.popM * 1000).toFixed(0)}千`);
  if (applied?.aqi) parts.push(`AQI${applied.aqi > 0 ? '+' : ''}${applied.aqi}`);
  return parts.join(' · ') || '无事发生';
}
