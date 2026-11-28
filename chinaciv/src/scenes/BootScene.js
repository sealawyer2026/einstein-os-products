// BootScene（S2）：加载 data/hex_yields.json（2MB 级真实数据）后进入 HexMapScene
// 数据由 tools/build_yields.mjs 生成；加载失败在 DOM #status 上直接报错，不静默黑屏。
import * as Phaser from '../../vendor/phaser.esm.min.js';

export default class BootScene extends Phaser.Scene {
  constructor() { super('Boot'); }

  preload() {
    const status = document.getElementById('status');
    const setStatus = (t) => { if (status) status.textContent = t; };
    setStatus('载入真实数据（2863 县 / 5193 格）…');

    this.load.json('dataset', new URL('../../data/hex_yields.json', import.meta.url).href);
    this.load.json('wonders', new URL('../../data/wonders.json', import.meta.url).href);

    this.load.on('progress', (v) => setStatus(`载入数据 ${Math.round(v * 100)}%`));
    this.load.on('loaderror', (file) => {
      console.error('[Boot] load error', file?.src || file);
      setStatus('数据加载失败：' + (file?.src || 'hex_yields.json') + '（先运行 node tools/build_yields.mjs）');
      window.dispatchEvent(new CustomEvent('chinaciv:error', { detail: { message: '数据加载失败' } }));
    });
  }

  create() {
    const ds = this.cache.json.get('dataset');
    if (!ds) {
      this.add.text(640, 400, '数据未加载：请先运行 node tools/build_yields.mjs', {
        fontFamily: 'PingFang SC, monospace', fontSize: '18px', color: '#ff8a80',
      }).setOrigin(0.5);
      return;
    }
    this.registry.set('dataset', ds);
    this.registry.set('wonders', this.cache.json.get('wonders') || null);
    const status = document.getElementById('status');
    if (status) status.textContent = '渲染地图…';
    this.scene.start('HexMap');
  }
}
