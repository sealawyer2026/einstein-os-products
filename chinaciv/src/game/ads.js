// ChinaCiv S4-PLUS P4 · IAA 广告接入位（平台无关契约层）
// 变现路线（S4-PLUS-PLAN C1）：个人主体走 IAA（不碰 IAP）
//   - 激励视频（rewarded）：翻倍金币 / 加速建造 / 解锁奇观视角 —— 用户主动触发，看完发奖
//   - 插屏（interstitial）：回合结束 / 事件卡后 —— 自然节奏点弹出
//   - Banner：底部常驻位（可关闭），小尺寸不遮挡决策区
//
// 契约：平台适配层（WB/微信小游戏 SDK）通过 AdHooks 注入真实实现：
//   AdHooks.rewarded = (placement) => Promise<{ok:boolean, skipped?:boolean}>
//   AdHooks.interstitial = (placement) => void|Promise
//   AdHooks.banner = { show(placement), hide() }
// 未注入时走 mock 实现（本地开发/冒烟测试可见"广告位"而不真拉 SDK）。

export const AD_PLACEMENTS = {
  REWARD_GOLD_DOUBLE: 'reward_gold_double',       // 结算后翻倍本回合金币产出
  REWARD_BUILD_SPEED: 'reward_build_speed',       // 加速：跳过决策冷却（预留）
  REWARD_WONDER_VIEW: 'reward_wonder_view',       // 解锁奇观 3D 视角（预留 P5 视觉）
  INTER_TURN_END: 'inter_turn_end',               // 回合结束插屏
  INTER_EVENT_AFTER: 'inter_event_after',         // 历史事件卡后插屏
  BANNER_BOTTOM: 'banner_bottom',                 // 底部常驻 banner
};

// 插屏节流：每 N 个回合最多 1 次，避免体验劣化（微信/WB 审核都关注频次）
export const INTERSTITIAL_EVERY_TURNS = 3;

const state = {
  bannerVisible: false,
  lastInterstitialTurn: -99,
  rewardedCount: 0,
  interstitialCount: 0,
};

/** mock 实现：本地开发可见广告位效果，不拉真 SDK */
const mockAds = {
  async rewarded(placement) {
    state.rewardedCount++;
    return { ok: true, mock: true, placement };
  },
  async interstitial(placement) {
    state.interstitialCount++;
    return { ok: true, mock: true, placement };
  },
  banner: {
    show(placement) { state.bannerVisible = true; return { ok: true, mock: true, placement }; },
    hide() { state.bannerVisible = false; return { ok: true, mock: true }; },
  },
};

/** 平台适配层注入点（S4-PLUS-PLAN P4: WB/微信 SDK 实现后替换 mock） */
export function registerAdAdapter(adapter = {}) {
  AdHooks.rewarded = adapter.rewarded || mockAds.rewarded;
  AdHooks.interstitial = adapter.interstitial || mockAds.interstitial;
  AdHooks.banner = adapter.banner || mockAds.banner;
}

export const AdHooks = { rewarded: mockAds.rewarded, interstitial: mockAds.interstitial, banner: mockAds.banner };

/** 激励视频：看完 → 奖励回调（失败/跳过返回 false，不奖励） */
export async function showRewarded(placement, onReward) {
  const r = await AdHooks.rewarded(placement);
  if (r?.ok && !r.skipped && onReward) onReward(r);
  return r;
}

/**
 * 插屏：自然节奏点（回合结束/事件后），节流 INTERSTITIAL_EVERY_TURNS
 * 游戏前 2 回合不弹（新手保护，审核友好）
 */
export async function maybeInterstitial(placement, turn) {
  if (turn < 2) return null;
  if (turn - state.lastInterstitialTurn < INTERSTITIAL_EVERY_TURNS) return null;
  state.lastInterstitialTurn = turn;
  return AdHooks.interstitial(placement);
}

export function showBanner() { return AdHooks.banner.show(AD_PLACEMENTS.BANNER_BOTTOM); }
export function hideBanner() { return AdHooks.banner.hide(); }

export function adStats() {
  return { ...state };
}

/** 测试/冒烟重置 */
export function resetAdState() {
  state.bannerVisible = false;
  state.lastInterstitialTurn = -99;
  state.rewardedCount = 0;
  state.interstitialCount = 0;
}
