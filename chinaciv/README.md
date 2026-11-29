# ChinaCiv · 中国文明数据版

> 25km 六边形 × 全国县级行政区 × 公开数据文明语言化（对标 karpathy.ai/usaciv）
> 完整方案见 [PLAN.md](./PLAN.md) ｜ 状态：**S3 数据层③完成（2026-11-28）**：强县 GDP 补缺 + 奇观系统 + City View 升级

## 目录结构

```
china-civ-game/
├── PLAN.md              # 完整方案（29 数据源/映射规则/合规红线/9 会话拆分）
├── package.json         # Phaser 3.87（vendor 内置，无需 npm install 即可跑）
├── src/                 # Phaser 前端（纯 ES modules，无构建步骤）
│   ├── index.html       # 主入口（顶栏透镜 + City View 面板 + 图例）
│   ├── hex-prototype.html
│   ├── main.js          # 场景启动 + DOM HUD（透镜/面板/hover/视角）
│   ├── hexgrid.js       # 25km 六边形网格数学（axial，与 verify/hexgrid_py.py 同公式）
│   ├── yields.js        # ★S2 数据→yield 纯函数层（公式/县码解析/透镜/色阶）
│   └── scenes/          # BootScene / HexMapScene（RenderTexture 烘焙 + 透镜重绘）
├── vendor/
│   └── phaser.esm.min.js # Phaser 3.87 官方 ESM 包（实测可用版本）
├── tools/               # 数据管线
│   ├── serve.py         # 本地静态服务器（零依赖）
│   ├── download_basemap.py    # 县界 GeoJSON 下载器（民政部国家地名信息库）
│   ├── download_admin_codes.py # 行政区划主键表（民政部 xzqh 平台三级联动）
│   ├── build_county_area.py    # S2 县界 GeoJSON → 近似面积（补面积缺失）
│   ├── build_yields.mjs        # ★S2 数据编译：三源 + 归属 → data/hex_yields.json
│   └── browser_smoke.js # 无头浏览器冒烟测试（零依赖 CDP，含 S2 点击/透镜验收）
├── verify/              # 完整度自检（usaciv 最大教训的防烂尾机制）
│   ├── check_coverage.py
│   ├── check_data.py    # S1 三源覆盖率/主键对账
│   ├── hexgrid_py.py    # 网格公式 Python 侧复算
│   └── screenshots/     # S2 验收截图（overview / lens / city view）
├── tests/               # S2 单元测试（node --test）
│   ├── yields.test.mjs  # 公式/县码解析/归属/透镜 17 项
│   └── dataset.test.mjs # 真实数据集验收（西城/南山/覆盖率）
└── data/
    ├── admin_codes.json # 省市县三级主键表（2845 县，官方口径 2844）
    ├── census_county.json / gdp_county.json / aqi_city.json / hex_to_county.json
    ├── gdp_supplement.json # ★S2 补直辖市市辖区 GDP（北京/上海 32 区，单独标注来源）
    ├── county_area.json    # ★S2 县界测算面积（2853 县）
    ├── hex_yields.json     # ★S2 前端一次加载的编译产物（2863 县 / 5193 格）
    └── basemap/city/       # 按地级市分片的县界 GeoJSON
```

## 快速开始

```bash
# 0. 编译 S2 数据（修改公式/数据源后重跑；产物 data/hex_yields.json）
python3 tools/build_county_area.py   # 首次 / 县界更新后：GeoJSON → 县面积
python3 tools/fetch_strong_counties.py  # S3：356 强县 GDP 补缺（红黑 gdpsrnd 主表 → supplement2）
python3 tools/fetch_wonders.py       # S3：奇观数据（5A/红色/双一流/世界遗产 → wonders.json）
node tools/build_yields.mjs          # 三源 + 归属 + 面积 + 奇观准备 → hex_yields.json

# 1. 起本地服务器（零依赖）
python3 tools/serve.py
# → http://localhost:8137/src/index.html（S2 全国真实数据地图，14873 格 / 5193 有数据）

# 2. 单元测试 + 数据集验收（17 项）
node --test tests/

# 3. 浏览器冒烟测试（需要本机 Chrome，CDP 端口默认 9223）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --remote-debugging-port=9223 --user-data-dir=/tmp/chrome-chinaciv2 about:blank &
node tools/browser_smoke.js --cdp-port=9223   # S2：透镜切换 + 真实点击 + 面板 + 截图

# 4. 覆盖率自检 / 继续下载县界
python3 verify/check_coverage.py
python3 tools/download_basemap.py            # 全部 351 市（跳过已有）
```

## S3 验收结果（2026-11-28）：强县补缺 + 奇观 + 趋势

### ① 356 强县 GDP 补充解析（tools/fetch_strong_counties.py）

**根因**：S1 只走了 xianjirank 分类的 29 页（2713 页），且每页 li 结构不一；而全站真正稳定的机读入口是
「年度GDP收入汇总」主表 `hongheiku.com/gdpsrnd`（单页内嵌 8026 行 layui JSON，2023~2025 三年 × 2663 县）。S3 改抓主表。

**结果**：缺值 356 → **163**（补齐 **193** 县，全部带 gdp_year + 逐行 source_url）：

| 项 | 值 | 说明 |
|---|---|---|
| 补齐 | 193 | county-row 183（同省校验防同名：济南/枣庄市中区、沈阳/鞍山铁西区）+ strip 前缀 0 + 全国唯一名 4 + 市县级 4（东莞/中山/儋州/嘉峪关） |
| 如实缺 | 136 | 主表也未收录：西藏60 / 辽宁31 / 黑龙江19 / 新疆兵团8 等，misses 逐条列在 supplement2 |
| 越界孤儿 | 27 | 旧县码（5422xx 西藏旧码 / 3712xx 莱芜 / 6522xx 新疆旧码），无行政身份不补 |
| 覆盖率 | 2700/2863 = **94.3%** | 原 87.6% |

头部强县全部补齐：慈溪 3013.87 / 乐清 1940.57 / 滕州 1100.22 / 浏阳 1897.49 / 东莞 12760.2 / 中山 4260.56（亿元）。

### ② 奇观系统（tools/fetch_wonders.py → data/wonders.json）

| 奇观类型 | 规则（全部公开可查证） | 数量 |
|---|---|---|
| ⭐ 大奇观 | 中国世界遗产名录（文旅部 sjfw 数据页 44 文化/混合 + UNESCO/林草局核验 15 自然） | **59** |
| ⛰ 自然奇观 | 5A 自然类按评定年份 top34 | 34 |
| 🏛 人文奇观 | 5A 人文类按评定年份 top50 | 50 |
| 🎖 红色经典 | 文旅部红色旅游经典景区名录 | 265 |
| 🏰 书院 | 双一流 147 所按一流学科数排序 | 147 |
| 🛕 宗教名山 | 四大佛教名山 + 四大道教名山 | 8 |
| ⚡ 现代工程 | 官方重大工程名单核验 | 20 |

- 5A **358 条**（官方 zwfw 数据接口，含评定年份）+ 红色 300 条（265 挂县成功）
- 挂县：名称/地点含县名→县；仅地级市→首个市辖区；直辖市景点/跨省系列用 curated overrides（37+6 条可查证）；同名区跨省误配已修（上海普陀 vs 舟山普陀）
- **493 县有奇观**，地图上 461 个金边六边形 + 星标图标

### ③ City View 升级

- **奇观列表**：该县全部奇观 + 类型/评定年份/一流学科数 + 评选依据逐条标注
- **GDP 趋势**：有多年数据的县（2349 个）显示 2023→2025 迷你柱状图 + 同比增幅
- 奇观挂图：HexMapScene 每县取最高档奇观渲染（透镜切换后重绘）

### S3 探明的坑

1. **gdpsrnd 主表才是真正的县级 GDP 机读入口**：S1 的逐县页结构差异是伪命题——主表 1 页 = 8026 行，且三年可回溯（趋势）。
2. **文旅部 zwfw 数据接口分页**：`{directoryId, page(1-based), limit}`，pageSize 被服务端钳到 10（pageSize 参数无效），358 条 = 36 页循环。
3. **UNESCO 被 Cloudflare 全站拦截**（python UA/chrome headless 均 403 挑战页）→ 自然遗产 15 项改用文旅部 sjfw 数据页 + 林草局发布会实录交叉核验。
4. **同名区跨省**：普陀区（上海/舟山）、市中区（济南/枣庄/乐山）、铁西区（沈阳/鞍山）—— 同省校验 + WH overrides 双保险。
5. **嘉峪关/中山/东莞/儋州这类「市=县」**在 admin_codes 只有市码，挂县时直接用市码当县码（hex 库已按市码着色）。

截图：`verify/screenshots/s3-overview-markers.png`（全国奇观星标）、`s3-city-haidian.png`（海淀 24 奇观）、`s3-city-cixi-trend.png`（慈溪 GDP 趋势）、`s3-city-lhasa-wh.png`（拉萨布达拉宫 WH）。

## S2 验收结果（2026-11-27）：数据 → 游戏语言

### 验收对照

| 验收项 | 标准 | 实测 | 状态 |
|---|---|---|---|
| ① yields.js 单元测试 | 公式可验证 | **17 项全过**（金币/食物/生产力/环境/综合/县码/AQI/归属/透镜） | ✅ |
| ② localhost:8137 彩色地图 | 可见、可交互 | **2863 县 facts / 5193 格着色 / 9 个透镜 / 60fps**（headless 实测） | ✅ |
| ③ 点击六边形出真实县数据 | 县名 + GDP | 真实鼠标点击北京西城：**GDP 6,038 亿元（2024）/ 人口 110.62 万 / 面积 50.3 km² / AQI 96 良 / 金币12·食物3·生产力12·环境7** | ✅ |
| ④ 透镜切换生效 | ≥5 个可切换 | **9 个**：综合/金币/食物/生产力/环境/GDP/人口/AQI/人均GDP；每次重烘焙 generation+1 | ✅ |
| ⑤ 多县格下钻 | 归属县可查 | 深圳南山（不主归属任何格，占 25%）可从「本格其他县」chip 打开 | ✅ |

截图：`verify/screenshots/s2-overview-composite.png`、`s2-city-xicheng.png`、`s2-city-nanshan.png`、`s2-lens-{gdp,pop,aqi}.png`。

### S2 yield 公式（src/yields.js）

| Yield | 数据 | 公式 | 样例 |
|---|---|---|---|
| 🪙 金币 | 县级 GDP | `ln(gdp+1)` 归一，1 亿~6000 亿 → 1..12 档 | 西城 6038 亿 → 12；漠河 36 亿 → 5 |
| 🌾 食物 | 人口 + 面积（无农业数据代理） | 人口密度对数钟形（峰值 300 人/km²，σ=0.9）×0.75 + 人口规模 ln×0.25 | 华北农业县 → 10~11；西城 2.2 万人/km² → 3 |
| ⚡ 生产力 | 人均 GDP | `ln(人均GDP)` 归一，0.8 万~30 万元 → 1..12 | 西城 54.6 万 → 12；典型县 4.3 万 → 6 |
| 🌿 环境 | 城市 AQI（昨日日均） | AQI 20→12 档，180→1 档（线性反序） | 三亚 32 → 11；北京 96 → 7 |
| ★ 综合 | 四者加权 | 金币 35% + 生产力 25% + 食物 20% + 环境 20% | 西城 9.2；南山 9.25 |

### 数据质量与修正（S2 实际踩到的）

1. **S1 GDP 县码同名错配（已修 25 条）**：原数据按县名全国匹配，`长春朝阳区→北京朝阳 110105`、`南通通州区→北京通州 110112`、`鹤岗南山区→深圳南山 440305`。
   S2 改为「地级市上下文 → 最长县名后缀/包含 → 全国唯一名 → 原县码校验」四级解析，丢弃无法消歧的 73 条功能区记录。
2. **直辖市市辖区 GDP 缺失（已补 32 区）**：红黑人口库县级源不含北京/上海各区 → 新增 `data/gdp_supplement.json`（联合资信 2024 各区 GDP 表，转引各区统计公报），面板标注「直辖市补充源」，不覆盖原源。
3. **面积缺失（已补 2853 县）**：GDP 源只有 2640 县有面积 → `tools/build_county_area.py` 从县界 GeoJSON 等距圆柱 + shoelace 测算（西城 50.28 / 海淀 428.3 / 漠河 18331，误差约 ±2%），面板标注「县界测算」。
4. **25km 格与县级单元的尺度矛盾**：5193 格只够 2158 个县做主归属，705 个县（如深圳南山、上海静安部分）只作为多县格的次要 share 出现。
   Tile 按 share 最大县着色（按 S2 任务要求），但 City View 列出 `others` 并支持点击下钻，避免小城区数据不可达。
5. **AQI 是城市级**：338 国控城市昨日日均下放到县，面板标注「城市级」；三沙无国控站点，按缺失兜底。
6. **9/19 透镜**：S2 先上 9 个（任务要求 ≥5）。剩余 10 个（收入/学历/产业/灾害/信仰等）依赖 S3/S4 数据源，透镜注册表 `LENSES` 已按可扩展结构设计。

### S2 前端结构

- `src/scenes/HexMapScene.js`：一次烘焙静态层（海/陆/格线/县色），切透镜只重烘焙；相机拖拽/滚轮/点击全部走 `getWorldPoint` 精确拾取。
- `src/main.js`：DOM HUD（9 透镜按钮 / 图例 / 视角快捷键 / hover / City View 面板），场景通过 CustomEvent 解耦。
- 透镜切换自动更新图例渐变、tab 高亮、地图重绘；`window.__chinaciv` 暴露 `setLens / focusCounty / openCounty / selectAt / lastBake` 供自动化验收。

## S0 验收结果（2026-11-27）

| 验收项 | 标准 | 实测 | 状态 |
|---|---|---|---|
| ① Phaser 原型渲染 | 100 格 + 帧率正常 | 100 格 60fps；**全网格 8879 格也是 60fps**（RenderTexture 烘焙） | ✅ |
| ② 县界 GeoJSON | ≥10 市 | **343 市 / 2863 县**（全国县级覆盖率 100.7%，超验收线 30 倍） | ✅ |
| ③ 覆盖率报告 | 可运行输出 | `verify/check_coverage.py` PASS（含溯源三元组校验） | ✅ |

## 已探明的坑（S1 前必读）

1. **国家统计局区划代码页改版中**：`stats.gov.cn/sj/tjbz/tjyqhdmhcxhfdm/*` 全线 404 →
   主键表改用民政部 xzqh.mca.gov.cn/selectJson 三级联动接口（实测 2845 县 ≈ 官方 2844 口径）。
   PLAN 的「3400+」口径待 S1 与统计局新页对账。
2. **民政部县界接口直连 403**：必须带浏览器 UA + Referer，低频（1s/次）。
3. **县界库有同县多面重复记录**（如南京鼓楼区 Polygon+MultiPolygon 两条）→ 下载器已按县码去重。
4. **RenderTexture 烘焙纹理上限**：全国网格 worldScale 需自适应降采样（fitWorldScale，≤2048px 兼容最严环境）。
5. **Phaser 3.87 ESM 无 default 导出**：必须 `import * as Phaser from`。
6. **Headless Chrome WebGL framebuffer**：比 MAX_TEXTURE_SIZE 参数显示的更严格，取 2048 保守值。

## 下一步（S1 数据接入）

- ~~剩余市县界下载~~ **S0 已完成 100.7%**（343 文件 / 2863 县 / 181MB，含港澳台外全部地级片区）
- ~~统计局区划代码表对账~~ S1 沿用民政部 2845 口径（统计局新页仍未恢复，待其上线后对账）
- ~~P0 数据源接入~~ **S1 已完成**（2026-11-27，验收见下）

## S1 验收结果（2026-11-27）

| 数据源 | 文件 | 覆盖 | 状态 |
|---|---|---|---|
| ① 七普县级人口/年龄（leiii/census 学术整理版：2317 份官方公报人工数字化） | `data/census_county.json` | 2779 县 / 2659 县码对上主键表（**93.5%**），2670 县有 2020 人口、2401 县有年龄构成 | ✅ |
| ② 县级 GDP（红黑人口库县级单页，各县政府公报转载，低频 4 线程 1.6s/页） | `data/gdp_county.json` | 2713 记录 → **2608 县码 / 91.7%**，2470 县有 GDP 值（年份 2019~2025，主体 2025） | ✅ |
| ③ 城市空气质量（中国环境监测总站 CNEMC 实时发布，含六污染物） | `data/aqi_city.json` | **338 国控城市**实时+昨日日均，332/333 对上地级市表（缺三沙，符合官方口径） | ✅ |
| ④ 县↔六边形归属（tools/reconcile_hex.py） | `data/hex_to_county.json` | 全国网格 **14873 格**（含海域），**5193 格有县归属**，覆盖 **2863 县全部**（100.6%，含多县格/跨县格） | ✅ |
| ⑤ 数据对账报告 | `verify/check_data.py` | 三源覆盖率 + 主键对账 + hex 抽验，PASS | ✅ |

对账样例（hex 归属抽验）：北京→西城区 / 上海→静安区 / 成都→锦江区 / 漠河→漠河市 / 喀什→疏勒县 / 海口→龙华区 全部正确。

### S1 探明的坑

1. **S0 网格四角漏格 bug（本会话修复）**：axial 是斜轴系，bbox 只取对角两点的 q/r 包络会漏东北/西北角
   （漠河、喀什等格在循环范围外）→ `src/hexgrid.js` 与 `verify/hexgrid_py.py` 均改四角包络，8879→**14873 格**。
2. **国家统计局 data.stats.gov.cn 接口 403（WAF UrlACL）**，分省库走不通；七普县级改用 leiii/census 学术整理版。
3. **MEE 城市空气质量月报 PDF 是扫描图**（pdftotext 空文本）→ 改用 CNEMC 实时发布接口（338 城 JSON，无反爬）。
4. **红黑人口库响应每页不同结构**（标题带/不带城市前缀、零宽字符 \u200b、简称+全称拼接）→
   县码解析走「清洗→全称→简称全称拆分→城市前缀剥离」四步，2713 记录解析出 2628 条县码；
   剩余 85 条为高新区/经开区等功能区，无标准县码（预期内，S4 用市级摊分）。
5. **维基百科/百度系/Geofabrik 本机不可达**（墙），GitHub api/github.com 可达但 codeload/raw 限速易断 →
   大文件用 GitHub contents API + `curl -C -` 断点续传。

### S2 探明的坑（S3 前必读）

1. **Phaser 相机拾取不能用 `screen/zoom + scroll`**：相机 zoom 以视口中心为原点，正确姿势是 `cam.getWorldPoint(sx,sy)`；
   否则缩放后点击会整体偏移（本会话已改为 getWorldPoint，并加六边形内部精确判定）。
2. **RenderTexture 按 0.5 倍降采样会把 2048 浪费成 1100**：改为直接解 `target/(span+4R)`，全国烘焙 1986×1428，
   地图锐度提升近一倍；切换透镜重烘焙约 70~120ms。
3. **25km 格不是县级容器**：一个格可含 7 个县（深圳格：南沙26%/南山25%/宝安22%/中山16%…）。
   S2 按「share 最大县」定色，但面板必须列 `others` 才能让 705 个非主归属县可查（如南山 10102 亿）。
4. **GDP 源页面结构不统一**：部分强县（慈溪/瑞安/乐清/余姚/诸暨/滕州）页面只抓到名称，没解析出 GDP 值，
   当前按缺失兜底（356 县）。S3 应针对这些页补解析规则或换县域统计年鉴源，不要在渲染层硬编码。
5. **Chrome Log 域会重放上一页的 404**：冒烟测试先导航 about:blank 清缓冲，再进目标页；
   并忽略 Chrome 自身 `.well-known/appspecific` 探测 404。
