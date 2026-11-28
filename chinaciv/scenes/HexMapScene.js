// HexMapScene（S2）：真实数据渲染层
//   S0 = 六边形数学 + RenderTexture 烘焙骨架
//   S2 = data/hex_yields.json（2863 县 / 5193 格）× 9 个数据透镜 × City View 面板
//
// 渲染策略（延续 S0 结论）：
//   静态地图层（海/陆/县色/格线）一次性画进 RenderTexture；镜头拖拽缩放零重绘。
//   切换透镜只重烘焙一次（~百毫秒），不重建 tile 对象。
import * as Phaser from '../../vendor/phaser.esm.min.js';
import { generateGrid, hexCorners, kmToAxial, axialKey, HEX_R } from '../hexgrid.js';
import { LENSES, LENS_BY_ID, lensValue, rampColor, cssColor } from '../yields.js';
import { buildWonderIndex, wondersForTiles } from '../wonders.js';

const BAKE_KEY = 'terrain-bake';
const SEA_COLOR = 0x0a1424;
const SEA_LINE = 0x101e33;
const NO_DATA_COLOR = 0x2a3242;

export default class HexMapScene extends Phaser.Scene {
  constructor() { super('HexMap'); }

  create() {
    const ds = this.registry.get('dataset');
    if (!ds || !ds.hexes) {
      console.error('[HexMap] dataset missing');
      window.dispatchEvent(new CustomEvent('chinaciv:error', { detail: { message: '数据未加载' } }));
      return;
    }
    this.ds = ds;
    this.counties = ds.counties || {};
    this.hexData = ds.hexes || {};
    this.stats = ds.meta?.stats || {};
    this.lens = 'composite';
    this.wondersData = this.registry.get('wonders') || null;
    this.wonderIdx = buildWonderIndex(this.wondersData);

    const params = new URLSearchParams(location.search);
    this.maxTex = params.has('hires') ? 4096 : 2048;
    this.tiles = generateGrid();
    this.byKey = new Map(this.tiles.map(t => [t.key, t]));
    this.buildCountyBestHex();

    this.worldScale = 3;
    this.bounds = this.computeBounds();
    this.worldScale = this.fitWorldScale();
    this.bounds = this.computeBounds();

    this.landBounds = this.computeLandBounds();
    this.bakeTerrain();
    this.drawWonderMarkers();
    this.setupCamera();
    this.setupInput();
    this.setupHUD();
    this.installHooks();

    // 首帧后广播 ready（DOM 面板已挂好监听）
    this.time.delayedCall(60, () => {
      window.dispatchEvent(new CustomEvent('chinaciv:ready', {
        detail: {
          counties: Object.keys(this.counties).length,
          hexes: Object.keys(this.hexData).length,
          lens: this.lens,
          lastBake: this.lastBake,
          meta: this.ds.meta,
        },
      }));
      window.dispatchEvent(new CustomEvent('chinaciv:lens', {
        detail: { id: this.lens, lens: LENS_BY_ID[this.lens] },
      }));
    });
  }

  // 每个县「最能代表它」的一格：优先归属格，其次 share 最大的多县格。
  buildCountyBestHex() {
    this.countyBest = new Map();
    for (const [key, d] of Object.entries(this.hexData)) {
      const cur = this.countyBest.get(d.county);
      if (!cur || (d.share ?? 0) > (cur.share ?? 0)) {
        this.countyBest.set(d.county, { key, share: d.share ?? 1, dominant: true });
      }
      for (const [oc, os] of d.others || []) {
        const old = this.countyBest.get(oc);
        if (!old || old.dominant === false && os > (old.share ?? 0)) {
          this.countyBest.set(oc, { key, share: os, dominant: false });
        }
      }
    }
  }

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
    // 直接解出「烘焙纹理尽量大但不超上限」的缩放，避免 0.5 倍台阶把 2048 浪费成 1100
    const wSpan = (this.bounds.maxX - this.bounds.minX) + HEX_R * 4;
    const hSpan = (this.bounds.maxY - this.bounds.minY) + HEX_R * 4;
    const target = this.maxTex * 0.97;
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

  // ---- 核心：一次性烘焙当前透镜的地图 ----
  bakeTerrain() {
    const t0 = performance.now();
    const lens = LENS_BY_ID[this.lens] || LENSES[0];
    const g = this.make.graphics({ x: 0, y: 0 }, false);
    const R = HEX_R * this.worldScale * 0.96;
    const colorCounts = new Map();
    const pt = (x, y) => new Phaser.Geom.Point(x, y);

    // 1) 海洋底色（整张网格，深蓝六边形铺底）
    for (const t of this.tiles) {
      const [px, py] = this.km2px(t.x, t.y);
      const pts = hexCorners(px, py, R).map(p => pt(p[0], p[1]));
      g.fillStyle(SEA_COLOR, 1);
      g.fillPoints(pts, true);
      g.lineStyle(0.4, SEA_LINE, 0.5);
      g.strokePoints(pts, true);
    }

    // 2) 陆地外发光（让中国轮廓从海面浮起来）
    for (const key of Object.keys(this.hexData)) {
      const t = this.byKey.get(key);
      if (!t) continue;
      const [px, py] = this.km2px(t.x, t.y);
      const pts = hexCorners(px, py, R * 1.16).map(p => pt(p[0], p[1]));
      g.fillStyle(0x143a4a, 0.55);
      g.fillPoints(pts, true);
    }

    // 3) 陆地：按当前透镜着色
    let land = 0, missing = 0;
    for (const [key, d] of Object.entries(this.hexData)) {
      const t = this.byKey.get(key);
      const c = this.counties[d.county];
      if (!t) continue;
      let color = NO_DATA_COLOR;
      if (c) {
        const tv = lensValue(d, c, this.lens, this.stats);
        if (tv != null) color = rampColor(lens.palette, tv);
        else missing++;
      } else {
        missing++;
      }
      land++;
      colorCounts.set(color, (colorCounts.get(color) || 0) + 1);
      const [px, py] = this.km2px(t.x, t.y);
      const pts = hexCorners(px, py, R).map(p => pt(p[0], p[1]));
      g.fillStyle(color, 1);
      g.fillPoints(pts, true);
      g.lineStyle(0.55, 0x050b16, 0.42);
      g.strokePoints(pts, true);
    }

    const { w, h } = this.worldSize();
    if (this.terrain) { this.terrain.destroy(); this.terrain = null; }
    if (this.textures.exists(BAKE_KEY)) this.textures.remove(BAKE_KEY);
    const rt = this.add.renderTexture(0, 0, w, h).setOrigin(0, 0);
    rt.draw(g);
    rt.saveTexture(BAKE_KEY);
    rt.destroy();
    g.destroy();
    this.terrain = this.add.image(0, 0, BAKE_KEY).setOrigin(0, 0).setDepth(0);

    this.bakeGen = (this.bakeGen || 0) + 1;
    this.lastBake = {
      generation: this.bakeGen,
      lens: this.lens, ms: Math.round(performance.now() - t0),
      width: w, height: h, land, missing, distinctColors: colorCounts.size,
    };
    console.log('[HexMap] bake', JSON.stringify(this.lastBake));
  }

  // 陆地包围盒（不含海域），初始视角按陆地适配，让中国填满画面而不是缩在海洋中间
  computeLandBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const R = HEX_R * this.worldScale;
    for (const key of Object.keys(this.hexData)) {
      const t = this.byKey.get(key);
      if (!t) continue;
      const [px, py] = this.km2px(t.x, t.y);
      minX = Math.min(minX, px - R); maxX = Math.max(maxX, px + R);
      minY = Math.min(minY, py - R); maxY = Math.max(maxY, py + R);
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  setupCamera() {
    const cam = this.cameras.main;
    const { w, h } = this.worldSize();
    cam.setBounds(0, 0, w, h);
    const lb = this.landBounds;
    const margin = 0.94; // 陆地四周留 6% 呼吸位
    this.initialZoom = Math.min(this.scale.width / lb.w, this.scale.height / lb.h) * margin;
    this.initialCenter = { x: (lb.minX + lb.maxX) / 2, y: (lb.minY + lb.maxY) / 2 };
    this.resetView(false);
  }

  resetView(dispatch = true) {
    const cam = this.cameras.main;
    cam.setZoom(this.initialZoom);
    cam.centerOn(this.initialCenter.x, this.initialCenter.y);
    this.clearSelection(dispatch);
    if (dispatch) window.dispatchEvent(new CustomEvent('chinaciv:view', { detail: { mode: 'country' } }));
  }

  // ---- S3 奇观标注：每县最高档奇观 → 挂在其代表格（星级图标 + 金色描边） ----
  drawWonderMarkers() {
    if (this.wonderLayer) { this.wonderLayer.destroy(true); this.wonderLayer = null; }
    if (!this.wonderIdx.size) return;
    const byTile = wondersForTiles(this.wonderIdx, this.countyBest);
    this.wonderByTile = byTile;
    this.wonderLayer = this.add.container(0, 0).setDepth(10);
    let n = 0;
    for (const [key, top] of byTile) {
      const tile = this.byKey.get(key);
      if (!tile) continue;
      const [px, py] = this.km2px(tile.x, tile.y);
      const R = HEX_R * this.worldScale * 0.96;
      // 金色细描边：奇观格在地图上一眼可辨
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      const pts = hexCorners(px, py, R * 1.06).map(p => new Phaser.Geom.Point(p[0], p[1]));
      g.lineStyle(Math.max(1.2, 2.4 / this.cameras.main.zoom), 0xffd166, 0.95);
      g.strokePoints(pts, true);
      this.wonderLayer.add(g);
      // 星标（随缩放定字号，保持可读）
      const fontSize = Math.max(11, Math.min(26, R * 0.42));
      const star = this.add.text(px, py - fontSize * 0.55, top.icon, {
        fontFamily: 'PingFang SC, Apple Color Emoji, Segoe UI Emoji, sans-serif', fontSize: `${Math.round(fontSize)}px`,
        color: '#ffd166', stroke: '#0a1220', strokeThickness: fontSize * 0.16,
      }).setOrigin(0.5);
      this.wonderLayer.add(star);
      n++;
    }
    this.wonderCount = n;
    console.log('[HexMap] wonder markers:', n, '/', byTile.size);
  }

  setWonderVisibility(visible) {
    if (this.wonderLayer) this.wonderLayer.setVisible(visible);
    this.wondersVisible = visible;
  }

  setupInput() {
    let dragging = false, moved = false, dragStart = { x: 0, y: 0 }, camStart = { x: 0, y: 0 };

    this.input.on('pointerdown', p => {
      dragging = true; moved = false;
      dragStart = { x: p.x, y: p.y };
      camStart = { x: this.cameras.main.scrollX, y: this.cameras.main.scrollY };
    });

    this.input.on('pointermove', p => {
      if (dragging) {
        if (Phaser.Math.Distance.Between(p.x, p.y, dragStart.x, dragStart.y) > 4) moved = true;
        if (!moved) return;
        const z = this.cameras.main.zoom;
        this.cameras.main.setScroll(
          camStart.x - (p.x - dragStart.x) / z,
          camStart.y - (p.y - dragStart.y) / z,
        );
        return;
      }
      // hover 提示（只在格变化时发 DOM 事件，省开销）
      const hit = this.pickAt(p.x, p.y);
      const key = hit?.tile?.key || null;
      if (key !== this.hoverKey) {
        this.hoverKey = key;
        if (hit) {
          const d = this.hexData[key];
          const c = d ? this.counties[d.county] : null;
          window.dispatchEvent(new CustomEvent('chinaciv:hover', {
            detail: c ? {
              name: c.name, city: c.city, composite: c.yields?.composite,
              sx: p.x, sy: p.y, hexKey: key,
            } : null,
          }));
        } else {
          window.dispatchEvent(new CustomEvent('chinaciv:hover', { detail: null }));
        }
      }
    });

    this.input.on('pointerup', p => {
      const wasDragging = dragging;
      dragging = false;
      if (wasDragging && Phaser.Math.Distance.Between(p.x, p.y, p.downX, p.downY) > 6) return;
      const hit = this.pickAt(p.x, p.y);
      if (hit) this.selectTile(hit.tile.key);
      else this.clearSelection();
    });

    // 滚轮缩放（以鼠标下的世界点为锚）
    this.input.on('wheel', (p, over, dx, dy) => {
      const cam = this.cameras.main;
      const factor = dy > 0 ? 0.9 : 1.1;
      const newZoom = Phaser.Math.Clamp(cam.zoom * factor, this.initialZoom * 0.8, 12);
      const before = cam.getWorldPoint(p.x, p.y);
      cam.setZoom(newZoom);
      const after = cam.getWorldPoint(p.x, p.y);
      cam.scrollX += before.x - after.x;
      cam.scrollY += before.y - after.y;
      this.redrawMarker();
    });
  }

  pickAt(sx, sy) {
    const cam = this.cameras.main;
    const wp = cam.getWorldPoint(sx, sy);
    const wx = wp.x, wy = wp.y;
    const kmx = (wx - this.bounds.pad) / this.worldScale + this.bounds.minX;
    const kmy = (wy - this.bounds.pad) / this.worldScale + this.bounds.minY;
    const { q, r } = kmToAxial(kmx, kmy);
    const key = axialKey(q, r);
    const tile = this.byKey.get(key);
    if (!tile) return null;
    // 精确判定：落在六边形内（避免方格包围盒误命中）
    if (!this.pointInHex(wx, wy, tile)) return null;
    return { tile, wx, wy };
  }

  pointInHex(px, py, tile) {
    const [cx, cy] = this.km2px(tile.x, tile.y);
    const R = HEX_R * this.worldScale;
    const w = R * 0.8660254;
    const dx = Math.abs(px - cx), dy = Math.abs(py - cy);
    if (dx > w || dy > R) return false;
    // pointy-top：|dy|<=R/2 时在矩形内；上半/下半三角再收一条斜边
    if (dy <= R * 0.5) return true;
    return dx + (dy - R * 0.5) / Math.sqrt(3) <= w;
  }

  selectTile(key, codeOverride = null) {
    const d = this.hexData[key];
    if (!d) { this.clearSelection(); return null; }
    const code = codeOverride || d.county;
    const c = this.counties[code];
    if (!c) { this.clearSelection(); return null; }
    const tile = this.byKey.get(key);
    const share = code === d.county
      ? (d.share ?? 1)
      : (d.others || []).find(([oc]) => oc === code)?.[1] ?? null;
    this.selected = { key, code };
    this.drawMarker(tile);
    const others = (d.others || []).map(([oc, s]) => ({
      code: oc, share: s, name: this.counties[oc]?.name || oc,
    }));
    const detail = {
      hexKey: key, q: tile.q, r: tile.r, lon: tile.lon, lat: tile.lat,
      share, dominantShare: d.share ?? 1,
      dominant: { code: d.county, name: this.counties[d.county]?.name || d.county, share: d.share ?? 1 },
      county: c, others, lens: this.lens,
      wonders: this.wonderIdx.get(code) ? {
        top: this.wonderIdx.get(code).top,
        list: this.wonderIdx.get(code).list,
      } : null,
      tileWonder: (this.wonderByTile && this.wonderByTile.get(key)) || null,
    };
    window.dispatchEvent(new CustomEvent('chinaciv:select', { detail }));
    return detail;
  }

  selectCountyInHex(key, code) {
    return this.selectTile(key, code);
  }

  clearSelection(dispatch = true) {
    this.selected = null;
    if (this.marker) { this.marker.destroy(); this.marker = null; }
    if (dispatch) window.dispatchEvent(new CustomEvent('chinaciv:select', { detail: null }));
  }

  drawMarker(tile) {
    if (!tile) return;
    if (this.marker) this.marker.destroy();
    const [px, py] = this.km2px(tile.x, tile.y);
    const R = HEX_R * this.worldScale * 1.01;
    const pts = hexCorners(px, py, R).map(p => new Phaser.Geom.Point(p[0], p[1]));
    const g = this.add.graphics().setDepth(20);
    g.fillStyle(0xffe9a3, 0.1);
    g.fillPoints(pts, true);
    g.lineStyle(Math.max(2, 4 / this.cameras.main.zoom), 0xffe9a3, 1);
    g.strokePoints(pts, true);
    this.marker = g;
  }

  redrawMarker() {
    if (!this.selected) return;
    const tile = this.byKey.get(this.selected.key);
    if (tile) this.drawMarker(tile);
  }

  // ---- 透镜切换 ----
  setLens(id) {
    if (!this.ds || !LENS_BY_ID[id] || id === this.lens) return false;
    this.lens = id;
    this.bakeTerrain();
    this.drawWonderMarkers();
    this.redrawMarker();
    window.dispatchEvent(new CustomEvent('chinaciv:lens', {
      detail: { id, lens: LENS_BY_ID[id], lastBake: this.lastBake },
    }));
    return true;
  }

  // ---- 定位 ----
  focusCounty(code, zoom = 3.2) {
    if (!this.ds) return null;
    const best = this.countyBest.get(code);
    if (!best) return null;
    const tile = this.byKey.get(best.key);
    if (!tile) return null;
    const [wx, wy] = this.km2px(tile.x, tile.y);
    const cam = this.cameras.main;
    cam.setZoom(zoom);
    cam.centerOn(wx, wy);
    return {
      code, key: best.key, share: best.share, dominant: best.dominant,
      sx: this.scale.width / 2, sy: this.scale.height / 2,
    };
  }

  openCounty(code, zoom = 3.2) {
    const pos = this.focusCounty(code, zoom);
    if (!pos) return null;
    const detail = this.selectTile(pos.key, code);
    return { ...pos, detail };
  }

  setupHUD() {
    this.fpsText = this.add.text(12, 64, '', {
      fontFamily: 'ui-monospace, SFMono-Regular, monospace', fontSize: '12px',
      color: '#9fe6ff', backgroundColor: '#050b16aa', padding: { x: 6, y: 3 },
    }).setScrollFactor(0).setDepth(100);
    this.time.addEvent({
      delay: 300, loop: true,
      callback: () => this.fpsText.setText(
        `FPS ${Math.round(this.game.loop.actualFps)}  |  ${LENS_BY_ID[this.lens]?.name || this.lens}` +
        `  |  陆格 ${this.lastBake?.land ?? 0}/${this.tiles.length}  |  zoom x${this.cameras.main.zoom.toFixed(2)}`,
      ),
    });
  }

  // ---- 自动化验收钩子 ----
  installHooks() {
    const api = {
      ready: true, version: 'S2',
      tileCount: this.tiles.length,
      landTiles: this.lastBake?.land ?? 0,
      counties: Object.keys(this.counties).length,
      lens: this.lens,
      lensList: LENSES.map(l => ({ id: l.id, name: l.name })),
      meta: this.ds.meta,
      fps: () => Math.round(this.game.loop.actualFps),
      lastBake: () => this.lastBake,
      bakeGeneration: () => this.bakeGen || 0,
      setLens: (id) => this.setLens(id),
      pick: (sx, sy) => {
        const h = this.pickAt(sx, sy);
        if (!h) return null;
        const d = this.hexData[h.tile.key];
        const c = d ? this.counties[d.county] : null;
        return { key: h.tile.key, county: d?.county || null, name: c?.name || null, gdp_yi: c?.gdp_yi ?? null };
      },
      selectAt: (sx, sy) => {
        const h = this.pickAt(sx, sy);
        if (!h) return null;
        const detail = this.selectTile(h.tile.key);
        return detail ? { key: h.tile.key, county: detail.county.code, name: detail.county.name, gdp_yi: detail.county.gdp_yi } : null;
      },
      focusCounty: (code, zoom) => this.focusCounty(code, zoom),
      openCounty: (code, zoom) => {
        const r = this.openCounty(code, zoom);
        return r ? { key: r.key, county: r.detail?.county?.code, name: r.detail?.county?.name, gdp_yi: r.detail?.county?.gdp_yi } : null;
      },
      selectCountyInHex: (key, code) => {
        const d = this.selectTile(key, code);
        return d ? { county: d.county.code, name: d.county.name } : null;
      },
      clear: () => this.clearSelection(),
      resetView: () => this.resetView(),
      countyBest: (code) => this.countyBest.get(code) || null,
      wonders: {
        count: this.wonderCount || 0,
        indexSize: this.wonderIdx.size,
        forCounty: (code) => this.wonderIdx.get(code) || null,
        forTile: (key) => (this.wonderByTile && this.wonderByTile.get(key)) || null,
        setVisibility: (v) => this.setWonderVisibility(v),
      },
      colorOf: (code) => {
        const best = this.countyBest.get(code);
        const d = best ? this.hexData[best.key] : null;
        const c = this.counties[code];
        if (!d || !c) return null;
        const tv = lensValue(d, c, this.lens, this.stats);
        return tv == null ? null : { t: tv, color: cssColor(rampColor(LENS_BY_ID[this.lens].palette, tv)) };
      },
      countiesSample: (codes) => codes.map(code => {
        const c = this.counties[code];
        return c ? { code, name: c.name, gdp_yi: c.gdp_yi, pop_wan: c.pop_wan, area_km2: c.area_km2, aqi: c.aqi, yields: c.yields, best: this.countyBest.get(code) || null } : null;
      }),
    };
    window.__chinaciv = api;
  }
}
