// ChinaCiv S4-PLUS · P1-P5 游戏 HUD（纯 DOM 层，与 Phaser 地图同屏）
// 职责：
//   - 文明演化模式入口/退出（与观察模式互斥）
//   - 选主城 → 资源栏 / 决策卡 / 招募 / 奇观解锁 / 三榜 / 成就 / 日志 / 结算+事件浮层
//   - P4 广告钩子：回合结束插屏 + 结算面板激励视频入口（mock 层注入）
//   - P5 昼夜/季节氛围层：#s4-atmo overlay 按回合调色
// 与场景的边界：所有游戏状态在 EvolutionScene/PlayerState；这里只渲染 + 转发点击。
// 验收钩子：window.__civhud（供 browser_smoke 断言 DOM 状态）

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
import { DECISION_CARDS, UNITS } from './PlayerState.js';
import { RANK_META } from './leaderboard.js';
import { AD_PLACEMENTS, maybeInterstitial, showRewarded, showBanner, hideBanner, adStats } from './ads.js';
import { safePalette } from './daynight.js';

let scene = () => window.__phaserGame?.scene?.getScene('Evolution') || null;
let hud = null; // 模块级 DOM 引用集合
let activeBoard = 'gdp'; // P3 三榜切换

export function initGameHUD(hooks = {}) {
  hud = {
    root: $('s4-root'),
    start: $('s4-start'),
    victory: $('s4-victory'),
    overlay: $('s4-modal-overlay'),
    eventOverlay: $('s4-event-overlay'),
    achToast: $('s4-ach-toast'),
    turnBody: $('s4-turn-body'),
    resbar: {
      season: $('s4-res-season'), gold: $('s4-res-gold'), food: $('s4-res-food'),
      tech: $('s4-res-tech'), culture: $('s4-res-culture'), pop: $('s4-res-pop'),
      gdp: $('s4-res-gdp'), aqi: $('s4-res-aqi'),
    },
    cards: $('s4-cards'),
    units: $('s4-units'),
    wonders: $('s4-wonders'),
    wonderCount: $('s4-wonder-count'),
    wonderHint: $('s4-wonderhint'),
    boardSwitch: $('s4-board-switch'),
    boards: $('s4-boards'),
    achCount: $('s4-ach-count'),
    achievements: $('s4-achievements'),
    log: $('s4-log'),
    cityName: $('s4-city-name'),
    citySub: $('s4-city-sub'),
    endTurnBtn: $('s4-endturn'),
    atmo: $('s4-atmo'),
    atmoLabel: $('s4-atmo-label'),
  };

  // ---- 模式切换 ----
  $('s4-mode-btn').addEventListener('click', () => {
    if (hud.root.hidden) enterGameMode();
    else exitGameMode();
  });
  $('s4-start-cancel').addEventListener('click', () => {
    hud.start.hidden = true;
    if (!scene()?.player) exitGameMode();
  });
  $('s4-exit').addEventListener('click', () => {
    scene()?.exitGame();
    exitGameMode();
  });
  hud.endTurnBtn.addEventListener('click', () => scene()?.endTurn());
  $('s4-turn-close').addEventListener('click', () => { hud.overlay.hidden = true; });
  $('s4-event-close').addEventListener('click', () => { hud.eventOverlay.hidden = true; });
  $('s4-victory-close').addEventListener('click', () => {
    hud.victory.hidden = true;
    scene()?.exitGame();
    exitGameMode();
  });

  // P4 激励视频入口（结算面板）：翻倍本回合金币
  $('s4-reward-gold')?.addEventListener('click', async () => {
    const btn = $('s4-reward-gold');
    btn.disabled = true;
    const r = await showRewarded(AD_PLACEMENTS.REWARD_GOLD_DOUBLE, (res) => {
      // mock 契约：奖励由场景层发放（真实实现由 SDK 回调驱动）
      const s = scene();
      if (s?.player && res?.mock) {
        // 奖励 = 上回合产出的等量金币（演示用，真实实现以平台回执为准）
        s.player.gold += Math.max(10, Math.round(s.player.gold * 0.15));
        s.player.addLog('📺', '激励视频奖励：财政入账一笔');
        renderAll(true);
      }
    });
    btn.disabled = false;
    btn.textContent = r?.skipped ? '未看完视频，无奖励' : '✅ 已领取';
    setTimeout(() => { btn.textContent = '📺 看视频 · 金币+15%'; }, 1500);
  });

  // 推荐开局按钮
  for (const b of document.querySelectorAll('#s4-start .s4-quick button')) {
    b.addEventListener('click', () => doStartGame(b.dataset.start));
  }

  // ---- P3 三榜切换 chips ----
  renderBoardSwitch();

  // ---- 场景事件 → HUD 刷新 ----
  window.addEventListener('evolution:started', () => {
    hud.start.hidden = true;
    renderAll(true);
    showBanner(); // P4 banner 常驻
    applyAtmosphere(1);
  });
  window.addEventListener('evolution:turn', (e) => {
    const result = e.detail?.result;
    renderAll(true);
    // P5 昼夜氛围
    applyAtmosphere(result?.turn || 1);
    // P4 插屏（节流内建）
    maybeInterstitial(AD_PLACEMENTS.INTER_TURN_END, result?.turn || 0);
    // P3 事件卡浮层（先事件后结算，叙事顺序）
    if (result?.event) showEventModal(result.event);
    showTurnModal(result);
    checkVictory();
    showAchievementToasts(result?.newAchievements);
  });
  window.addEventListener('evolution:wonder', () => renderAll(true));
  window.addEventListener('evolution:unit', () => renderAll(true));
  window.addEventListener('evolution:exited', () => {
    renderAll(false);
    hideBanner();
    if (hud.atmo) hud.atmo.style.background = 'transparent';
    hud.atmoLabel.hidden = true;
  });

  // 观察模式下点击地图 → 打开 City View（main.js 已处理）；
  // 游戏选城模式下点击地图 → 直接就任县长
  window.addEventListener('chinaciv:select', (e) => {
    const d = e.detail;
    if (!d) return;
    if (hud.root.hidden || scene()?.player) return;
    if (!$('s4-start').hidden) {
      doStartGame(d.county.code);
    }
  });

  function enterGameMode() {
    hud.root.hidden = false;
    hud.start.hidden = false;
    hooks.onEnterGame?.();
    // EvolutionScene 是非首场景，Phaser 不会自动启动。game.scene 是 SceneManager（无 launch），
    // 要用 HexMap 场景的 ScenePlugin（scene.scene.launch）或 SceneManager.start()。
    const game = window.__phaserGame;
    const hex = game?.scene?.getScene?.('HexMap');
    const ev = game?.scene?.getScene?.('Evolution');
    const alreadyLive = ev && [4, 5].includes(ev.scene.settings.status);
    if (!alreadyLive) {
      if (hex) hex.scene.launch('Evolution');       // ScenePlugin：不关 HexMap，叠加运行
      else game?.scene?.start?.('Evolution');        // 兜底：SceneManager.start
    }
    // 场景可能还在启动中，稍等再试
    const tryFocus = (n = 0) => {
      const s = scene();
      if (s?.ready) return;
      if (n < 40) setTimeout(() => tryFocus(n + 1), 250);
    };
    tryFocus();
  }

  function exitGameMode() {
    hud.root.hidden = true;
    hud.overlay.hidden = true;
    hud.eventOverlay.hidden = true;
    hud.victory.hidden = true;
    hooks.onExitGame?.();
  }

  function doStartGame(code) {
    const s = scene();
    if (!s) return;
    const r = s.startGame(code);
    if (!r.ok) console.warn('[s4hud] start failed', r);
  }

  function checkVictory() {
    const st = scene()?.player;
    if (!st?.gameOver) return;
    $('s4-victory-title').textContent = st.victory?.type === 'culture' ? '🏛 文化胜利！' : '💰 经济胜利！';
    $('s4-victory-desc').textContent = st.victory?.desc || '';
    hud.victory.hidden = false;
  }

  // ---- P3 事件浮层 ----
  function showEventModal(ev) {
    $('s4-event-kicker').textContent = ev.kind === 'good' ? '喜 · 历史事件' : ev.kind === 'bad' ? '忧 · 历史事件' : '变 · 历史事件';
    $('s4-event-icon').textContent = ev.icon;
    $('s4-event-name').textContent = ev.name;
    $('s4-event-desc').textContent = ev.desc;
    $('s4-event-line').textContent = ev.line;
    hud.eventOverlay.hidden = false;
    // P4：事件卡后插屏（自然节奏点，节流内建）
    maybeInterstitial(AD_PLACEMENTS.INTER_EVENT_AFTER, scene()?.player?.turn || 0);
  }

  // ---- P3 成就 Toast ----
  function showAchievementToasts(list) {
    if (!list?.length) return;
    let i = 0;
    const showNext = () => {
      if (i >= list.length) { hud.achToast.hidden = true; return; }
      const a = list[i++];
      $('s4-ach-toast-icon').textContent = a.icon;
      $('s4-ach-toast-name').textContent = a.name;
      $('s4-ach-toast-desc').textContent = a.desc;
      hud.achToast.hidden = false;
      setTimeout(showNext, 1800);
    };
    showNext();
  }

  function showTurnModal(result) {
    if (!result?.ok) return;
    const p = scene()?.player;
    if (!p) return;
    const inc = result.yields || {};
    const parts = [];
    parts.push(`<div class="tsec">第 ${result.turn} 季度 · ${esc(p.season.label)}</div>`);
    parts.push(`<div>金币 <b class="pos">+${inc.gold ?? 0}</b> · 粮食 <b class="${(inc.food ?? 0) >= 0 ? 'pos' : 'neg'}">${(inc.food ?? 0) >= 0 ? '+' : ''}${inc.food ?? 0}</b> · 科技 <b class="pos">+${inc.tech ?? 0}</b> · 文化 <b class="pos">+${inc.culture ?? 0}</b> · 幸福度 <b>${p.happiness}</b></div>`);
    if (result.applied?.length) {
      parts.push(`<div class="tsec">已执行决策</div>`);
      for (const a of result.applied) parts.push(`<div>✅ ${esc(cardName(a.cardId))}（花费 ${a.cost} 金币）</div>`);
    } else {
      parts.push(`<div class="tsec">本季度无决策（休养生息）</div>`);
    }
    if (result.event) {
      parts.push(`<div class="tsec">历史事件</div><div>${result.event.icon} <b>${esc(result.event.name)}</b> — ${esc(result.event.line)}</div>`);
    }
    if (result.newAchievements?.length) {
      parts.push(`<div class="tsec">新成就</div>`);
      for (const a of result.newAchievements) parts.push(`<div>${a.icon} <b>${esc(a.name)}</b> — ${esc(a.desc)}</div>`);
    }
    if (result.ai?.length) {
      parts.push(`<div class="tsec">邻县动态</div>`);
      for (const a of result.ai) {
        parts.push(`<div class="ai4">🤖 <b>${esc(a.name)}</b>（${esc(a.style)}）：GDP ${a.delta.gdp} 亿 · AQI ${a.delta.aqi} · 人口 ${a.delta.pop_wan} 万</div>`);
      }
    }
    const rank = (result.boards?.gdp) || result.ranking || [];
    if (rank.length) {
      parts.push(`<div class="tsec">GDP 竞速榜</div>`);
      for (const r of rank.slice(0, 5)) {
        parts.push(`<div class="${r.isPlayer ? '' : 'ai4'}">${r.rank}. ${r.isPlayer ? '👑 ' : ''}${esc(r.name)} — ${esc(r.display || r.gdp)}</div>`);
      }
    }
    // P4 激励视频入口
    parts.push(`<div class="tsec"> <button id="s4-reward-gold" class="s4-btn" style="width:100%;margin-top:6px">📺 看视频 · 金币+15%</button></div>`);
    hud.turnBody.innerHTML = parts.join('');
    $('s4-reward-gold')?.addEventListener('click', async () => {
      const btn = $('s4-reward-gold');
      btn.disabled = true;
      const r = await showRewarded(AD_PLACEMENTS.REWARD_GOLD_DOUBLE, (res) => {
        const s = scene();
        if (s?.player && res?.mock) {
          s.player.gold += Math.max(10, Math.round(s.player.gold * 0.15));
          s.player.addLog('📺', '激励视频奖励：财政入账一笔');
          renderAll(false);
          btn.textContent = '✅ 已领取';
        }
      });
      if (r?.skipped) { btn.disabled = false; btn.textContent = '未看完，无奖励'; }
    });
    hud.overlay.hidden = false;
  }

  function cardName(id) {
    const c = DECISION_CARDS.find(x => x.id === id);
    return c ? `${c.icon} ${c.name}` : id;
  }

  function fmtGdp(v) {
    if (v == null) return '—';
    return v >= 10000 ? (v / 1e4).toFixed(2) + ' 万亿' : v >= 1000 ? Math.round(v) + ' 亿' : v.toFixed(1) + ' 亿';
  }

  // ================= 渲染 =================
  function renderAll(fresh) {
    const s = scene();
    const p = s?.player;
    if (!p) {
      hud.cards.innerHTML = '';
      hud.units.innerHTML = '';
      hud.wonders.innerHTML = '';
      hud.boards.innerHTML = '';
      hud.achievements.innerHTML = '';
      hud.log.innerHTML = '';
      hud.cityName.textContent = '—';
      return;
    }
    renderResbar(p);
    renderCards(p, s);
    renderUnits(p, s);
    renderWonders(p, s);
    renderBoards(p);
    renderAchievements(p);
    renderLog(p, fresh);
    hud.endTurnBtn.disabled = p.gameOver;
  }

  function renderResbar(p) {
    const season = p.season;
    hud.resbar.season.innerHTML = `📅 <b>第 ${p.turn} 季</b> ${esc(season.label.split('·')[1] || '')}`;
    hud.resbar.gold.innerHTML = `🪙 <b>${Math.round(p.gold)}</b>`;
    hud.resbar.food.innerHTML = `🌾 <b>${Math.round(p.food)}</b>`;
    hud.resbar.tech.innerHTML = `🔬 <b>${Math.round(p.tech)}</b>`;
    hud.resbar.culture.innerHTML = `★ <b>${Math.round(p.culture)}</b>`;
    hud.resbar.pop.innerHTML = `👥 <b>${p.popM.toFixed(2)}M</b>`;
    hud.resbar.gdp.innerHTML = `💰 <b>${esc(p.fmtGdp())}</b>`;
    hud.resbar.aqi.innerHTML = `💨 <b>${p.aqi}</b> 😊<b>${p.happiness}</b>`;
    hud.cityName.textContent = p.countyName;
    hud.citySub.textContent = `${p.province} · 第 ${p.turn} 季`;
  }

  function renderCards(p, s) {
    const hand = p.pendingCards || [];
    hud.cards.innerHTML = hand.map(c => {
      const cost = p.cardCost(c);
      const sel = p.selectedCards.includes(c.id);
      const poor = cost > p.gold && !sel;
      const e = c.effects || {};
      const eff = [];
      if (e.goldPct) eff.push(`<b class="${e.goldPct > 0 ? 'pos' : 'neg'}">GDP ${e.goldPct > 0 ? '+' : ''}${(e.goldPct * 100).toFixed(1)}%</b>`);
      if (e.tech) eff.push(`<b class="pos">科技+${e.tech}</b>`);
      if (e.culture) eff.push(`<b class="pos">文化+${e.culture}</b>`);
      if (e.food) eff.push(`<b class="pos">粮+${e.food}</b>`);
      if (e.popM) eff.push(`<b class="pos">人口+${(e.popM * 1000).toFixed(0)}千</b>`);
      if (e.aqiDelta) eff.push(`<b class="${e.aqiDelta > 0 ? 'neg' : 'pos'}">AQI ${e.aqiDelta > 0 ? '+' : ''}${e.aqiDelta}</b>`);
      return `<div class="card4 ${sel ? 'sel' : ''} ${poor ? 'poor' : ''}" data-card="${c.id}" title="${esc(c.flavor || '')}">
        <div class="ch"><span class="ci">${c.icon}</span><span class="cn">${esc(c.name)}</span><span class="cc">🪙${cost}</span></div>
        <div class="cd">${esc(c.desc)}</div>
        <div class="ce">${eff.join(' · ')}</div>
      </div>`;
    }).join('');
    for (const el of hud.cards.querySelectorAll('.card4')) {
      el.addEventListener('click', () => {
        const r = scene()?.toggleCard(el.dataset.card);
        if (!r?.ok) {
          el.classList.add('shake');
          setTimeout(() => el.classList.remove('shake'), 350);
        }
        renderCards(scene().player, scene());
      });
    }
  }

  function renderUnits(p, sceneInst) {
    const list = UNITS;
    const owned = {};
    for (const u of p.units) owned[u.id] = (owned[u.id] || 0) + 1;
    hud.units.innerHTML = list.map(u => {
      const can = p.canRecruit(u);
      return `<div class="unit4" data-unit="${u.id}" style="${can ? '' : 'opacity:.5'}">
        <span class="ui">${u.icon}</span>
        <span><span class="un">${esc(u.name)}${owned[u.id] ? ` ×${owned[u.id]}` : ''}</span>
          <span class="ud">${esc(u.desc)}</span></span>
        <span class="uc">🪙${u.goldCost}<br>👥${u.popCost.toFixed(2)}M</span>
      </div>`;
    }).join('');
    for (const el of hud.units.querySelectorAll('.unit4')) {
      el.addEventListener('click', () => scene()?.recruitUnit(el.dataset.unit));
    }
  }

  function renderWonders(p, sceneInst) {
    const list = sceneInst?.unlockableWonders || [];
    const ownedIds = new Set(p.wonders.map(w => w.id));
    const own = list.filter(w => !w.neighbor);
    const nb = list.filter(w => w.neighbor);
    const affordable = list.filter(w => p.culture >= w.cultureCost && !ownedIds.has(w.id)).length;
    hud.wonderCount.textContent = `${p.wonders.length}/${list.length} 已解锁${affordable ? ` · ${affordable} 个可解锁` : ''}`;
    hud.wonderHint.textContent = `文化值积累到门槛即可解锁奇观（含邻县奇观 ${nb.length} 个），解锁后永久生效`;

    const rows = (arr, limit) => {
      const sorted = [...arr].sort((a, b) => {
        const ao = ownedIds.has(a.id), bo = ownedIds.has(b.id);
        if (ao !== bo) return ao ? -1 : 1;
        return a.cultureCost - b.cultureCost;
      }).slice(0, limit);
      return sorted.map(w => {
        const isOwned = ownedIds.has(w.id);
        const can = !isOwned && p.canUnlock(w);
        const boostTxt = Object.entries(w.boosts || {}).map(([k, v]) => {
          const label = { culturePerTurn: '★', goldPerTurn: '🪙', techPerTurn: '🔬', envBonus: '🌿', prodBonus: 'GDP' }[k] || k;
          return `${label}+${k.endsWith('Bonus') ? (v * 100).toFixed(0) + '%' : v}/回合`;
        }).join(' ');
        return `<div class="wonder4 ${isOwned ? 'own' : ''}">
          <span class="wi">${w.icon}</span>
          <span class="wn"><b>${esc(w.name)}</b><em>${esc(w.label)}${w.neighbor ? ' · 邻县' : ' · 本县'} ★${w.rank}</em></span>
          ${isOwned
            ? `<span class="wb">${boostTxt}</span>`
            : `<button data-wonder="${w.id}" ${can ? '' : 'disabled'}>★${w.cultureCost} + 🪙${w.goldCost}</button>`}
        </div>`;
      }).join('');
    };
    hud.wonders.innerHTML = rows(own, 8) + (nb.length ? `<div class="s4-hint2" style="margin:4px 2px">— 邻县奇观（跨县解锁） —</div>` + rows(nb, 6) : '');
    for (const btn of hud.wonders.querySelectorAll('button[data-wonder]')) {
      btn.addEventListener('click', () => scene()?.unlockWonder(btn.dataset.wonder));
    }
  }

  // ---- P3 三榜 ----
  function renderBoardSwitch() {
    if (!hud.boardSwitch) return;
    hud.boardSwitch.innerHTML = Object.values(RANK_META).map(m =>
      `<button data-board="${m.id}" class="${m.id === activeBoard ? 'active' : ''}" title="${esc(m.desc)}">${m.icon}${m.name.replace(' 榜', '')}</button>`).join('');
    for (const btn of hud.boardSwitch.querySelectorAll('button')) {
      btn.addEventListener('click', () => {
        activeBoard = btn.dataset.board;
        renderBoardSwitch();
        const p = scene()?.player;
        if (p) renderBoards(p);
      });
    }
  }

  function renderBoards(p) {
    const boards = window.__civgame?.boards?.() || null;
    if (!boards) { hud.boards.innerHTML = ''; return; }
    const rows = boards[activeBoard] || [];
    const meta = RANK_META[activeBoard];
    hud.boards.innerHTML = rows.map(r => `
      <div class="rank4 ${r.isPlayer ? 'me' : ''}">
        <span class="rk">${r.rank}</span>
        <span class="rn">${r.isPlayer ? '👑 ' : ''}${esc(r.name)}</span>
        <span class="rg">${esc(r.display)}</span>
      </div>`).join('') || '<div class="s4-hint2">暂无数据</div>';
  }

  function buildBoardsViaHook(p) {
    // 场景侧 boards() 钩子（EvolutionScene 暴露），失败则空
    try { return scene()?.boards?.() || null; } catch { return null; }
  }

  function renderAchievements(p) {
    const total = p.allAchievements?.length || 0;
    const done = p.achievements.size;
    hud.achCount.textContent = `${done}/${total}`;
    const items = (p.allAchievements || []).map(a => {
      const got = p.achievements.has(a.id);
      return `<span class="ach4 ${got ? 'got' : ''}" title="${esc(a.name)}：${esc(a.desc)}">${a.icon}${got ? '' : '·'}</span>`;
    }).join(' ');
    hud.achievements.innerHTML = items || '<div class="s4-hint2">—</div>';
  }

  function renderLog(p, fresh) {
    hud.log.innerHTML = p.log.slice(0, 14).map((l, i) => `
      <div class="log4 ${fresh && i === 0 ? 'new' : ''}"><b>${esc(l.season)}</b><br>${l.icon} ${esc(l.text)}</div>`).join('');
  }

  // ---- P5 昼夜氛围 ----
  function applyAtmosphere(turn) {
    const pal = safePalette(turn);
    if (!hud.atmo) return;
    hud.atmo.style.background =
      `linear-gradient(180deg, ${pal.gradientTop}cc 0%, transparent 22%), linear-gradient(0deg, ${pal.tint}44 0%, transparent 40%)`;
    hud.atmo.style.opacity = String(pal.alpha * 2.4);
    hud.atmoLabel.hidden = false;
    hud.atmoLabel.textContent = `${pal.seasonLabel} · ${pal.label.split('·')[1] || ''}`;
  }

  // ---- 验收钩子 ----
  window.__civhud = {
    visible: () => !hud.root.hidden,
    startVisible: () => !hud.start.hidden,
    victoryVisible: () => !hud.victory.hidden,
    resbar: () => ({
      season: hud.resbar.season.textContent, gold: hud.resbar.gold.textContent,
      gdp: hud.resbar.gdp.textContent, aqi: hud.resbar.aqi.textContent,
    }),
    cardsRendered: () => hud.cards.querySelectorAll('.card4').length,
    selectedCards: () => [...hud.cards.querySelectorAll('.card4.sel')].map(el => el.dataset.card),
    wondersRendered: () => hud.wonders.querySelectorAll('.wonder4').length,
    wonderOwned: () => hud.wonders.querySelectorAll('.wonder4.own').length,
    rankingRows: () => hud.boards.querySelectorAll('.rank4').length,
    activeBoard: () => activeBoard,
    switchBoard: (id) => { activeBoard = id; renderBoardSwitch(); const p = scene()?.player; if (p) renderBoards(p); },
    achievementsRendered: () => hud.achievements.querySelectorAll('.ach4').length,
    achievementsGot: () => hud.achievements.querySelectorAll('.ach4.got').length,
    overlayVisible: () => !hud.overlay.hidden,
    eventOverlayVisible: () => !hud.eventOverlay.hidden,
    eventInfo: () => ({
      icon: $('s4-event-icon').textContent, name: $('s4-event-name').textContent, line: $('s4-event-line').textContent,
    }),
    unitsRendered: () => hud.units.querySelectorAll('.unit4').length,
    atmo: () => ({ bg: hud.atmo?.style.background || '', label: hud.atmoLabel.hidden ? null : hud.atmoLabel.textContent }),
    adStats: () => adStats(),
  };
}
