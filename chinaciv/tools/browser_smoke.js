#!/usr/bin/env node
/**
 * ChinaCiv 浏览器冒烟测试（零依赖，Node 26+ 内置 WebSocket/CDP）
 *
 * S0 基础验收：页面无 JS 错误 / Phaser 启动 / 六边形烘焙 / FPS
 * S2 扩展验收：
 *   ① 数据加载（2863 县 / 5193 格）
 *   ② 9 个透镜按钮 + 5 个必需透镜切换（GDP/人口/AQI/人均GDP/综合）
 *   ③ 真实点击六边形 → City View 面板出现真实县数据（北京西城 / 6038 亿）
 *   ④ 多县格下钻（深圳南山，非主归属县）
 *   ⑤ 截图落盘 verify/screenshots/
 *
 * 用法：
 *   node tools/browser_smoke.js [url] [--cdp-port=9223] [--screenshot-dir=verify/screenshots]
 * 前置：Chrome headless 开 CDP 端口（见 README）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const full = args.includes('--full');
const CDP_PORT = Number((args.find(a => a.startsWith('--cdp-port=')) || '').split('=')[1]) || 9223;
const SHOT_DIR = path.resolve(ROOT,
  (args.find(a => a.startsWith('--screenshot-dir=')) || '').split('=')[1] || 'verify/screenshots');
const url = args.find(a => a.startsWith('http')) ||
  (full ? 'http://localhost:8137/src/index.html?full=1' : 'http://localhost:8137/src/index.html');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getJsonTargets() {
  const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  const text = await r.text();
  if (text.trimStart().startsWith('<')) {
    throw new Error('CDP /json/list returned HTML — 端口不对？');
  }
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
      } else if (msg.method) {
        events.push(msg);
      }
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
        errors.push((d.exception?.description || d.text || 'unknown').slice(0, 500));
      }
      if (ev.method === 'Log.entryAdded' && ev.params.entry.level === 'error') {
        const u = ev.params.entry.url || '';
        // Chrome 自身的 .well-known 探测 404 不算应用错误
        if (!u.includes('.well-known/appspecific')) {
          errors.push('[console] ' + ev.params.entry.text.slice(0, 400) + (u ? ' @' + u : ''));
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

  // 先导航到空白页并清掉 Chrome 缓冲的旧 Log/异常，避免上一轮页面的 404 污染本轮
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(400);
  cdp.events.length = 0;
  errors.length = 0;
  await cdp.send('Page.navigate', { url });

  // 等数据加载 + 场景 ready（2MB JSON + 20k 格烘焙，headless 给足 20s）
  let ready = false;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    ready = await evalJs('!!(window.__chinaciv && window.__chinaciv.ready === true)').catch(() => false);
    if (ready) break;
  }

  const report = { url, ready, shots: [] };
  report.phaser = await evalJs('!!(window.__phaserGame && window.__phaserGame.renderer)');
  report.canvasPresent = await evalJs("!!document.querySelector('#game canvas')");
  report.version = await evalJs('window.__chinaciv?.version || null');
  report.dataset = await evalJs('window.__chinaciv ? { counties: __chinaciv.counties, landTiles: __chinaciv.landTiles, tileCount: __chinaciv.tileCount, lensCount: __chinaciv.lensList.length } : null');
  report.lensList = await evalJs('window.__chinaciv ? __chinaciv.lensList.map(l => l.id) : []');
  report.lensButtons = await evalJs("document.querySelectorAll('#lens-bar .lens-btn').length");
  report.initialBake = await evalJs('window.__chinaciv?.lastBake() || null');
  report.fps = await evalJs(`new Promise(res => {
    let n = 0; const t0 = performance.now();
    const tick = () => { n++; if (performance.now() - t0 < 1500) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t0) / 1000))); };
    requestAnimationFrame(tick);
  })`);

  // ① 首个总览截图
  if (ready) {
    await sleep(400);
    report.shots.push(await screenshot('s2-overview-composite.png'));
  }

  // ② 5 个必需透镜切换（+ 金币）；验证重烘焙与颜色分档
  const REQUIRED_LENSES = ['gdp', 'pop', 'aqi', 'gdppc', 'composite', 'gold'];
  report.lensSwitch = [];
  if (ready) {
    for (const id of REQUIRED_LENSES) {
      const before = await evalJs('__chinaciv.bakeGeneration()');
      const ok = await evalJs(`__chinaciv.setLens(${JSON.stringify(id)})`);
      await sleep(450);
      const bake = await evalJs('__chinaciv.lastBake()');
      const activeBtn = await evalJs("document.querySelector('#lens-bar .lens-btn.active')?.dataset.lens || null");
      report.lensSwitch.push({
        id, set: ok, generationBefore: before, generationAfter: bake?.generation,
        lens: bake?.lens, distinctColors: bake?.distinctColors, activeBtn,
      });
      if (id === 'pop' || id === 'gdp' || id === 'aqi') {
        report.shots.push(await screenshot(`s2-lens-${id}.png`));
      }
    }
    await evalJs("__chinaciv.setLens('composite')");
    await sleep(350);
  }

  // ③ 真实鼠标点击：定位西城 → 点画布中心 → 读 DOM 面板
  report.click = null;
  if (ready) {
    const pos = await evalJs("__chinaciv.focusCounty('110102', 4.2)");
    await sleep(500);
    const rect = await evalJs(`(() => {
      const c = document.querySelector('#game canvas');
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    if (pos && rect) {
      const gameW = await evalJs('window.__phaserGame.scale.width');
      const gameH = await evalJs('window.__phaserGame.scale.height');
      const cx = rect.left + pos.sx / gameW * rect.width;
      const cy = rect.top + pos.sy / gameH * rect.height;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
      await sleep(700);
      const panel = await evalJs(`(() => {
        const p = document.getElementById('city-view');
        const title = document.querySelector('#cv-body .cv-title')?.textContent || null;
        const text = document.getElementById('cv-body')?.innerText || '';
        return { hidden: p.hidden, title, text: text.slice(0, 1200) };
      })()`);
      report.click = {
        target: '110102 西城区', pos, css: { x: Math.round(cx), y: Math.round(cy) },
        panelHidden: panel.hidden, title: panel.title,
        hasGdp: panel.text.includes('6,038') || panel.text.includes('6038'),
        hasYields: panel.text.includes('金币') && panel.text.includes('生产力'),
        hasAqi: panel.text.includes('AQI'),
        panelText: panel.text.slice(0, 500),
      };
      report.shots.push(await screenshot('s2-city-xicheng.png'));
    }
  }

  // ④ 多县格下钻：深圳南山（不主归属任何格，占 Shenzhen 格 25.4%）
  report.secondary = null;
  if (ready) {
    const r = await evalJs("__chinaciv.openCounty('440305', 4.0)");
    await sleep(600);
    const panel = await evalJs(`(() => {
      const p = document.getElementById('city-view');
      return {
        hidden: p.hidden,
        title: document.querySelector('#cv-body .cv-title')?.textContent || null,
        text: (document.getElementById('cv-body')?.innerText || '').slice(0, 1000),
      };
    })()`);
    report.secondary = {
      open: r, title: panel.title, hidden: panel.hidden,
      hasGdp: panel.text.includes('10,102') || panel.text.includes('10102'),
      mentionsMulti: panel.text.includes('多县格') || panel.text.includes('本格主归属'),
      text: panel.text.slice(0, 450),
    };
    report.shots.push(await screenshot('s2-city-nanshan.png'));
  }

  // ⑤ 回到全国视图，收一张最终图
  report.resetHidesPanel = null;
  if (ready) {
    await evalJs('__chinaciv.resetView()');
    await sleep(500);
    report.resetHidesPanel = await evalJs("document.getElementById('city-view').hidden");
    report.shots.push(await screenshot('s2-overview-final.png'));
  }

  clearInterval(evLoop);
  cdp.close();

  const lensOk = report.lensSwitch?.length >= 5 &&
    report.lensSwitch.filter(x => x.set && x.distinctColors > 3 && x.activeBtn === x.id).length >= 5;
  const clickOk = report.click && !report.click.panelHidden && report.click.title === '西城区' && report.click.hasGdp;
  const secondaryOk = report.secondary && !report.secondary.hidden && report.secondary.title === '南山区' && report.secondary.hasGdp;
  const pass = report.phaser && report.canvasPresent && report.ready &&
    report.dataset && report.dataset.counties >= 2800 && report.dataset.landTiles >= 5000 &&
    report.lensButtons === 9 && lensOk && clickOk && secondaryOk &&
    report.resetHidesPanel === true &&
    report.fps >= 45 && errors.length === 0;

  console.log('=== ChinaCiv browser smoke (S2) ===');
  console.log(JSON.stringify(report, null, 2));
  console.log('JS errors:', errors.length ? errors : 'none');
  console.log('PASS' , {
    phaser: report.phaser, ready: report.ready, dataset: report.dataset,
    lensOk, clickOk, secondaryOk, fps: report.fps,
  });
  console.log(pass ? 'PASS' : 'FAIL');
  process.exit(pass ? 0 : 1);
}

main().catch(e => { console.error('SMOKE_ERROR', e); process.exit(3); });
