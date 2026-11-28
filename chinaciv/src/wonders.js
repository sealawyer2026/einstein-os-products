// ChinaCiv S3 · 奇观层（wonders）
// 数据：data/wonders.json（tools/fetch_wonders.py 产出：5A 358 / 红色经典 265 / 世界遗产 59 / 双一流 147）
// 规则：全部公开规则，写在 wonders.json.meta.rules 可查证：
//   大奇观   = 世界遗产名录全部（59 项）
//   自然奇观 = 5A 自然类按评定年份 top34
//   人文奇观 = 5A 人文类按评定年份 top50
//   现代奇观 = 官方重大工程名单 20 处
//   书院     = 双一流 147 所按一流学科数排序
//   宗教奇观 = 四大佛教名山 + 四大道教名山 8 处
// 渲染约定：每县取「最高等级奇观」标注；图标分级 ⭐(世界遗产) 🏛(人文/红色) ⛰(自然) 🏰(书院) ⚡(现代) 🛕(宗教)

export const WONDER_ICONS = {
  'world-heritage': '⭐',
  human: '🏛',
  red: '🎖',
  natural: '⛰',
  academy: '🏰',
  modern: '⚡',
  religious: '🛕',
};

export const WONDER_KIND_LABEL = {
  'world-heritage': '世界遗产',
  human: '人文奇观',
  red: '红色经典',
  natural: '自然奇观',
  academy: '书院（双一流）',
  modern: '现代工程',
  religious: '宗教名山',
};

/** 奇观在「文明语言」里的档位：决定地图上显示谁（一格最多 1 个标注，取最高档）。 */
export const KIND_RANK = {
  'world-heritage': 6,
  academy: 5,
  religious: 5,
  natural: 4,
  human: 3,
  red: 3,
  modern: 3,
};

/**
 * county_index（county_code → [ {id,kind,grade,name} ]）→ 每县最高档奇观 + 该县全部奇观列表。
 * 双一流：wonders.json.county_index 里的 university 条目带全量，按 discipline_count 排序取顶。
 */
export function buildWonderIndex(wonders) {
  const idx = new Map(); // code -> { top, list }
  if (!wonders || !wonders.county_index) return idx;

  // 双一流学科数索引（county_index 条目只有 name → 用 wonders.universities 反查）
  const uniDisc = new Map();
  for (const u of wonders.universities || []) uniDisc.set(u.name, u);

  for (const [code, list] of Object.entries(wonders.county_index || {})) {
    const items = list.map((w) => {
      const kind = w.kind === 'university'
        ? 'academy'
        : w.kind === 'world-heritage' ? 'world-heritage'
        : w.grade === '红色经典' ? 'red'
        : w.kind === 'scenic' ? (isNaturalScenic(w.name) ? 'natural' : 'human')
        : w.kind;
      const uni = uniDisc.get(w.name);
      return {
        ...w,
        kind,
        icon: WONDER_ICONS[kind] || '⭐',
        label: WONDER_KIND_LABEL[kind] || kind,
        rank: KIND_RANK[kind] || 1,
        disciplines: uni?.disciplines || null,
        disciplineCount: uni?.discipline_count ?? null,
        selfDetermined: uni?.self_determined || false,
      };
    });
    items.sort((a, b) => b.rank - a.rank || String(a.name).localeCompare(String(b.name), 'zh'));
    idx.set(code, { top: items[0], list: items });
  }
  return idx;
}

const NAT_KEYS = ['山', '湖', '峡', '瀑布', '洞', '林', '沙漠', '草原', '岛', '滩', '温泉', '峰', '江', '海', '梯田', '石林', '丹霞', '喀斯特', '地貌', '漂流'];
const CUL_KEYS = ['故宫', '博物馆', '纪念馆', '广场', '古镇', '古城', '街区', '故居', '陵园', '祠', '寺', '塔', '村', '影视', '乐园', '欢乐', '主题'];
export function isNaturalScenic(name) {
  if (!name) return false;
  if (CUL_KEYS.some((k) => name.includes(k))) return false;
  return NAT_KEYS.some((k) => name.includes(k));
}

/** 挂到六边形的奇观标注：给 HexMapScene 用（tile key → top wonder） */
export function wondersForTiles(wonderIdx, countyBestHex) {
  // countyBestHex: Map(county code -> {key, ...})
  const byTile = new Map();
  for (const [code, w] of wonderIdx) {
    const best = countyBestHex.get(code);
    if (!best) continue;
    const cur = byTile.get(best.key);
    if (!cur || w.top.rank > cur.rank) byTile.set(best.key, w.top);
  }
  return byTile;
}

/** City View 用：某县的奇观列表（含评选依据说明行） */
export function countyWonderLines(wonderIdx, code) {
  const w = wonderIdx.get(code);
  if (!w) return [];
  return w.list.map((x) => ({
    icon: x.icon,
    name: x.name,
    label: x.label,
    grade: x.grade || x.label,
    basis: basisOf(x),
  }));
}

function basisOf(x) {
  switch (x.kind) {
    case 'world-heritage':
      return '评选依据：中国世界遗产名录（UNESCO/文旅部）';
    case 'academy':
      return x.selfDetermined
        ? '评选依据：教育部第二轮双一流（自主确定建设学科）'
        : `评选依据：双一流一流学科数 = ${x.disciplineCount ?? 0}`;
    case 'natural':
      return x.year ? `评选依据：5A 景区·自然类（${x.year} 年评定，文旅部）` : '评选依据：5A 景区·自然类（文旅部）';
    case 'human':
      return x.year ? `评选依据：5A 景区·人文类（${x.year} 年评定，文旅部）` : '评选依据：5A 景区（文旅部）';
    case 'red':
      return '评选依据：文旅部红色旅游经典景区名录';
    case 'religious':
      return '评选依据：四大佛教/道教名山公开名录';
    case 'modern':
      return '评选依据：官方重大工程公开名单';
    default:
      return '';
  }
}
