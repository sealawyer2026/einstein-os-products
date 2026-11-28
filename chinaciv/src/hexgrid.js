// ChinaCiv 六边形网格核心（S0）
// 规格：25km 尖顶六边形（pointy-top，axial 坐标系，与 usaciv 同规格）
// PLAN.md §3.2：中国陆地 bbox 73.5E~135.5E, 18N~53.5N ≈ 62列×78行 ≈ 4800 格（实际陆地约 3800）

// 等积坐标系：为让「25km」在南北纬都成立，用等积圆柱投影（x=lon, y=正弦投影纬度）
// 这是 usaciv 同款思路：网格在投影面上等间距，在真实地面近似等面积。
export const HEX_SIZE_KM = 25;          // 六边形边长 25km（单位格）
export const BBOX = { lonMin: 73.0, lonMax: 135.5, latMin: 17.5, latMax: 53.8 };

const DEG = Math.PI / 180;
const KM_PER_DEG_LAT = 111.32; // 平均 1 纬度 km
export const KM_PER_DEG_LON_AT_EQ = 111.32 * Math.cos(35 * DEG); // 用中纬 35N 标定经度尺度

// 投影：经纬度 -> 平面 km（简化等积：x 按中纬度压缩）
export function project(lon, lat) {
  return {
    x: lon * KM_PER_DEG_LON_AT_EQ,
    y: -lat * KM_PER_DEG_LAT, // 屏幕坐标 y 向下
  };
}
export function unproject(x, y) {
  return {
    lon: x / KM_PER_DEG_LON_AT_EQ,
    lat: -y / KM_PER_DEG_LAT,
  };
}

// ---- axial 六边形数学（pointy-top）----
// 尺寸：R = 外接圆半径（中心->顶点）。25km 网格约定：两平行边间距（即高度）= 25km*2?
// usaciv 的「25km hexagon」= hex 面积约等于 25km 边长尺度。这里取外接圆半径 R=25km，
// 则相邻中心距（水平）= sqrt(3)*R ≈ 43.3km，垂直行距 = 1.5*R = 37.5km。
export const HEX_R = HEX_SIZE_KM; // km

// pointy-top axial -> pixel(km)
export function axialToKm(q, r) {
  const x = HEX_R * Math.sqrt(3) * (q + r / 2);
  const y = HEX_R * 1.5 * r;
  return { x, y };
}

// pixel(km) -> axial（cube rounding，pointy-top）
export function kmToAxial(x, y) {
  const q = ((Math.sqrt(3) / 3) * x - (1 / 3) * y) / HEX_R;
  const r = ((2 / 3) * y) / HEX_R;
  return cubeRound(q, r);
}

export function cubeRound(qf, rf) {
  const sf = -qf - rf;
  let q = Math.round(qf), r = Math.round(rf), s = Math.round(sf);
  const dq = Math.abs(q - qf), dr = Math.abs(r - rf), ds = Math.abs(s - sf);
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { q, r };
}

export function axialKey(q, r) { return q + ',' + r; }
export function keyToAxial(key) { const [q, r] = key.split(',').map(Number); return { q, r }; }

// pointy-top 六边形顶点（中心 cx,cy，外接圆半径 R，屏幕坐标）
export function hexCorners(cx, cy, R) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = DEG * (60 * i - 30); // -30° 起始 => pointy-top
    pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]);
  }
  return pts;
}

// 生成覆盖 BBOX 的全部网格（等积投影面）
// 返回 [{key,q,r,x,y,lon,lat}]（x,y 单位 km；lon,lat 为格中心反投影）
export function generateGrid(bbox = BBOX) {
  const tiles = [];
  const pMin = project(bbox.lonMin, bbox.latMax); // 左上（y 小）
  const pMax = project(bbox.lonMax, bbox.latMin); // 右下（y 大）
  // axial 是斜轴系：必须对 bbox 四角都取 q/r 包络，只用对角两点会漏东北/西北边角（漠河/喀什bug）
  const corners = [pMin, pMax,
    project(bbox.lonMin, bbox.latMin), project(bbox.lonMax, bbox.latMax)];
  const qs = [];
  const rs = [];
  for (const c of corners) {
    const { q, r } = kmToAxial(c.x, c.y);
    qs.push(q); rs.push(r);
  }
  const q0 = Math.min(...qs) - 1, q1 = Math.max(...qs) + 1;
  const r0 = Math.min(...rs) - 1, r1 = Math.max(...rs) + 1;
  for (let r = r0; r <= r1; r++) {
    for (let q = q0; q <= q1; q++) {
      const { x, y } = axialToKm(q, r);
      if (x < pMin.x - HEX_R * 2 || x > pMax.x + HEX_R * 2) continue;
      if (y < pMin.y - HEX_R * 2 || y > pMax.y + HEX_R * 2) continue;
      const { lon, lat } = unproject(x, y);
      tiles.push({ key: axialKey(q, r), q, r, x, y, lon, lat });
    }
  }
  return tiles;
}

// 全国网格统计（供 verify 与前端加载用）
export function gridStats(bbox = BBOX) {
  const tiles = generateGrid(bbox);
  return { total: tiles.length, bbox, hexR: HEX_R };
}

// 相邻六方向（axial, pointy-top 与 flat-top 的 neighbor 集相同）
export const NEIGHBORS = [
  [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1],
];
export function neighbors(q, r) {
  return NEIGHBORS.map(([dq, dr]) => axialKey(q + dq, r + dr));
}
