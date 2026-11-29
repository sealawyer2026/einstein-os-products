// ChinaCiv S4-PLUS · P1+P2 游戏核心层
// 设计原则（对齐 src/yields.js）：
//   1) 纯逻辑：不碰 Phaser、不碰 DOM —— 浏览器 / node --test 共用同一套规则
//   2) 真实数据驱动：起点县全部来自 data/hex_yields.json 的真实 GDP/人口/AQI
//   3) 数值可解释：每个决策写明成本/效果/副作用，产出公式全部纯函数
//
// 核心循环（回合制，1 回合 = 1 季度）：
//   选主城 → 每回合出 4 张决策卡 → 结算产出 → 邻县 AI 演化 → 指标变化反馈
// 资源四维：金币=GDP（万亿亿 → 亿）、粮食=农业代理、科技=高校/创新、文化=奇观
// 变现钩子预留：rewardedAd() / interstitialAd() 由平台层注入（IAA 接入点已留）

import { maybeTriggerEvent, applyEventEffects, eventLine } from './events.js';
import { buildLeaderboards, checkAchievements, happinessScore as happinessOf, ACHIEVEMENTS } from './leaderboard.js';

// ---------- 小工具 ----------
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const rnd = () => Math.random();
function pick(arr) { return arr[Math.floor(rnd() * arr.length)]; }

/** 县级真实指标 → 游戏初始资源（现金/粮食/科技/文化 + 人口百万） */
export function initialResourcesFor(county) {
  const y = county.yields || {};
  const gdp = isNum(county.gdp_yi) ? county.gdp_yi : 30; // 亿元
  const popWan = isNum(county.pop_wan) ? county.pop_wan : 20;
  const aqi = isNum(county.aqi) ? county.aqi : 60;
  const env = isNum(y.environment) ? y.environment : 6;
  return {
    gold: Math.max(50, Math.round(gdp * 0.06)),          // 可支配财政 ≈ GDP 6%
    food: 20 + (isNum(y.food) ? y.food * 4 : 12),        // 粮食储备
    tech: 10 + (isNum(y.production) ? y.production * 3 : 9),
    culture: 0,                                           // 文化需靠奇观积累
    popM: +(popWan / 100).toFixed(2),                     // 人口（百万）
    aqi,                                                  // 环境底数（真实 AQI）
    env: clamp(env / 12, 0.05, 1),                        // 环境 0..1（AQI 反序归一）
  };
}

/** 回合 → 年份/季节（S4 起点 2025Q1） */
export function seasonOf(turn) {
  const year = 2025 + Math.floor(turn / 4);
  const q = (turn % 4) + 1;
  const name = ['春', '夏', '秋', '冬'][q - 1];
  return { year, quarter: q, label: `${year} 年 Q${q} · ${name}` };
}

// ---------- 决策卡（每回合 4 选 X） ----------
// cost：金币消耗；effects：基础效果；side：环境/粮食副作用（正=回复）
// 卡面数字会随县城规模轻微缩放（scaleWith = 'gdp'|'pop'），保证大县小县都有决策意义
export const DECISION_CARDS = [
  {
    id: 'industry', icon: '🏭', name: '产业投资',
    desc: '引入制造项目，GDP 与就业上涨，但 AQI 恶化',
    cost: 60, scaleWith: 'pop',
    effects: { goldPct: 0.055, tech: 2, aqiDelta: 6 },
    flavor: '「县委大院门口又排起招商车队。」',
  },
  {
    id: 'eco', icon: '🌱', name: '环保治理',
    desc: '关停高污染产线，GDP 微降、AQI 显著改善',
    cost: 45, scaleWith: 'pop',
    effects: { goldPct: -0.012, aqiDelta: -9, food: 4 },
  },
  {
    id: 'infra', icon: '🏗', name: '基础设施建设',
    desc: '修路建网，吸引人口流入，抬高人口容量',
    cost: 70, scaleWith: 'pop',
    effects: { popM: 0.04, goldPct: 0.012, aqiDelta: 2 },
  },
  {
    id: 'education', icon: '🎓', name: '教育投入',
    desc: '扩建学校实验室，长期抬升科技与生产力',
    cost: 50, scaleWith: 'pop',
    effects: { tech: 5, culture: 6, goldPct: -0.004 },
  },
  {
    id: 'agri', icon: '🌾', name: '农业现代化',
    desc: '高标准农田 + 冷链物流，粮食产量提升',
    cost: 40, scaleWith: 'pop',
    effects: { food: 10, popM: 0.01 },
  },
  {
    id: 'tourism', icon: '🎡', name: '文旅推广',
    desc: '把奇观和非遗做成文旅线路，文化收入上涨',
    cost: 55, scaleWith: 'pop',
    effects: { culture: 12, goldPct: 0.02, aqiDelta: 1 },
  },
];

// ---------- 招募单位（P2-3） ----------
export const UNITS = [
  {
    id: 'merchant', icon: '🧑‍💼', name: '商人',
    desc: '组建贸易商队，每回合 +贸易金币',
    popCost: 0.05, goldCost: 40, effect: { goldPerTurn: 8 },
  },
  {
    id: 'scholar', icon: '🧑‍🏫', name: '学者',
    desc: '入驻研究院，每回合 +科技',
    popCost: 0.04, goldCost: 35, effect: { techPerTurn: 3 },
  },
  {
    id: 'worker', icon: '🧑‍🔧', name: '工人',
    desc: '基建工程队，缩短建造/奇观解锁耗时',
    popCost: 0.06, goldCost: 30, effect: { buildSpeed: 0.15 },
  },
];

// ---------- 奇观解锁（P2-2） ----------
// 奇观数据来自 data/wonders.json（county_index：县码 → [{id,kind,grade,name}]）
// 解锁条件：文化值门槛（按奇观档位 KIND_RANK 提高所需文化）
export const WONDER_KIND_RANK = {
  'world-heritage': 6, academy: 5, religious: 5,
  natural: 4, human: 3, red: 3, modern: 3, scenic: 2, university: 5,
};

/** 奇观数据 → 游戏可解锁条目（成本/加成） */
export function buildUnlockableWonders(wondersData, wonderIdx, countyCode) {
  const out = [];
  const own = wonderIdx.get(countyCode);
  if (own) {
    for (const w of own.list) out.push(wonderToUnlockable(w, countyCode, false));
  }
  for (const [code, w] of wonderIdx) {
    if (code === countyCode) continue;
    for (const x of w.list) out.push(wonderToUnlockable(x, code, true));
  }
  // 本县奇观前置：至少解锁 2 个本县奇观后，邻县奇观才进入可解锁池（奇观争夺张力）
  const ownCount = out.filter(w => !w.neighbor).length;
  if (ownCount >= 2) {
    let skipped = 0;
    for (const w of out) {
      if (w.neighbor && skipped < 2) { w.lockedByNeighborRule = true; skipped++; }
    }
  }
  out.sort((a, b) => a.cultureCost - b.cultureCost);
  return out;
}

function wonderToUnlockable(w, ownerCode, neighbor) {
  const rank = WONDER_KIND_RANK[w.kind] ?? 2;
  // 首个奇观是「开局体验」：成本大幅降低，让玩家在前几回合就能解锁第一个奇观
  const cultureCost = Math.round((20 + rank * 22) * (rank <= 3 ? 0.3 : 0.75));
  const goldCost = Math.round((80 + rank * 45) * (rank <= 3 ? 0.35 : 0.8));
  const boost = wonderBoost(w, rank);
  return {
    id: w.id, name: w.name, kind: w.kind, icon: w.icon || '⭐', rank,
    ownerCode, neighbor,
    cultureCost, goldCost,
    boosts: boost,
    label: w.label || w.grade || '奇观',
    basis: w.basis || '',
  };
}

function wonderBoost(w, rank) {
  const kind = w.kind;
  if (kind === 'academy' || kind === 'university') {
    return { techPerTurn: 2 + rank, culturePerTurn: 2 };
  }
  if (kind === 'world-heritage') {
    return { culturePerTurn: 4 + rank, goldPerTurn: 6 };
  }
  if (kind === 'religious') return { culturePerTurn: 3, envBonus: 0.02 };
  if (kind === 'natural') return { culturePerTurn: 3, envBonus: 0.03 };
  if (kind === 'human' || kind === 'red') return { culturePerTurn: 2, goldPerTurn: 3 };
  if (kind === 'modern') return { goldPerTurn: 5, prodBonus: 0.04 };
  return { culturePerTurn: 2, goldPerTurn: 2 }; // scenic 兜底
}

// ---------- 邻县 AI ----------
// 找 6 方向邻格上的县（去重、排除自己）
export function neighborCodesOf(countyCode, hexData, countyBest) {
  const origin = countyBest.get(countyCode);
  if (!origin) return [];
  const seen = new Set();
  const out = [];
  for (const key of NEIGHBOR_KEYS(origin.q, origin.r)) {
    const d = hexData[key];
    const code = d?.county;
    if (!code || code === countyCode || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function NEIGHBOR_KEYS(q, r) {
  return [
    `${q + 1},${r}`, `${q + 1},${r - 1}`, `${q},${r - 1}`,
    `${q - 1},${r}`, `${q - 1},${r + 1}`, `${q},${r + 1}`,
  ];
}

/** 邻县 AI：按产业强度加权随机演化 GDP/AQI/人口（简单权重即可，符合任务要求） */
export function aiEvolveNeighbor(state) {
  const bias = state.aiBias ?? rnd(); // 0..1 产业冲动
  const gdpRate = 0.004 + bias * 0.02;            // 季度 0.4%~2.4%
  const aqiDelta = bias > 0.55 ? rnd() * 3 : -rnd() * 2; // 冲动型县污染上升
  const popRate = 0.001 + bias * 0.006;
  return {
    gdpRate, aqiDelta, popRate,
    applied: {
      gdp: +(state.gdp_yi * (1 + gdpRate)).toFixed(2),
      aqi: Math.round(clamp(state.aqi + aqiDelta, 8, 250)),
      pop_wan: +(state.pop_wan * (1 + popRate)).toFixed(2),
    },
  };
}

/** 邻县 AI 的牌风标签（UI 显示用） */
export function aiStyleName(bias) {
  if (bias >= 0.72) return '激进工业';
  if (bias >= 0.45) return '均衡发展';
  if (bias >= 0.22) return '生态优先';
  return '慢稳农业';
}

// ---------- 主状态类 ----------
let STATE_SEQ = 0;

export class PlayerState {
  /**
   * @param county 主城县对象（hex_yields.counties[code]）
   * @param opts { neighbors: [{code, name, gdp_yi, pop_wan, aqi, aiBias}] }
   */
  constructor(county, opts = {}) {
    if (!county) throw new Error('PlayerState 需要一个主城县');
    this.id = ++STATE_SEQ;
    this.countyCode = county.code;
    this.countyName = county.name;
    this.province = county.province || '';
    this.city = county.city || '';

    const fact = initialResourcesFor(county);
    // 真实面（用于展示「真实县情」）：gdp_yi 亿元 / pop_wan 万人 / aqi
    this.gdpYi = isNum(county.gdp_yi) ? county.gdp_yi : 30;
    this.popWan = isNum(county.pop_wan) ? county.pop_wan : 20;
    this.aqi = fact.aqi;
    this.env = fact.env;

    // 游戏资源
    this.gold = fact.gold;
    this.food = fact.food;
    this.tech = fact.tech;
    this.culture = fact.culture;
    this.popM = fact.popM;

    this.turn = 0;                // 0 = 开局未行动
    this.history = [];            // 每回合快照（图表面板用）
    this.log = [];                // 事件日志（最近 60 条）
    this.pendingCards = null;     // 本回合待选决策卡
    this.selectedCards = [];
    this.wonders = [];            // 已解锁 {id,name,icon,kind,boosts}
    this.units = [];              // 已招募 {id,icon,name,effect}
    this.achievements = new Set(opts.unlockedAchievements || []); // P3 成就
    this.allAchievements = ACHIEVEMENTS;                          // P3 全成就目录（UI 渲染用）
    this.neighbors = (opts.neighbors || []).map(n => this.initNeighbor(n));
    this.gameOver = false;
    this.victory = null;
  }

  initNeighbor(n) {
    return {
      code: n.code,
      name: n.name,
      gdp_yi: isNum(n.gdp_yi) ? n.gdp_yi : 40,
      pop_wan: isNum(n.pop_wan) ? n.pop_wan : 25,
      aqi: isNum(n.aqi) ? n.aqi : 60,
      aiBias: isNum(n.aiBias) ? n.aiBias : rnd(),
    };
  }

  get season() { return seasonOf(this.turn); }

  addLog(icon, text) {
    this.log.unshift({ icon, text, turn: this.turn, season: this.season.label });
    if (this.log.length > 60) this.log.length = 60;
  }

  /** 是否可以结束回合（至少选 1 张卡，也可以 0 张跳过） */
  get canEndTurn() { return this.selectedCards.length > 0 || this.pendingCards != null; }

  // ---------------- 决策卡 ----------------
  dealCards() {
    const pool = [...DECISION_CARDS];
    const picked = [];
    while (picked.length < 4 && pool.length) {
      picked.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    }
    this.pendingCards = picked;
    this.selectedCards = [];
    return picked;
  }

  /** 选中/取消一张卡（UI 直接调用；上限 2 张） */
  toggleCard(cardId) {
    if (!this.pendingCards) return { ok: false, reason: 'no-pending' };
    const i = this.selectedCards.indexOf(cardId);
    if (i >= 0) {
      this.selectedCards.splice(i, 1);
      return { ok: true, selected: this.selectedCards };
    }
    if (this.selectedCards.length >= 2) return { ok: false, reason: 'max-2' };
    const card = this.pendingCards.find(c => c.id === cardId);
    if (!card) return { ok: false, reason: 'not-in-hand' };
    const cost = this.cardCost(card);
    if (cost > this.gold) return { ok: false, reason: 'no-gold', need: cost, have: this.gold };
    this.selectedCards.push(cardId);
    return { ok: true, selected: this.selectedCards };
  }

  /** 卡面金币成本随县城规模缩放：大县贵、小县便宜，保持决策张力 */
  cardCost(card) {
    const scale = card.scaleWith === 'pop' ? Math.max(0.55, Math.min(2.2, this.popM / 1.2)) : 1;
    return Math.round(card.cost * scale);
  }

  // ---------------- 回合结算 ----------------
  endTurn() {
    if (this.gameOver) return { ok: false, reason: 'game-over' };
    const applied = [];

    // 1) 决策卡效果
    for (const id of this.selectedCards) {
      const card = this.pendingCards?.find(c => c.id === id);
      if (!card) continue;
      const cost = this.cardCost(card);
      if (cost > this.gold) continue; // 保险：金不够就不生效
      this.gold -= cost;
      this.applyCardEffects(card);
      applied.push({ cardId: id, cost });
    }

    // 2) 资源产出（P2-1）：主城 hex 六维产量 → 每回合金币/粮食/科技/文化
    const inc = this.collectYields();
    this.gold += inc.gold;
    this.food += inc.food;
    this.tech += inc.tech;
    this.culture += inc.culture;

    // 3) 人口与经济自然演化 + AQI 向真实趋势回归
    this.naturalGrowth();

    // 4) 邻县 AI 演化
    const aiReports = [];
    for (const nb of this.neighbors) {
      const r = aiEvolveNeighbor(nb);
      nb.gdp_yi = r.applied.gdp;
      nb.aqi = r.applied.aqi;
      nb.pop_wan = r.applied.pop_wan;
      aiReports.push({ code: nb.code, name: nb.name, style: aiStyleName(nb.aiBias), delta: r.applied });
    }

    // 4.5) 历史事件卡（P3）：越往后越是多事之秋
    const triggered = maybeTriggerEvent(this.turn);
    let eventReport = null;
    if (triggered) {
      const appliedEv = applyEventEffects(this, triggered.event);
      eventReport = { id: triggered.event.id, icon: triggered.event.icon, name: triggered.event.name,
        kind: triggered.event.kind, desc: triggered.event.desc, line: eventLine(triggered.event, appliedEv) };
      this.addLog(triggered.event.icon, `历史事件「${triggered.event.name}」：${eventLine(triggered.event, appliedEv)}`);
    }

    // 5) 排行（GDP 榜：玩家 + 邻县）
    const ranking = this.buildRanking();

    // 6) 快照 + 回合推进
    this.turn += 1;
    this.history.push({
      turn: this.turn, season: this.season.label,
      gold: Math.round(this.gold), gdp: +this.gdpYi.toFixed(1),
      tech: Math.round(this.tech), culture: Math.round(this.culture),
      aqi: Math.round(this.aqi), popM: +this.popM.toFixed(2),
    });
    if (this.history.length > 80) this.history.length = 80;

    this.pendingCards = null;
    this.selectedCards = [];
    this.dealCards(); // 下一回合发牌

    this.addLog('📋', `第 ${this.turn} 回合结算：GDP ${this.fmtGdp()}，金币 +${inc.gold}，文化 +${inc.culture}`);
    for (const r of aiReports) {
      this.addLog('🤖', `邻县 ${r.name}（${r.style}）：GDP ${r.delta.gdp} 亿 · AQI ${r.delta.aqi}`);
    }
    // P3 成就检查
    const newly = checkAchievements(this, this.achievements);
    for (const a of newly) {
      this.achievements.add(a.id);
      this.addLog(a.icon, `成就解锁「${a.name}」：${a.desc}`);
    }
    this.checkVictory();

    return { ok: true, turn: this.turn, applied, yields: inc, ai: aiReports, ranking,
      event: eventReport, newAchievements: newly,
      boards: buildLeaderboards(this), happiness: this.happiness };
  }

  /** P3 幸福度（见 leaderboard.js 权重） */
  get happiness() { return this._happinessOf ? this._happinessOf(this) : happinessOf(this); }

  applyCardEffects(card) {
    const e = card.effects || {};
    if (e.goldPct) this.gdpYi = +(this.gdpYi * (1 + e.goldPct)).toFixed(2);
    if (e.tech) this.tech += e.tech;
    if (e.culture) this.culture += e.culture;
    if (e.food) this.food += e.food;
    if (e.popM) this.popM = +(this.popM + e.popM).toFixed(3);
    if (e.aqiDelta) this.aqi = Math.round(clamp(this.aqi + e.aqiDelta, 8, 250));
    if (e.aqiDelta) this.env = clamp(this.env + (-e.aqiDelta) / 200, 0.05, 1);
  }

  /** P2-1 资源产出：真实 hex yields + 奇观 + 单位加成 */
  collectYields() {
    const y = this.baseYields || {};
    const gold = 6 + (y.gold ?? 5) * 1.1;               // 真实 GDP 档位驱动
    const food = 3 + (y.food ?? 3) * 0.9;
    const tech = 1 + (y.production ?? 5) * 0.5;
    const culture = 1 + (y.environment ?? 6) * 0.4;
    const base = { gold, food, tech, culture };

    // 奇观加成
    let bGold = 0, bTech = 0, bCulture = 0, bEnv = 0, bProd = 0;
    for (const w of this.wonders) {
      bGold += w.boosts.goldPerTurn || 0;
      bTech += w.boosts.techPerTurn || 0;
      bCulture += w.boosts.culturePerTurn || 0;
      bEnv += w.boosts.envBonus || 0;
      bProd += w.boosts.prodBonus || 0;
    }
    // 单位加成
    let uGold = 0, uTech = 0;
    for (const u of this.units) {
      uGold += u.effect.goldPerTurn || 0;
      uTech += u.effect.techPerTurn || 0;
    }

    const out = {
      gold: Math.round(base.gold + bGold + uGold),
      food: Math.round(base.food),
      tech: Math.round(base.tech + bTech + uTech),
      culture: Math.round(base.culture + bCulture),
    };
    if (bEnv > 0) this.env = clamp(this.env + bEnv, 0.05, 1);
    if (bProd > 0) this.gdpYi = +(this.gdpYi * (1 + bProd)).toFixed(2);
    return out;
  }

  naturalGrowth() {
    // 经济自然增长（略受环境影响：环境差 → 增速打折）
    const envDrag = 0.5 + this.env * 0.7;             // 0.55 ~ 1.2
    const gdpRate = 0.006 * envDrag;
    this.gdpYi = +(this.gdpYi * (1 + gdpRate)).toFixed(2);
    // 人口缓增；AQI 每季度向自然基线回归（治理投入才能压下来）
    this.popM = +(this.popM * (1 + 0.0025)).toFixed(4);
    const aqiBase = 55;
    this.aqi = Math.round(this.aqi + (aqiBase - this.aqi) * 0.04);
    this.env = clamp(this.env + (0.55 - this.env) * 0.04, 0.05, 1);
    // 粮食消耗：人口吃饭
    this.food = Math.max(0, this.food - Math.round(this.popM * 2));
    // 粮食短缺 → 人口流失警告
    if (this.food <= 0) {
      this.popM = +(this.popM * 0.995).toFixed(4);
      if (this.turn % 2 === 0) this.addLog('⚠️', '粮食短缺！人口开始流失，优先补农业或购粮');
    }
  }

  buildRanking() {
    const rows = [
      { code: this.countyCode, name: this.countyName + '（你）', gdp: this.gdpYi, isPlayer: true },
      ...this.neighbors.map(n => ({ code: n.code, name: n.name, gdp: n.gdp_yi, isPlayer: false })),
    ].sort((a, b) => b.gdp - a.gdp);
    return rows.map((r, i) => ({ ...r, rank: i + 1 }));
  }

  checkVictory() {
    if (this.gameOver) return;
    // 胜利：GDP 翻倍 或 文化 ≥ 200（奇观之路）
    if (this.gdpYi >= this.gdpStart * 2) {
      this.gameOver = true;
      this.victory = { type: 'gdp', desc: `${this.countyName} GDP 十年间翻倍，经济奇迹！` };
    } else if (this.culture >= 200) {
      this.gameOver = true;
      this.victory = { type: 'culture', desc: `${this.countyName} 成为文化名城，奇观之路胜利！` };
    }
  }

  get gdpStart() { return this._gdpStart ?? (this._gdpStart = this.gdpYi); }

  fmtGdp() {
    return this.gdpYi >= 10000 ? (this.gdpYi / 1e4).toFixed(2) + ' 万亿'
      : this.gdpYi >= 1000 ? Math.round(this.gdpYi) + ' 亿' : this.gdpYi.toFixed(1) + ' 亿';
  }

  /** 序列化快照（给调试/存档/自动化验收） */
  snapshot() {
    return {
      id: this.id, countyCode: this.countyCode, countyName: this.countyName,
      turn: this.turn, season: this.season.label,
      gold: Math.round(this.gold), food: Math.round(this.food),
      tech: Math.round(this.tech), culture: Math.round(this.culture),
      popM: this.popM, gdpYi: this.gdpYi, aqi: this.aqi, env: +this.env.toFixed(3),
      wonders: this.wonders.map(w => w.id), units: this.units.map(u => u.id),
      achievements: [...this.achievements],
      neighbors: this.neighbors.map(n => ({ code: n.code, name: n.name, gdp_yi: n.gdp_yi, aqi: n.aqi, style: aiStyleName(n.aiBias) })),
      selectedCards: [...this.selectedCards],
      pendingCards: (this.pendingCards || []).map(c => c.id),
      gameOver: this.gameOver, victory: this.victory,
      history: this.history.slice(-10),
      ranking: this.buildRanking(),
    };
  }

  // ---------------- 奇观解锁（P2-2） ----------------
  canUnlock(w) {
    return !this.gameOver
      && !this.wonders.some(x => x.id === w.id)
      && this.culture >= w.cultureCost
      && this.gold >= w.goldCost;
  }

  unlockWonder(w) {
    if (!this.canUnlock(w)) {
      const reason = this.wonders.some(x => x.id === w.id) ? 'already'
        : this.culture < w.cultureCost ? 'need-culture' : 'need-gold';
      return { ok: false, reason };
    }
    this.culture -= w.cultureCost;
    this.gold -= w.goldCost;
    this.wonders.push({ ...w });
    this.addLog(w.icon, `解锁奇观「${w.name}」：${w.neighbor ? '邻县 ' + w.ownerCode : '本县'} · ${w.label}`);
    return { ok: true, wonder: w };
  }

  // ---------------- 单位招募（P2-3） ----------------
  canRecruit(u) {
    return !this.gameOver
      && this.popM >= u.popCost
      && this.gold >= u.goldCost
      && this.units.filter(x => x.id === u.id).length < 5;
  }

  recruitUnit(u) {
    if (!this.canRecruit(u)) {
      const reason = this.popM < u.popCost ? 'need-pop'
        : this.gold < u.goldCost ? 'need-gold' : 'max-units';
      return { ok: false, reason };
    }
    this.popM = +(this.popM - u.popCost).toFixed(3);
    this.gold -= u.goldCost;
    this.units.push({ ...u });
    this.addLog(u.icon, `招募${u.name}：${u.desc}`);
    return { ok: true, unit: u };
  }
}

// ---------- 变现钩子（P4 IAA 接入点，平台层注入实现） ----------
export const AdHooks = {
  rewardedAd: null,      // (placement) => Promise<{ok, reward}>  看完激励视频 → 奖励
  interstitialAd: null,  // (placement) => void                   回合结束插屏
};
