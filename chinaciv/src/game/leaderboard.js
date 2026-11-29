// ChinaCiv S4-PLUS P3 · 排行榜（三榜：GDP竞速/幸福度/奇观收集）
// 规则：
//   - GDP榜：玩家 + 邻县 AI 按当前 GDP 排（AI 只演化 GDP/AQI/人口）
//   - 幸福度榜：纯游戏函数 —— 环境(40%) + 粮食充足(25%) + 财政健康(20%) + 文化(15%)
//   - 奇观榜：玩家已解锁奇观数（本县奇观权重高）+ 邻县奇观视为 0.5 个（争夺感）
// 邻县的幸福度/奇观数无法从真实数据得到，用 aiBias 反推生成器：冲动型县污染高幸福低。

export const RANK_META = {
  gdp: { id: 'gdp', name: 'GDP 竞速榜', icon: '💰', desc: '各县 GDP 总量对数色阶' },
  happy: { id: 'happy', name: '幸福度榜', icon: '😊', desc: '环境40% + 粮食25% + 财政20% + 文化15%' },
  wonder: { id: 'wonder', name: '奇观收集榜', icon: '⭐', desc: '本县奇观 1 分，邻县奇观 0.5 分' },
};

/** 玩家幸福度 0..100（纯函数） */
export function happinessScore(state) {
  const env = state.env ?? 0.5;                                   // 0..1
  const foodSec = Math.min(1, (state.food ?? 0) / 30);            // 30 粮封顶
  const fiscal = Math.min(1, (state.gold ?? 0) / 150);            // 150 金封顶
  const culture = Math.min(1, (state.culture ?? 0) / 120);        // 120 文化封顶
  const score = env * 0.4 + foodSec * 0.25 + fiscal * 0.2 + culture * 0.15;
  return Math.round(score * 100);
}

/** 邻县幸福度估计（aiBias 反推：越冲动污染越高幸福越低） */
export function neighborHappiness(nb) {
  const base = 55;
  const style = nb.aiBias ?? 0.5;
  const aqiPenalty = Math.min(30, Math.max(0, ((nb.aqi ?? 60) - 50) * 0.45));
  const gdpBonus = Math.min(15, ((nb.gdp_yi ?? 40) / 1000) * 8);
  return Math.round(Math.max(10, Math.min(98, base - aqiPenalty + gdpBonus - style * 12)));
}

/**
 * 构建三榜数据。
 * @param player PlayerState 实例
 */
export function buildLeaderboards(player) {
  // ---- GDP 榜 ----
  const gdpRows = player.buildRanking().map(r => ({
    rank: r.rank, code: r.code, name: r.name, isPlayer: r.isPlayer,
    value: r.gdp, display: fmtGdp(r.gdp),
  }));

  // ---- 幸福度榜 ----
  const happyAll = [
    { code: player.countyCode, name: player.countyName + '（你）', isPlayer: true, value: happinessScore(player) },
    ...player.neighbors.map(nb => ({
      code: nb.code, name: nb.name, isPlayer: false, value: neighborHappiness(nb),
    })),
  ].sort((a, b) => b.value - a.value)
    .map((r, i) => ({ ...r, rank: i + 1, display: r.value + ' 分' }));

  // ---- 奇观榜 ----
  const ownScore = player.wonders.reduce((s, w) => s + (w.neighbor ? 0.5 : 1), 0);
  // 邻县奇观数无法得知，用 aiBias 生成稳定伪随机基线（0~3 个）
  const wonderAll = [
    { code: player.countyCode, name: player.countyName + '（你）', isPlayer: true, value: ownScore },
    ...player.neighbors.map(nb => ({
      code: nb.code, name: nb.name, isPlayer: false,
      value: Math.round(((nb.aiBias ?? 0.5) * 6 % 3 + 0.5) * 2) / 2,
    })),
  ].sort((a, b) => b.value - a.value)
    .map((r, i) => ({ ...r, rank: i + 1, display: r.value % 1 === 0 ? r.value + ' 座' : r.value.toFixed(1) + ' 座' }));

  return { gdp: gdpRows, happy: happyAll, wonder: wonderAll };
}

/** 成就系统：检查全部成就，返回 {unlocked: [...], progress: {...}} */
export const ACHIEVEMENTS = [
  { id: 'first-wonder', icon: '⭐', name: '初露锋芒', desc: '解锁第一座奇观', check: p => p.wonders.length >= 1 },
  { id: 'three-wonders', icon: '🏛', name: '奇观收藏家', desc: '解锁 3 座奇观', check: p => p.wonders.length >= 3 },
  { id: 'gdp-double', icon: '💰', name: '经济奇迹', desc: 'GDP 翻倍', check: p => p.gdpYi >= p.gdpStart * 2 },
  { id: 'gdp-150', icon: '📈', name: '高速增长', desc: 'GDP 增长 50%', check: p => p.gdpYi >= p.gdpStart * 1.5 },
  { id: 'eco-green', icon: '🌿', name: '绿水青山', desc: 'AQI ≤ 40（从 96 起步）', check: p => p.aqi <= 40 },
  { id: 'culture-100', icon: '📜', name: '文脉昌盛', desc: '文化值达到 100', check: p => p.culture >= 100 },
  { id: 'full-granary', icon: '🌾', name: '仓廪充实', desc: '粮食 ≥ 60', check: p => p.food >= 60 },
  { id: 'all-units', icon: '🧑‍🤝‍🧑', name: '广纳贤才', desc: '三类单位各招募 1 名', check: p => {
    const kinds = new Set(p.units.map(u => u.id));
    return kinds.has('merchant') && kinds.has('scholar') && kinds.has('worker');
  } },
  { id: 'rank1', icon: '👑', name: '县域之首', desc: 'GDP 竞速榜登顶', check: p => p.buildRanking()[0]?.isPlayer === true },
  { id: 'ten-turns', icon: '📅', name: '十年树县', desc: '连续治理 40 个季度', check: p => p.turn >= 40 },
];

export function checkAchievements(player, unlockedIds = new Set()) {
  const newly = [];
  for (const a of ACHIEVEMENTS) {
    if (!unlockedIds.has(a.id)) {
      let ok = false;
      try { ok = a.check(player); } catch { ok = false; }
      if (ok) newly.push(a);
    }
  }
  return newly;
}

function fmtGdp(v) {
  if (v == null) return '—';
  return v >= 10000 ? (v / 1e4).toFixed(2) + ' 万亿' : v >= 1000 ? Math.round(v) + ' 亿' : v.toFixed(1) + ' 亿';
}
