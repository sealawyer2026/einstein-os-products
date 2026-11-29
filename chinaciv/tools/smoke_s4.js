#!/usr/bin/env node
/**
 * ChinaCiv S4-PLUS P1+P2 冒烟测试（零依赖 CDP，headless Chrome）
 *
 * 验收链路（老板令：canvas渲染 + 决策→指标变化→奇观解锁 全通）：
 *   ① Phaser/HexMap 基线仍正常（canvas + 透镜 + FPS）
 *   ② 进入文明演化模式 → 选主城（北京西城 110102）
 *   ③ 决策卡选卡 → 结束回合 → 资源/指标变化（DOM 资源栏 + PlayerState 快照）
 *   ④ 连续多回合 → 文化积累 → 解锁奇观 → 加成生效
 *   ⑤ 邻县 AI 演化 + GDP 竞速榜
 *   ⑥ 截图落盘 verify/screenshots/s4-*.png
 *
 * 用法：node tools/smoke_s4.js --cdp-port=9223
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const CDP_PORT = Number((args.find(a => a.startsWith('--cdp-port=')) || '').split('=')[1]) || 9223;
const SHOT_DIR = path.resolve(ROOT,
  (args.find(a => a.startsWith('--screenshot-dir=')) || '').split('=')[1] || 'verify/screenshots');
const url = args.find(a => a.startsWith('http')) || 'http://localhost:8137/src/index.html';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getJsonTargets() {
  const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const text = await r.text();
  if (text.trimStart().startsWith('<')) throw new Error('CDP /json/list returned HTML — 端口不对？');
  return JSON.parse(text);
}

function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onopen = () => resolve({
      send(method, params = {}) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, { res, rej });
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
      },
      events,
      close: () => ws.close(),
    });
    ws.onerror = () => reject(new Error('WS error'));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result);
      } else if (msg.method) events.push(msg);
    };
  });
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const targets = await getJsonTargets();
  const page = targets.find(t => t.type === 'page');
  if (!page) { console.error('NO_PAGE target', targets.map(t => t.url)); process.exit(2); }

  const cdp = await cdpConnect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride',
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const errors = [];
  const evLoop = setInterval(() => {
    while (true) {
      const ev = cdp.events.shift();
      if (!ev) break;
      if (ev.method === 'Runtime.exceptionThrown') {
        const d = ev.params.exceptionDetails;
        errors.push((d.exception?.description || d.text || 'unknown').slice(0, 400));
      }
      if (ev.method === 'Log.entryAdded' && ev.params.entry.level === 'error') {
        const u = ev.params.entry.url || '';
        if (!u.includes('.well-known/appspecific')) {
          errors.push('[console] ' + ev.params.entry.text.slice(0, 300) + (u ? ' @' + u : ''));
        }
      }
    }
  }, 80);

  const evalJs = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error('eval fail: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result.value;
  };
  const screenshot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(SHOT_DIR, name);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };

  const report = { url, checks: {}, shots: [] };

  // ---- 导航 ----
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(400);
  cdp.events.length = 0; errors.length = 0;
  await cdp.send('Page.navigate', { url });

  // ① 等 HexMap ready（基线）
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    ready = await evalJs('!!(window.__chinaciv && window.__chinaciv.ready === true)').catch(() => false);
    if (ready) break;
  }
  report.checks.hexMapReady = ready;
  report.checks.canvas = await evalJs("!!document.querySelector('#game canvas')");
  report.checks.counties = await evalJs('window.__chinaciv?.counties || 0');

  // ② 进文明演化模式
  const modeBtnOk = await evalJs(`(() => {
    const b = document.getElementById('s4-mode-btn');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(600);
  report.checks.modeBtnOk = modeBtnOk;
  report.checks.s4RootVisible = await evalJs('window.__civhud ? __civhud.visible() : false');
  report.checks.startModalVisible = await evalJs('window.__civhud ? __civhud.startVisible() : false');
  report.shots.push(await screenshot('s4-01-start-modal.png'));

  // ③ 选主城开局（北京西城）
  const started = await evalJs(`(() => {
    const g = window.__civgame;
    if (!g) return { ok: false, reason: 'no __civgame' };
    return g.startGame('110102');
  })()`);
  report.checks.started = started?.ok === true;
  report.checks.startSnapshot = started?.snapshot ? {
    county: started.snapshot.countyName, gold: started.snapshot.gold,
    gdpYi: started.snapshot.gdpYi, hand: started.snapshot.pendingCards,
  } : null;
  await sleep(500);
  report.checks.handRendered = await evalJs('window.__civhud.cardsRendered()');
  report.checks.resbar = await evalJs('window.__civhud.resbar()');
  report.shots.push(await screenshot('s4-02-game-started.png'));

  // ④ 回合 1：选产业/农业类卡 → 结束 → 验证指标变化
  const t1 = await evalJs(`(() => {
    const g = window.__civgame;
    const hand = g.hand();
    const st0 = g.state();
    // 优先产业，否则选前两张买得起的
    const picks = [];
    if (hand.includes('industry')) picks.push('industry');
    else if (hand.includes('agri')) picks.push('agri');
    for (const id of hand) {
      if (picks.length >= 2) break;
      if (!picks.includes(id) && g.cardCost(id) <= st0.gold) picks.push(id);
    }
    for (const id of picks) g.toggleCard(id);
    const before = { gold: st0.gold, gdp: st0.gdpYi, aqi: st0.aqi, culture: st0.culture, turn: st0.turn };
    const r = g.endTurn();
    const st1 = g.state();
    return {
      ok: r.ok, picks, before,
      after: { gold: st1.gold, gdp: st1.gdpYi, aqi: st1.aqi, culture: st1.culture, turn: st1.turn },
      yields: r.yields, aiCount: r.ai?.length || 0, rankingLen: r.ranking?.length || 0,
    };
  })()`);
  report.checks.turn1 = t1;
  report.checks.turn1Changed = t1?.ok && (
    t1.after.gold !== t1.before.gold || t1.after.gdp !== t1.before.gdp || t1.after.turn > t1.before.turn);
  await sleep(600);
  report.checks.overlayShown = await evalJs('window.__civhud.overlayVisible()');
  report.shots.push(await screenshot('s4-03-turn1-result.png'));
  // 关结算浮层
  await evalJs("document.getElementById('s4-turn-close')?.click()");
  await sleep(300);

  // ⑤ 连续 12 回合：每回合选 2 张卡，攒文化 → 解锁奇观
  const sim = { turns: [], wonderUnlocked: null, errors: [] };
  for (let t = 0; t < 12; t++) {
    const r = await evalJs(`(() => {
      const g = window.__civgame;
      const st = g.state();
      if (!st || st.gameOver) return { skip: 'gameover' };
      // 优先文旅/教育（产文化），再选买得起的
      const hand = g.hand();
      const picks = [];
      for (const pref of ['tourism', 'education', 'agri', 'industry']) {
        if (hand.includes(pref) && picks.length < 2) picks.push(pref);
      }
      for (const id of hand) {
        if (picks.length >= 2) break;
        if (!picks.includes(id) && g.cardCost(id) <= st.gold) picks.push(id);
      }
      for (const id of picks) g.toggleCard(id);
      // 文化够就解锁最便宜的奇观（优先本县）
      const st2 = g.state();
      const wlist = g.wonders();
      const owned = new Set(st2.wonders);
      const cand = wlist
        .filter(w => !owned.has(w.id))
        .sort((a, b) => (a.neighbor === b.neighbor ? a.cultureCost - b.cultureCost : (a.neighbor ? 1 : -1)));
      let unlocked = null;
      for (const w of cand) {
        if (st2.culture >= w.cultureCost && st2.gold >= w.goldCost) {
          const rr = g.unlockWonder(w.id);
          if (rr.ok) { unlocked = { id: w.id, name: w.name, cost: w.cultureCost, boosts: w.boosts }; break; }
        }
      }
      const res = g.endTurn();
      const st3 = g.state();
      return {
        ok: res.ok, picks, unlocked,
        turn: st3.turn, gold: Math.round(st3.gold), culture: Math.round(st3.culture),
        tech: Math.round(st3.tech), gdp: st3.gdpYi, aqi: st3.aqi,
        wondersOwned: st3.wonders.length, gameOver: st3.gameOver,
        playerRank: (res.ranking || []).find(x => x.isPlayer)?.rank || null,
      };
    })()`);
    sim.turns.push(r);
    if (r?.unlocked && !sim.wonderUnlocked) sim.wonderUnlocked = { ...r.unlocked, atTurn: r.turn };
    if (r?.skip) break;
    // 关浮层，继续下一回合
    await evalJs("document.getElementById('s4-turn-close')?.click()").catch(() => {});
    await sleep(120);
  }
  report.checks.sim12 = sim;
  report.checks.multiTurnOk = sim.turns.filter(t => t?.ok).length >= 10;
  report.checks.wonderUnlocked = !!sim.wonderUnlocked;
  report.checks.wonderOwnedDom = await evalJs('window.__civhud.wonderOwned()');
  report.shots.push(await screenshot('s4-04-wonders-progress.png'));

  // ⑥ 招募单位：先快速攒金 2 回合（只选 agri/eco 便宜卡）再试招募
  for (let i = 0; i < 2; i++) {
    await evalJs(`(() => {
      const g = window.__civgame; const st = g.state();
      if (!st || st.gameOver) return false;
      g.selected = [];
      for (const id of g.hand()) { if (g.selected().length < 2 && g.cardCost(id) <= st.gold) g.toggleCard(id); }
      return g.endTurn().ok;
    })()`).catch(() => {});
    await evalJs("document.getElementById('s4-turn-close')?.click()").catch(() => {});
    await evalJs("document.getElementById('s4-event-close')?.click()").catch(() => {});
    await sleep(150);
  }
  const recruit = await evalJs(`(() => {
    const g = window.__civgame;
    const st = g.state();
    if (!st || st.gameOver) return { skip: true };
    // 试 3 种单位，任一招得动即算通过（后期金币少时工人最便宜）
    let last = null;
    for (const uid of ['worker', 'scholar', 'merchant']) {
      const r = g.recruitUnit(uid);
      if (r.ok) return { ok: true, unit: uid, units: g.state().units.length };
      last = { ok: false, reason: r.reason, unit: uid };
      if (r.reason !== 'need-gold') break;
    }
    return last;
  })()`);
  report.checks.recruit = recruit;
  report.checks.unitsDom = await evalJs('window.__civhud.unitsRendered()');

  // ⑦ 最终状态 + 竞速榜 DOM
  report.checks.finalState = await evalJs(`(() => {
    const g = window.__civgame;
    const st = g.state();
    return st ? { turn: st.turn, gold: st.gold, culture: st.culture, gdpYi: st.gdpYi,
      wonders: st.wonders.length, units: st.units.length, historyLen: st.history.length,
      ranking: st.ranking, gameOver: st.gameOver } : null;
  })()`);
  report.checks.rankingRowsDom = await evalJs('window.__civhud.rankingRows()');
  report.checks.achievementsDom = await evalJs('window.__civhud.achievementsRendered()');
  report.checks.activeBoard = await evalJs('window.__civhud.activeBoard()');
  report.checks.atmoLabel = await evalJs('window.__civhud.atmo().label');
  report.checks.adStats = await evalJs('window.__civhud.adStats()');
  // P3: 切换幸福度榜验证
  report.checks.boardSwitch = await evalJs(`(() => { __civhud.switchBoard('happy'); const n = __civhud.rankingRows(); __civhud.switchBoard('gdp'); return n; })()`);
  report.shots.push(await screenshot('s4-05-final.png'));

  // ⑧ 退出游戏 → 观察模式恢复
  await evalJs("document.getElementById('s4-exit')?.click()");
  await sleep(400);
  report.checks.exitRestores = await evalJs(`!document.getElementById('s4-root').hidden === false`);

  clearInterval(evLoop);
  cdp.close();

  const c = report.checks;
  const pass = c.hexMapReady && c.canvas && c.counties >= 2800
    && c.modeBtnOk && c.s4RootVisible && c.started
    && c.handRendered >= 4
    && c.turn1Changed
    && c.multiTurnOk
    && c.wonderUnlocked
    && c.rankingRowsDom >= 2
    && c.achievementsDom >= 10
    && c.boardSwitch >= 2
    && !!c.atmoLabel
    && errors.length === 0;

  console.log('=== ChinaCiv S4-PLUS smoke (P1+P2) ===');
  console.log(JSON.stringify(report, null, 2));
  console.log('JS errors:', errors.length ? errors : 'none');
  console.log('SUMMARY', {
    hexMapReady: c.hexMapReady, started: c.started, turn1Changed: c.turn1Changed,
    multiTurnOk: c.multiTurnOk, wonderUnlocked: c.wonderUnlocked,
    wonderDomOwned: c.wonderOwnedDom, recruit: c.recruit?.ok,
    finalTurn: c.finalState?.turn, finalCulture: c.finalState?.culture,
    finalWonders: c.finalState?.wonders,
  });
  console.log('PASS_INPUTS', JSON.stringify({hexMapReady:c.hexMapReady, canvas:c.canvas, counties:c.counties, modeBtnOk:c.modeBtnOk, s4RootVisible:c.s4RootVisible, started:c.started, handRendered:c.handRendered, turn1Changed:c.turn1Changed, multiTurnOk:c.multiTurnOk, wonderUnlocked:c.wonderUnlocked, rankingRowsDom:c.rankingRowsDom, errLen:errors.length}));
  console.log(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 1);
}

main().catch(e => { console.error('SMOKE_ERROR', e); process.exit(3); });
