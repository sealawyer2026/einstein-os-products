// ChinaCiv S2 主入口：Phaser 场景 + DOM HUD（透镜切换 / City View / 图例 / hover）
// 场景只负责画地图和发事件；DOM 面板在这里渲染，方便验收脚本直接读 DOM。
import * as Phaser from '../vendor/phaser.esm.min.js';
import BootScene from './scenes/BootScene.js';
import HexMapScene from './scenes/HexMapScene.js';
import EvolutionScene from './scenes/EvolutionScene.js';
import { LENSES, cssColor } from './yields.js';
import { initGameHUD } from './game/hud.js';

const $ = (id) => document.getElementById(id);
const lensBar = $('lens-bar');
const legendBar = $('legend-bar');
const legendName = $('legend-name');
const legendDesc = $('legend-desc');
const legendLow = $('legend-low');
const legendHigh = $('legend-high');
const panel = $('city-view');
const panelBody = $('cv-body');
const statusEl = $('status');
const hoverTip = $('hover-tip');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 1) => v == null ? '—' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const pct = (v) => v == null ? '—' : Math.round(v * 100) + '%';

const YIELD_META = [
  { key: 'gold', icon: '🪙', label: '金币', cls: 'g' },
  { key: 'food', icon: '🌾', label: '食物', cls: 'f' },
  { key: 'production', icon: '⚡', label: '生产力', cls: 'p' },
  { key: 'environment', icon: '🌿', label: '环境', cls: 'e' },
];

// ---------- 顶栏透镜按钮 ----------
const lensButtons = new Map();
for (const lens of LENSES) {
  const b = document.createElement('button');
  b.className = 'lens-btn';
  b.dataset.lens = lens.id;
  b.title = lens.desc;
  b.innerHTML = `<span class="ic">${lens.icon}</span>${esc(lens.name)}`;
  b.addEventListener('click', () => {
    const scene = getScene();
    if (scene) scene.setLens(lens.id);
  });
  lensBar.appendChild(b);
  lensButtons.set(lens.id, b);
}

function setActiveLens(id) {
  for (const [lid, b] of lensButtons) b.classList.toggle('active', lid === id);
  const lens = LENSES.find(l => l.id === id) || LENSES[0];
  legendName.textContent = lens.name;
  legendDesc.textContent = lens.desc;
  legendLow.textContent = lens.lowLabel || '低';
  legendHigh.textContent = lens.highLabel || '高';
  const n = lens.palette.length;
  legendBar.style.background = 'linear-gradient(90deg,' +
    lens.palette.map((c, i) => `${cssColor(c)} ${(i / (n - 1) * 100).toFixed(1)}%`).join(',') + ')';
}

// ---------- 事件：场景 → DOM ----------
window.addEventListener('chinaciv:ready', (e) => {
  statusEl.hidden = true;
  const d = e.detail || {};
  console.log('[ChinaCiv] ready', d.counties, 'counties /', d.hexes, 'hexes', d.lastBake);
  setActiveLens(d.lens || 'composite');
});

window.addEventListener('chinaciv:error', (e) => {
  statusEl.hidden = false;
  statusEl.style.color = '#ff8a80';
  statusEl.textContent = '⚠ ' + (e.detail?.message || '加载失败');
});

window.addEventListener('chinaciv:lens', (e) => {
  setActiveLens(e.detail?.id || 'composite');
});

window.addEventListener('chinaciv:select', (e) => {
  const detail = e.detail;
  if (!detail) { panel.hidden = true; panelBody.innerHTML = ''; return; }
  renderPanel(detail);
});

window.addEventListener('chinaciv:hover', (e) => {
  const d = e.detail;
  if (!d) { hoverTip.hidden = true; return; }
  hoverTip.hidden = false;
  hoverTip.innerHTML = `<b>${esc(d.name)}</b><span>${esc(d.city || '')} · 综合 ${fmt(d.composite, 2)}</span>`;
  hoverTip.style.left = mouse.x + 'px';
  hoverTip.style.top = mouse.y + 'px';
});

const mouse = { x: 0, y: 0 };
window.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
window.addEventListener('pointerleave', () => { hoverTip.hidden = true; });

// ---------- City View 面板 ----------
function qualityNote(metric, q, county) {
  if (q === 'fallback') return metric === 'gold' ? '县级 GDP 缺失，按兜底 2 档渲染' :
    metric === 'food' ? '人口/面积缺失，按兜底 3 档渲染' :
    metric === 'production' ? '人均 GDP 缺失，按兜底 3 档渲染' : 'AQI 缺失，按中性 6 档渲染';
  if (q === 'partial') return '面积缺失，食物仅按人口规模估算';
  return '';
}

function sourceLine(detail) {
  const c = detail.county;
  const bits = [];
  if (c.gdp_yi == null) bits.push('GDP：缺失');
  else if (c.gdp_source === 'supplement') bits.push('GDP：联合资信 2024 各区表（直辖市补缺）');
  else if (c.gdp_source === 'supplement2') bits.push('GDP：红黑 gdpsrnd 主表回填（S3 强县补缺）');
  else if (c.gdp_source === 'county') bits.push('GDP：县级源 hongheiku 汇编');
  else bits.push('GDP：来源未标注');
  bits.push(c.pop_year === 2020 ? '人口：七普 2020' : `人口：${c.pop_year || '?'} 常住`);
  bits.push(c.aqi != null ? `AQI：CNEMC ${c.aqi_date || ''}（城市级）` : 'AQI：缺失');
  if (c.area_source === 'geojson') bits.push('面积：县界 GeoJSON 测算');
  return bits.join(' · ');
}

// ---- S3 GDP 趋势（如有多年份：迷你柱状图 + 年份标签） ----
function trendSection(c) {
  const h = c.gdp_history;
  if (!h || Object.keys(h).length < 2) return '';
  const years = Object.keys(h).sort();
  const vals = years.map(y => h[y]);
  const max = Math.max(...vals);
  const bars = years.map((y, i) => {
    const hh = Math.max(6, Math.round(vals[i] / max * 46));
    const isLatest = i === years.length - 1;
    return `<div class="trend-bar"><i style="height:${hh}px" class="${isLatest ? 'latest' : ''}"></i>
      <b>${y.slice(2)}</b><em>${fmt(vals[i], vals[i] >= 1000 ? 0 : 1)}</em></div>`;
  }).join('');
  const growth = vals.length >= 2 && vals[vals.length - 2] > 0
    ? ((vals[vals.length - 1] / vals[vals.length - 2] - 1) * 100).toFixed(1) + '%' : null;
  return `
    <div class="cv-section">GDP 趋势（亿元）${growth ? ` · 较上年 <b class="${growth.startsWith('-') ? 'neg' : 'pos'}">${growth}</b>` : ''}</div>
    <div class="trend-row">${bars}</div>`;
}

function renderPanel(detail) {
  const c = detail.county;
  const y = c.yields || {};
  const q = y.quality || {};
  const isSecondary = detail.dominant && c.code !== detail.dominant.code;

  const cells = [
    {
      label: 'GDP', value: c.gdp_yi == null ? '—' : `${fmt(c.gdp_yi, c.gdp_yi >= 1000 ? 0 : 1)} 亿元`,
      em: c.gdp_yi == null ? '县级 GDP 缺失' : `${c.gdp_year || '?'} · ${c.gdp_source === 'supplement' ? '直辖市补充源' : '县级GDP源'}`,
      cls: c.gdp_source === 'supplement' ? 'supp' : (c.gdp_yi == null ? 'est' : ''),
    },
    {
      label: '人口', value: c.pop_wan == null ? '—' : `${fmt(c.pop_wan, 2)} 万人`,
      em: c.pop_wan == null ? '人口缺失' : (c.pop_year === 2020 ? '2020 七普' : `${c.pop_year || '?'} 常住`),
    },
    {
      label: '面积', value: c.area_km2 == null ? '—' : `${fmt(c.area_km2, 1)} km²`,
      em: c.area_source === 'geojson' ? '县界测算' : (c.area_source === 'gdp_source' ? '县级源' : '缺失'),
      cls: c.area_source === 'geojson' ? 'est' : '',
    },
    {
      label: '人口密度', value: c.density == null ? '—' : `${fmt(c.density, 0)} 人/km²`,
      em: '人口 ÷ 面积',
    },
    {
      label: 'AQI · 昨日', value: c.aqi == null ? '—' : `${c.aqi} ${c.aqi_level || ''}`,
      em: c.aqi_city ? `${c.aqi_city} · ${c.aqi_date || ''}` : '城市数据缺失',
    },
    {
      label: '人均 GDP', value: c.per_capita == null ? '—' : `${fmt(c.per_capita / 1e4, 1)} 万元`,
      em: 'GDP ÷ 人口',
    },
  ];

  const yieldRows = YIELD_META.map(m => {
    const v = y[m.key];
    const note = qualityNote(m.key, q[m.key], c);
    return `<div class="yield-row ${m.cls}" title="${esc(m.label)} ${v}/12${note ? ' · ' + esc(note) : ''}">
      <span class="yi">${m.icon}</span><span class="yn">${m.label}</span>
      <span class="yb"><i style="width:${(v / 12 * 100).toFixed(1)}%"></i></span>
      <span class="yv">${v}</span>
    </div>${note ? `<div class="yield-note">${esc(note)}</div>` : ''}`;
  }).join('');

  const chips = [];
  if (isSecondary) {
    chips.push({ code: detail.dominant.code, name: detail.dominant.name, share: detail.dominantShare, active: false });
  }
  for (const o of detail.others || []) {
    if (o.code === c.code) continue;
    chips.push({ code: o.code, name: o.name, share: o.share, active: false });
  }
  const chipHtml = chips.length ? `
    <div class="cv-section">本格其他县（点击查看）</div>
    <div class="cv-chips">${chips.map(ch => `<button class="chip" data-code="${esc(ch.code)}" data-hex="${esc(detail.hexKey)}">${esc(ch.name)} ${pct(ch.share)}</button>`).join('')}</div>
  ` : '';

  const shareText = isSecondary
    ? `本格主归属 <b>${esc(detail.dominant.name)}</b>；当前查看 <b>${esc(c.name)}</b> 占 ${pct(detail.share)}（多县格）`
    : `本格归属 <b>${esc(c.name)}</b> ${pct(detail.share)}`;

  // ---- S3 奇观列表（该县奇观 + 评选依据；本格其他县的奇观不在此列，点击 chips 下钻） ----
  const wLines = detail.wonders ? detail.wonders.list : [];
  const wonderSection = wLines.length ? `
    <div class="cv-section">⭐ 奇观（${wLines.length}）</div>
    ${wLines.map(x => `
      <div class="wonder-row">
        <span class="wi">${esc(x.icon)}</span>
        <span class="wn"><b>${esc(x.name)}</b>
          <em>${esc(x.label)}${x.grade && x.grade !== x.label ? ' · ' + esc(x.grade) : ''}${x.disciplineCount != null ? ' · 一流学科 ' + x.disciplineCount : ''}${x.year && x.kind !== 'academy' ? ' · ' + esc(x.year) + ' 年评定' : ''}</em>
          <em class="basis">${esc(x.basis)}</em>
        </span>
      </div>`).join('')}
  ` : (detail.tileWonder ? `
    <div class="cv-section">⭐ 奇观</div>
    <div class="wonder-row"><span class="wi">${esc(detail.tileWonder.icon)}</span>
      <span class="wn"><b>${esc(detail.tileWonder.name)}</b><em>${esc(detail.tileWonder.label)}（本格主归属县，点击主县查看详情）</em></span>
    </div>
  ` : '');

  panelBody.innerHTML = `
    <div class="cv-kicker">CITY VIEW · 县级</div>
    <div class="cv-title">${esc(c.name)}</div>
    <div class="cv-sub">${esc(c.province || '')} · ${esc(c.city || '')} · 县码 ${esc(c.code)}</div>

    <div class="cv-score">
      <b>${fmt(y.composite, 2)}</b><small>/ 12 综合评分</small>
      <span class="bar">金币${y.gold} · 食物${y.food} · 生产力${y.production} · 环境${y.environment}</span>
    </div>

    <div class="cv-grid">
      ${cells.map(cell => `<div class="cv-cell"><label>${cell.label}</label><b>${cell.value}</b><em class="${cell.cls || ''}">${esc(cell.em)}</em></div>`).join('')}
    </div>

    <div class="cv-section">四大 YIELD（1–12 档）</div>
    ${yieldRows}

    ${wonderSection}

    ${trendSection(c)}

    <div class="cv-hex">
      ${shareText}<br>
      格 <b>${esc(detail.hexKey)}</b> · ${detail.lon.toFixed(2)}°E ${detail.lat.toFixed(2)}°N · 本县 ${c.n_hexes || 0} 格 / 参与 ${c.share_hexes || 0} 格
    </div>
    ${chipHtml}
    <div class="cv-note">${esc(sourceLine({ county: c }))}<br>示意性数据可视化，非精确行政区划图。</div>
  `;
  panel.hidden = false;
  for (const btn of panelBody.querySelectorAll('.chip')) {
    btn.addEventListener('click', () => {
      const scene = getScene();
      if (scene) scene.selectCountyInHex(btn.dataset.hex, btn.dataset.code);
    });
  }
}

$('cv-close').addEventListener('click', () => {
  const scene = getScene();
  if (scene) scene.clearSelection();
  else { panel.hidden = true; }
});

// ---------- 视角按钮 ----------
for (const btn of document.querySelectorAll('#jumps button')) {
  btn.addEventListener('click', () => {
    const scene = getScene();
    if (!scene) return;
    const code = btn.dataset.jump;
    if (code === 'country') scene.resetView();
    else scene.openCounty(code, code === '510107' ? 2.6 : 3.6);
  });
}

// ---------- 键盘 ----------
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const scene = getScene();
    if (scene) scene.clearSelection();
    return;
  }
  const n = Number(e.key);
  if (n >= 1 && n <= LENSES.length) {
    const scene = getScene();
    if (scene) scene.setLens(LENSES[n - 1].id);
  }
});

function getScene() {
  return window.__phaserGame?.scene?.getScene('HexMap') || null;
}

// ---------- 启动 ----------
window.CHINACIV = { version: 'S2-render', bootedAt: Date.now() };

const config = {
  type: Phaser.AUTO,
  width: 1280,
  height: 800,
  parent: 'game',
  backgroundColor: '#070c16',
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: [BootScene, HexMapScene, EvolutionScene],
};

window.__phaserGame = new Phaser.Game(config);
setActiveLens('composite');

// ---- S4-PLUS：文明演化模式（游戏 HUD 独立模块，与观察模式互斥切换） ----
initGameHUD({
  onEnterGame() {
    // 进游戏：隐藏观察态面板
    panel.hidden = true;
    document.getElementById('legend').style.display = 'none';
    document.getElementById('jumps').style.display = 'none';
  },
  onExitGame() {
    document.getElementById('legend').style.display = '';
    document.getElementById('jumps').style.display = '';
  },
});
