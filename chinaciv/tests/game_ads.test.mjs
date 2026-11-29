// S4-PLUS P4 广告接入位单测（mock 实现，验证契约与节流）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AD_PLACEMENTS, INTERSTITIAL_EVERY_TURNS, showRewarded, maybeInterstitial,
  showBanner, hideBanner, adStats, resetAdState, registerAdAdapter,
} from '../src/game/ads.js';

test('激励视频：看完发奖 / 跳过不发', async () => {
  resetAdState();
  let rewarded = false;
  const r = await showRewarded(AD_PLACEMENTS.REWARD_GOLD_DOUBLE, () => { rewarded = true; });
  assert.equal(r.ok, true);
  assert.equal(rewarded, true);
  assert.equal(adStats().rewardedCount, 1);
  // 跳过不发奖
  registerAdAdapter({ rewarded: async () => ({ ok: true, skipped: true }) });
  let rewarded2 = false;
  const r2 = await showRewarded(AD_PLACEMENTS.REWARD_BUILD_SPEED, () => { rewarded2 = true; });
  assert.equal(rewarded2, false, 'skipped 不应发奖');
  assert.equal(r2.skipped, true);
  // 恢复 mock
  registerAdAdapter({});
});

test('插屏节流：新手期不弹，每 3 回合最多 1 次', async () => {
  resetAdState();
  assert.equal(await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 0), null, 'turn 0 不弹');
  assert.equal(await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 1), null, 'turn 1 不弹');
  const r2 = await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 2);
  assert.ok(r2, 'turn 2 应弹第一次');
  assert.equal(await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 3), null, '间隔内不弹');
  assert.equal(await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 4), null, '间隔内不弹');
  const r5 = await maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, 5);
  assert.ok(r5, 'turn 5 距上次 3 回合应再弹');
  assert.equal(adStats().interstitialCount, 2);
});

test('banner：show/hide 状态翻转', () => {
  resetAdState();
  assert.equal(adStats().bannerVisible, false);
  showBanner();
  assert.equal(adStats().bannerVisible, true);
  hideBanner();
  assert.equal(adStats().bannerVisible, false);
});

test('平台适配层注入：自定义实现被调用', async () => {
  resetAdState();
  let called = 0;
  registerAdAdapter({
    async rewarded() { called++; return { ok: true }; },
    async interstitial() { called += 10; return { ok: true }; },
  });
  await showRewarded(AD_PLACEMENTS.REWARD_WONDER_VIEW, () => {});
  await maybeInterstitial(AD_PLACEMENTS.INTER_EVENT_AFTER, 3);
  assert.equal(called, 11);
  registerAdAdapter({}); // 恢复
});
