// ChinaCiv S4-PLUS P5 · 昼夜/季节视觉层
// 低成本高感知：不重烘焙地图，用一个全屏 overlay div 叠在 canvas 上，
// 按当前回合的季节（春/夏/秋/冬）+ 时段（晨/昼/暮/夜）混合一层带色 overlay + 顶部渐变。
// 地图色不变（数据语义保真），氛围色变化（游戏感知）。
// 纯函数：paletteFor(season, phase) 可单测。

// 季节 × 时段 → { tint, alpha, gradientTop, label }
// tint: 全屏叠加色；alpha: 叠加强度 0~0.45；gradientTop: 顶部天光渐变
export const SEASON_PHASES = {
  spring: [
    { phase: 'dawn', label: '春 · 晨', tint: '#ffb37a', alpha: 0.16, gradientTop: '#2a3f52' },
    { phase: 'day', label: '春 · 昼', tint: '#d8ffe0', alpha: 0.10, gradientTop: '#1d4d3a' },
    { phase: 'dusk', label: '春 · 暮', tint: '#ff9e9e', alpha: 0.14, gradientTop: '#3a2a4d' },
    { phase: 'night', label: '春 · 夜', tint: '#1a2a5e', alpha: 0.26, gradientTop: '#0a1030' },
  ],
  summer: [
    { phase: 'dawn', label: '夏 · 晨', tint: '#ffd9a0', alpha: 0.15, gradientTop: '#3a5a6e' },
    { phase: 'day', label: '夏 · 昼', tint: '#fff7cc', alpha: 0.13, gradientTop: '#1d5d6e' },
    { phase: 'dusk', label: '夏 · 暮', tint: '#ff8a5e', alpha: 0.17, gradientTop: '#4d2a3a' },
    { phase: 'night', label: '夏 · 夜', tint: '#122a4e', alpha: 0.24, gradientTop: '#081028' },
  ],
  autumn: [
    { phase: 'dawn', label: '秋 · 晨', tint: '#ffc48a', alpha: 0.16, gradientTop: '#4d3a2a' },
    { phase: 'day', label: '秋 · 昼', tint: '#ffe0b3', alpha: 0.12, gradientTop: '#5d4d1d' },
    { phase: 'dusk', label: '秋 · 暮', tint: '#e07a4e', alpha: 0.20, gradientTop: '#3d2018' },
    { phase: 'night', label: '秋 · 夜', tint: '#1e2244', alpha: 0.27, gradientTop: '#0d0f26' },
  ],
  winter: [
    { phase: 'dawn', tint: '#cfe0ff', alpha: 0.15, gradientTop: '#3d4d6e', label: '冬 · 晨' },
    { phase: 'day', tint: '#e8f2ff', alpha: 0.11, gradientTop: '#4d6d8d', label: '冬 · 昼' },
    { phase: 'dusk', tint: '#b8a0d8', alpha: 0.18, gradientTop: '#2d2440', label: '冬 · 暮' },
    { phase: 'night', tint: '#0e1a3e', alpha: 0.30, gradientTop: '#060a1e', label: '冬 · 夜' },
  ],
};

export const SEASON_KEYS = ['spring', 'summer', 'autumn', 'winter'];
export const SEASON_LABELS = { spring: '春', summer: '夏', autumn: '秋', winter: '冬' };
export const PHASE_KEYS = ['dawn', 'day', 'dusk', 'night'];

/** 回合数（1 基）→ { season, phase, palette }：季度决定季节，回合内小步进决定时段 */
export function paletteForSeasonTurn(turn) {
  const q = ((turn - 1) % 4 + 4) % 4;              // 0..3 → 春夏秋冬
  const season = SEASON_KEYS[q];
  // 时段：同一季度内按回合细 granular（1 回合 1 季度，但我们让视觉按 4 小步轮转更生动）
  const step = ((turn - 1) % 4 + 4) % 4;
  const phase = PHASE_KEYS[step];
  const palette = SEASON_PHASES[season][step];
  return { season, phase, ...palette, seasonLabel: SEASON_LABELS[season] };
}

/** 兜底：任何异常输入 → 中性昼 */
export function safePalette(turn) {
  try {
    const p = paletteForSeasonTurn(turn);
    return p && p.tint ? p : SEASON_PHASES.spring[1];
  } catch {
    return SEASON_PHASES.spring[1];
  }
}
