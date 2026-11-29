// EvolutionScene（S4-PLUS P1+P2）：文明演化玩法场景
// 复用 HexMapScene 的地图渲染思路：进场时烘焙一次全国地图（复用 bakeTerrain 逻辑太重——
// 这里直接把 HexMapScene 作为底层场景同时运行，本场景只叠加：主城标记 + 相机控制 + DOM UI 事件源）
// 职责边界：
//   - HexMapScene：地图渲染/拾取/透镜（保持原样，S2 产物）
//   - EvolutionScene：游戏状态机 + 标记层 + 场景切换钩子（window.__civgame）
//   - main.js S4 HUD：DOM 面板（资源栏/决策卡/奇观/单位/回合结算）
import * as Phaser from '../../vendor/phaser.esm.min.js';
import { generateGrid, axialKey, HEX_R } from '../hexgrid.js';
import { buildWonderIndex } from '../wonders.js';
import { PlayerState, DECISION_CARDS, UNITS, buildUnlockableWonders, neighborCodesOf } from '../game/PlayerState.js';
import { buildLeaderboards } from '../game/leaderboard.js';

export default class EvolutionScene extends Phaser.Scene {
  constructor() { super('Evolution'); }

  create() {
    const ds = this.registry.get('dataset');
    if (!ds || !ds.hexes) {
      console.error('[Evolution] dataset missing');
      return;
    }
    this.ds = ds;
    this.counties = ds.counties;
    this.hexData = ds.hexes;
    this.wondersData = this.registry.get('wonders');

    // ---- 与 HexMapScene 同款的坐标基础设施（只读，用于定位标记） ----
    this.tiles = generateGrid();
    this.byKey = new Map(this.tiles.map(t => [t.key, t]));
    this.worldScale = 3;
    this.bounds = this.computeBounds();
    this.worldScale = this.fitWorldScale();
    this.bounds = this.computeBounds();
    this.buildCountyBest();

    // ---- 游戏状态 ----
    this.player = null;
    this.unlockableWonders = [];
    this.emitting = false; // 防止事件重入

    // ---- 标记层 ----
    this.markLayer = this.add.container(0, 0).setDepth(30);

    // ---- 接管相机（叠加在 HexMap 之上，游戏模式由本场景驱动相机） ----
    this.setupCameraLite();
    this.installHooks();
    this.emit('evolution:ready', { ok: true });
  }

  // ---- 坐标基础设施（从 HexMapScene 提炼的最小集） ----
  computeBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of this.tiles) {
      minX = Math.min(minX, t.x); maxX = Math.max(maxX, t.x);
      minY = Math.min(minY, t.y); maxY = Math.max(maxY, t.y);
    }
    const pad = HEX_R * this.worldScale * 2;
    return { minX, minY, maxX, maxY, pad };
  }

  fitWorldScale() {
    const maxTex = new URLSearchParams(location.search).has('hires') ? 4096 : 2048;
    const wSpan = (this.bounds.maxX - this.bounds.minX) + HEX_R * 4;
    const hSpan = (this.bounds.maxY - this.bounds.minY) + HEX_R * 4;
    const target = maxTex * 0.97;
    return Math.min(target / wSpan, target / hSpan);
  }

  km2px(x, y) {
    return [
      (x - this.bounds.minX) * this.worldScale + this.bounds.pad,
      (y - this.bounds.minY) * this.worldScale + this.bounds.pad,
    ];
  }

  worldSize() {
    return {
      w: Math.ceil((this.bounds.maxX - this.bounds.minX) * this.worldScale + HEX_R * this.worldScale * 4),
      h: Math.ceil((this.bounds.maxY - this.bounds.minY) * this.worldScale + HEX_R * this.worldScale * 4),
    };
  }

  buildCountyBest() {
    this.countyBest = new Map();
    for (const [key, d] of Object.entries(this.hexData)) {
      const cur = this.countyBest.get(d.county);
      if (!cur || (d.share ?? 0) > (cur.share ?? 0)) {
        const [q, r] = key.split(',').map(Number);
        this.countyBest.set(d.county, { key, q, r, share: d.share ?? 1, dominant: true });
      }
      for (const [oc, os] of d.others || []) {
        const old = this.countyBest.get(oc);
        if (!old || (old.dominant === false && os > (old.share ?? 0))) {
          const [q, r] = key.split(',').map(Number);
          this.countyBest.set(oc, { key, q, r, share: os, dominant: false });
        }
      }
    }
  }

  setupCameraLite() {
    const cam = this.cameras.main;
    const { w, h } = this.worldSize();
    cam.setBounds(0, 0, w, h);
    // 陆地包围盒
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const R = HEX_R * this.worldScale;
    for (const key of Object.keys(this.hexData)) {
      const t = this.byKey.get(key);
      if (!t) continue;
      const [px, py] = this.km2px(t.x, t.y);
      minX = Math.min(minX, px - R); maxX = Math.max(maxX, px + R);
      minY = Math.min(minY, py - R); maxY = Math.max(maxY, py + R);
    }
    const lb = { minX, minY, w: maxX - minX, h: maxY - minY };
    const margin = 0.94;
    this.initialZoom = Math.min(this.scale.width / lb.w, this.scale.height / lb.h) * margin;
    this.initialCenter = { x: (lb.minX + lb.maxX) / 2, y: (lb.minY + lb.maxY) / 2 };
    cam.setZoom(this.initialZoom);
    cam.centerOn(this.initialCenter.x, this.initialCenter.y);
  }

  focusCounty(code, zoom = 3.4) {
    const best = this.countyBest.get(code);
    if (!best) return null;
    const tile = this.byKey.get(best.key);
    if (!tile) return null;
    const [wx, wy] = this.km2px(tile.x, tile.y);
    const cam = this.cameras.main;
    cam.setZoom(zoom);
    cam.centerOn(wx, wy);
    return { key: best.key, wx, wy };
  }

  // ---- 标记：主城金圈 + 邻县 AI 红圈 ----
  drawGameMarkers() {
    this.markLayer.removeAll(true);
    if (!this.player) return;
    const lineWidth = () => Math.max(1.4, 2.6 / this.cameras.main.zoom);
    const drawRing = (code, color, label, sub) => {
      const best = this.countyBest.get(code);
      if (!best) return null;
      const tile = this.byKey.get(best.key);
      if (!tile) return null;
      const [px, py] = this.km2px(tile.x, tile.y);
      const R = HEX_R * this.worldScale * 0.96;
      const pts = [];
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 180) * (60 * i - 30);
        pts.push(new Phaser.Geom.Point(px + R * 1.1 * Math.cos(a), py + R * 1.1 * Math.sin(a)));
      }
      const g = this.add.graphics();
      g.lineStyle(lineWidth(), color, 0.95);
      g.strokePoints(pts, true);
      this.markLayer.add(g);
      if (label) {
        const fs = Math.max(11, Math.min(24, R * 0.36));
        const t1 = this.add.text(px, py - fs * 1.35, label, {
          fontFamily: 'PingFang SC, sans-serif', fontSize: `${Math.round(fs)}px`,
          color: '#' + color.toString(16).padStart(6, '0'),
          stroke: '#060d18', strokeThickness: fs * 0.22,
        }).setOrigin(0.5, 1);
        this.markLayer.add(t1);
        if (sub) {
          const t2 = this.add.text(px, py + fs * 1.0, sub, {
            fontFamily: 'PingFang SC, sans-serif', fontSize: `${Math.round(fs * 0.72)}px`,
            color: '#c8d8ea', stroke: '#060d18', strokeThickness: fs * 0.18,
          }).setOrigin(0.5, 0);
          this.markLayer.add(t2);
        }
      }
      return { px, py };
    };
    // 玩家主城：金色
    drawRing(this.player.countyCode, 0xffe9a3,
      `👑 ${this.player.countyName}`,
      `GDP ${this.player.fmtGdp()}`);
    // 邻县 AI：红/青
    for (const nb of this.player.neighbors) {
      drawRing(nb.code, 0xff8a80, nb.name, `GDP ${nb.gdp_yi >= 1000 ? Math.round(nb.gdp_yi) : nb.gdp_yi.toFixed(1)} 亿`);
    }
  }

  // ================= 游戏流程 =================

  /** 选主城开局长游戏（main.js HUD 调用） */
  startGame(countyCode) {
    const county = this.counties[countyCode];
    if (!county) return { ok: false, reason: 'county-not-found' };
    const nbCodes = neighborCodesOf(countyCode, this.hexData, this.countyBest);
    const neighbors = nbCodes.map(code => this.counties[code]).filter(Boolean).slice(0, 6);
    this.player = new PlayerState(county, { neighbors });
    this.player.dealCards();
    this.unlockableWonders = buildUnlockableWonders(this.wondersData, this.buildWonderIdx(), countyCode);
    this.drawGameMarkers();
    this.focusCounty(countyCode, 3.6);
    this.emit('evolution:started', { player: this.player.snapshot(), cardCount: this.player.pendingCards.length });
    return { ok: true, snapshot: this.player.snapshot() };
  }

  buildWonderIdx() {
    if (!this._wonderIdx) this._wonderIdx = buildWonderIndex(this.wondersData);
    return this._wonderIdx;
  }

  toggleCard(cardId) { return this.player?.toggleCard(cardId) || { ok: false, reason: 'no-game' }; }

  endTurn() {
    if (!this.player) return { ok: false, reason: 'no-game' };
    const r = this.player.endTurn();
    if (r.ok) {
      this.drawGameMarkers(); // GDP/AQI 数字变了 → 重画
      this.emit('evolution:turn', { result: r, player: this.player.snapshot() });
    }
    return r;
  }

  unlockWonder(wonderId) {
    if (!this.player) return { ok: false, reason: 'no-game' };
    const w = this.unlockableWonders.find(x => x.id === wonderId);
    if (!w) return { ok: false, reason: 'not-found' };
    const r = this.player.unlockWonder(w);
    if (r.ok) this.emit('evolution:wonder', { wonder: w, player: this.player.snapshot() });
    return r;
  }

  recruitUnit(unitId) {
    if (!this.player) return { ok: false, reason: 'no-game' };
    const u = UNITS.find(x => x.id === unitId);
    if (!u) return { ok: false, reason: 'not-found' };
    const r = this.player.recruitUnit(u);
    if (r.ok) this.emit('evolution:unit', { unit: u, player: this.player.snapshot() });
    return r;
  }

  exitGame() {
    this.player = null;
    this.markLayer.removeAll(true);
    this.emit('evolution:exited', {});
  }

  emit(type, detail) {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  }

  // ================= 自动化验收钩子 =================
  installHooks() {
    const api = {
      ready: true,
      startGame: (code) => this.startGame(code),
      endTurn: () => this.endTurn(),
      toggleCard: (id) => this.toggleCard(id),
      unlockWonder: (id) => this.unlockWonder(id),
      recruitUnit: (id) => this.recruitUnit(id),
      exitGame: () => this.exitGame(),
      focusCounty: (code, zoom) => this.focusCounty(code, zoom),
      hand: () => this.player?.pendingCards?.map(c => c.id) || [],
      selected: () => this.player?.selectedCards || [],
      cardCost: (id) => {
        const c = this.player?.pendingCards?.find(x => x.id === id);
        return c ? this.player.cardCost(c) : null;
      },
      state: () => this.player ? this.player.snapshot() : null,
      wonders: () => this.unlockableWonders.map(w => ({
        id: w.id, name: w.name, kind: w.kind, neighbor: w.neighbor,
        cultureCost: w.cultureCost, goldCost: w.goldCost, boosts: w.boosts,
      })),
      units: () => UNITS.map(u => ({ ...u })),
      boards: () => this.player ? buildLeaderboards(this.player) : null,
      DECISION_CARDS, UNITS,
    };
    window.__civgame = api;
  }
}
