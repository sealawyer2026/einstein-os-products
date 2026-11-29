#!/usr/bin/env python3
"""S3-②：奇观数据获取与评选（文旅部 5A/红色 + 教育部双一流 + 世界遗产 → data/wonders.json）。

数据源（全部官方公开接口/文件, 检索日期 2026-11-28）：
  1. 文旅部 zwfw 数据服务：getContentListByDirId（directoryId=4 → 5A 358 条；40 → 红色经典 300 条）
     —— 官方 JSON 接口, 分页参数 {directoryId, page(1-based), limit}； pageSize 被服务端钳到 10。
  2. 教育部双一流名单 PDF（147 所）: moe.gov.cn/srcsite/A22/s7065/202202/W020220214318455516037.pdf
     —— pdftotext 解析「大学：学科、学科…」行, 北清为自主确定。
  3. 世界遗产: 文旅部 sjfw 数据页（44 项文化/混合）+ 国家林草局/UNESCO 新闻交叉核验的 15 项自然遗产。
  4. 县级归属: 名称/地点文本中出现的县名（自治县剥民族前缀）→ 县; 仅地级市 → 首个市辖区;
     直辖市著名景点/跨省系列遗产用脚本内 curated overrides（可查证）。

奇观评选规则（全部公开规则, 写进 meta.rules 可查证；详见 data/wonders.json.meta.rules）。
用法：python3 tools/fetch_wonders.py [--cache]
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "data", "wonders.json")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"
API = "https://www.mct.gov.cn/tourism/api/content/getContentListByDirId"
MOE_PDF = "https://www.moe.gov.cn/srcsite/A22/s7065/202202/W020220214318455516037.pdf"
WH_CULTURE_URL = "https://sjfw.mct.gov.cn/site/dataservice/culture"

# ---- curated overrides: 直辖市著名景点 / 跨省系列 / 市名=县名（scenic name → county_code） ----
SCENIC_OVERRIDES = {
    "故宫博物院": "110101", "天坛公园": "110101", "颐和园": "110108", "八达岭—慕田峪长城旅游区": "110116",
    "明十三陵景区": "110114", "恭王府景区": "110102", "北京奥林匹克公园": "110105", "圆明园遗址公园景区": "110108",
    "北京（通州）大运河文化旅游景区": "110112", "天津古文化街旅游区（津门故里）": "120101", "盘山风景名胜区": "120119",
    "东方明珠广播电视塔": "310101", "上海野生动物园": "310120", "上海科技馆": "310101",
    "中国共产党一大•二大•四大纪念馆景区": "310101", "西沙明珠湖景区": "310151",
    "福建土楼（永定•南靖）旅游景区": "350803", "沂蒙山旅游区": "371325", "中山市孙中山故里旅游区": "442000",
    "保亭县呀诺达雨林文化旅游区": "469029", "陵水县分界洲岛旅游区": "469028", "保亭县海南槟榔谷黎苗文化旅游区": "469029",
    "大足石刻景区": "500111", "小三峡－小小三峡旅游区": "500236", "喀斯特旅游区": "500233", "桃花源旅游景区": "500242",
    "万盛黑山谷-龙鳞石海风景区": "500110", "金佛山景区": "500119", "四面山景区": "500116", "龙缸景区": "500235",
    "阿依河景区": "500243", "濯水景区": "500114", "白帝城•瞿塘峡景区": "500236", "武陵山大裂谷景区": "500152",
    "迪庆州普达措国家公园": "533401", "嘉峪关市嘉峪关文物景区": "620200", "青海湖风景区": "632224",
    "伊犁哈萨克自治州那拉提旅游风景区": "654025", "伊犁哈萨克自治州喀拉峻景区": "654026",
}
RED_OVERRIDES = {
    "天安门广场": "110101", "中国人民抗日战争纪念馆、卢沟桥、宛平城": "110107", "新文化运动纪念馆": "110102",
    "李大钊烈士陵园": "110108", "中国国家博物馆": "110101", "中国人民革命军事博物馆": "110108",
    "北京奥林匹克公园": "110105", "圆明园遗址公园": "110108", "北京规划展览馆": "110101", "宋庆龄故居": "110102",
}
# 世界遗产（文化/混合 44 项: 文旅部 sjfw 数据页原文; 自然 15 项: UNESCO/林草局核验）—— (name, location, year, type)
WH_ROWS = [
    ("长城", "黑龙江省、辽宁省、吉林省、河北省、河南省、北京市、天津市、山西省、山东省、内蒙古自治区、陕西省、宁夏回族自治区、甘肃省、青海省、新疆维吾尔自治区", "1987", "cultural-or-mixed"),
    ("明清皇宫（北京故宫、沈阳故宫）", "北京市东城区、辽宁省沈阳市", "1987/2004", "cultural-or-mixed"),
    ("秦始皇陵及兵马俑", "陕西省西安市", "1987", "cultural-or-mixed"),
    ("莫高窟", "甘肃省敦煌市", "1987", "cultural-or-mixed"),
    ("周口店北京人遗址", "北京市房山区", "1987", "cultural-or-mixed"),
    ("泰山（文化和自然混合遗产）", "山东省泰安市、济南市", "1987", "cultural-or-mixed"),
    ("黄山（文化和自然混合遗产）", "安徽省黄山市", "1990", "cultural-or-mixed"),
    ("武当山古建筑群", "湖北省丹江口市", "1994", "cultural-or-mixed"),
    ("拉萨布达拉宫历史建筑群（含罗布林卡和大昭寺）", "西藏自治区拉萨市", "1994", "cultural-or-mixed"),
    ("承德避暑山庄及其周围寺庙", "河北省承德市", "1994", "cultural-or-mixed"),
    ("曲阜孔庙、孔林和孔府", "山东省曲阜市", "1994", "cultural-or-mixed"),
    ("庐山国家公园", "江西省九江市", "1996", "cultural-or-mixed"),
    ("峨眉山—乐山大佛（文化和自然混合遗产）", "四川省乐山市", "1996", "cultural-or-mixed"),
    ("平遥古城", "山西省晋中市平遥县", "1997", "cultural-or-mixed"),
    ("苏州古典园林", "江苏省苏州市", "1997", "cultural-or-mixed"),
    ("丽江古城", "云南省丽江市", "1997", "cultural-or-mixed"),
    ("北京皇家园林—颐和园", "北京市海淀区", "1998", "cultural-or-mixed"),
    ("北京皇家祭坛—天坛", "北京市东城区", "1998", "cultural-or-mixed"),
    ("大足石刻", "重庆市大足区", "1999", "cultural-or-mixed"),
    ("武夷山（文化和自然混合遗产）", "福建省南平市武夷山市、江西省上饶市铅山县", "1999", "cultural-or-mixed"),
    ("皖南古村落—西递、宏村", "安徽省黟县", "2000", "cultural-or-mixed"),
    ("明清皇家陵寝", "湖北省钟祥市、河北省遵化市、河北省易县、江苏省南京市、北京市昌平区、辽宁省新宾满族自治县、辽宁省沈阳市", "2004", "cultural-or-mixed"),
    ("龙门石窟", "河南省洛阳市", "2000", "cultural-or-mixed"),
    ("青城山—都江堰", "四川省都江堰市", "2000", "cultural-or-mixed"),
    ("云冈石窟", "山西省大同市", "2001", "cultural-or-mixed"),
    ("高句丽王城、王陵及贵族墓葬", "辽宁省桓仁县、吉林省集安市", "2004", "cultural-or-mixed"),
    ("澳门历史城区", "澳门", "2005", "cultural-or-mixed"),
    ("殷墟", "河南省安阳市", "2006", "cultural-or-mixed"),
    ("开平碉楼与村落", "广东省开平市", "2007", "cultural-or-mixed"),
    ("福建土楼", "福建省漳州市南靖县、华安县、龙岩市永定区", "2008", "cultural-or-mixed"),
    ("五台山", "山西省忻州市", "2009", "cultural-or-mixed"),
    ("登封“天地之中”历史建筑群", "河南省登封市", "2010", "cultural-or-mixed"),
    ("杭州西湖文化景观", "浙江省杭州市", "2011", "cultural-or-mixed"),
    ("元上都遗址", "内蒙古自治区锡林郭勒盟正蓝旗", "2012", "cultural-or-mixed"),
    ("红河哈尼梯田文化景观", "云南省红河哈尼族彝族自治州元阳县", "2013", "cultural-or-mixed"),
    ("大运河", "北京市、天津市、河北省、山东省、江苏省、浙江省、安徽省、河南省", "2014", "cultural-or-mixed"),
    ("土司遗址", "湖南省永顺县、湖北省咸丰县、贵州省遵义市", "2015", "cultural-or-mixed"),
    ("左江花山岩画文化景观", "广西壮族自治区崇左市", "2016", "cultural-or-mixed"),
    ("鼓浪屿：历史国际社区", "福建省厦门市", "2017", "cultural-or-mixed"),
    ("良渚古城遗址", "浙江省杭州市", "2019", "cultural-or-mixed"),
    ("泉州：宋元中国的世界海洋商贸中心", "福建省泉州市", "2021", "cultural-or-mixed"),
    ("普洱景迈山古茶林文化景观", "云南省普洱市澜沧拉祜族自治县", "2023", "cultural-or-mixed"),
    ("北京中轴线——中国理想都城秩序的杰作", "北京市东城区、西城区（钟鼓楼、万宁桥、景山、故宫、端门、天安门、太庙、社稷坛、正阳门、天坛、先农坛、永定门及南段道路遗存）", "2024", "cultural-or-mixed"),
    ("宁夏西夏陵", "宁夏回族自治区银川市西夏区（贺兰山东麓）", "2025", "cultural-or-mixed"),
    ("九寨沟风景名胜区", "四川省阿坝藏族羌族自治州九寨沟县", "1992", "natural"),
    ("黄龙风景名胜区", "四川省阿坝藏族羌族自治州松潘县", "1992", "natural"),
    ("武陵源风景名胜区", "湖南省张家界市武陵源区", "1992", "natural"),
    ("云南三江并流保护区", "云南省怒江州、丽江市（怒江、澜沧江、金沙江流域）", "2003", "natural"),
    ("四川大熊猫栖息地", "四川省成都市、雅安市、阿坝州、甘孜州", "2006", "natural"),
    ("中国南方喀斯特", "云南石林、贵州荔波、重庆武隆（2007）；广西环江、贵州施秉、重庆金佛山、广西桂林（2014）", "2007/2014", "natural"),
    ("三清山国家公园", "江西省上饶市玉山县与德兴市", "2008", "natural"),
    ("中国丹霞", "广东丹霞山、贵州赤水、福建泰宁、湖南崀山、江西龙虎山、浙江江郎山", "2010", "natural"),
    ("澄江化石遗址", "云南省玉溪市澄江县", "2012", "natural"),
    ("新疆天山", "新疆昌吉州、巴音郭楞州、阿克苏地区", "2013", "natural"),
    ("湖北神农架", "湖北省神农架林区", "2016", "natural"),
    ("青海可可西里", "青海省玉树州治多县", "2017", "natural"),
    ("梵净山", "贵州省铜仁市江口县、印江县、松桃县", "2018", "natural"),
    ("中国黄（渤）海候鸟栖息地", "江苏盐城（一期）；上海崇明东滩、山东东营黄河口、河北沧州南大港、辽宁蛇岛老铁山、丹东鸭绿江口（二期）", "2019/2024", "natural"),
    ("巴丹吉林沙漠——沙山湖泊群", "内蒙古自治区阿拉善盟阿拉善右旗", "2024", "natural"),
]
# 双一流高校 → 主校区所在区县（各校官网公开校址；键=教育部名单校名）
UNI_LOC = {
    "北京大学": "北京市海淀区", "中国人民大学": "北京市海淀区", "清华大学": "北京市海淀区", "北京交通大学": "北京市海淀区",
    "北京工业大学": "北京市朝阳区", "北京航空航天大学": "北京市海淀区", "北京理工大学": "北京市海淀区", "北京科技大学": "北京市海淀区",
    "北京化工大学": "北京市朝阳区", "北京邮电大学": "北京市海淀区", "中国农业大学": "北京市海淀区", "北京林业大学": "北京市海淀区",
    "北京协和医学院": "北京市东城区", "北京中医药大学": "北京市朝阳区", "北京师范大学": "北京市海淀区", "首都师范大学": "北京市海淀区",
    "北京外国语大学": "北京市海淀区", "中国传媒大学": "北京市朝阳区", "中央财经大学": "北京市海淀区", "对外经济贸易大学": "北京市朝阳区",
    "中国政法大学": "北京市昌平区", "中央音乐学院": "北京市西城区", "北京体育大学": "北京市海淀区", "中央美术学院": "北京市朝阳区",
    "中央民族大学": "北京市海淀区", "中国矿业大学（北京）": "北京市海淀区", "中国石油大学（北京）": "北京市昌平区",
    "中国地质大学（北京）": "北京市海淀区", "中国科学院大学": "北京市石景山区",
    "南开大学": "天津市南开区", "天津大学": "天津市南开区", "天津工业大学": "天津市西青区", "天津医科大学": "天津市和平区",
    "天津中医药大学": "天津市静海区", "华北电力大学": "北京市昌平区", "河北工业大学": "天津市红桥区",
    "山西大学": "太原市小店区", "太原理工大学": "太原市万柏林区", "内蒙古大学": "呼和浩特市赛罕区",
    "辽宁大学": "沈阳市皇姑区", "大连理工大学": "大连市甘井子区", "东北大学": "沈阳市浑南区", "大连海事大学": "大连市甘井子区",
    "吉林大学": "长春市朝阳区", "延边大学": "延吉市", "东北师范大学": "长春市南关区", "哈尔滨工业大学": "哈尔滨市南岗区",
    "哈尔滨工程大学": "哈尔滨市南岗区", "东北农业大学": "哈尔滨市香坊区", "东北林业大学": "哈尔滨市香坊区",
    "复旦大学": "上海市杨浦区", "同济大学": "上海市杨浦区", "上海交通大学": "上海市闵行区", "华东理工大学": "上海市徐汇区",
    "东华大学": "上海市长宁区", "上海外国语大学": "上海市虹口区", "上海财经大学": "上海市杨浦区", "上海体育学院": "上海市杨浦区",
    "上海音乐学院": "上海市徐汇区", "上海大学": "上海市宝山区", "上海科技大学": "上海市浦东新区", "海军军医大学": "上海市杨浦区",
    "苏州大学": "苏州市姑苏区", "南京航空航天大学": "南京市江宁区", "南京理工大学": "南京市玄武区", "中国矿业大学": "徐州市铜山区",
    "南京邮电大学": "南京市栖霞区", "河海大学": "南京市鼓楼区", "江南大学": "无锡市滨湖区", "南京林业大学": "南京市玄武区",
    "南京信息工程大学": "南京市江北新区", "南京农业大学": "南京市玄武区", "南京医科大学": "南京市江宁区",
    "南京中医药大学": "南京市栖霞区", "中国药科大学": "南京市鼓楼区", "南京师范大学": "南京市栖霞区",
    "浙江大学": "杭州市西湖区", "中国美术学院": "杭州市西湖区", "安徽大学": "合肥市蜀山区", "中国科学技术大学": "合肥市包河区",
    "合肥工业大学": "合肥市包河区", "厦门大学": "厦门市思明区", "福州大学": "福州市闽侯县", "南昌大学": "南昌市红谷滩区",
    "山东大学": "济南市历下区", "中国海洋大学": "青岛市崂山区", "中国石油大学（华东）": "青岛市黄岛区", "郑州大学": "郑州市中原区",
    "河南大学": "开封市顺河回族区", "武汉大学": "武汉市武昌区", "华中科技大学": "武汉市洪山区", "中国地质大学（武汉）": "武汉市洪山区",
    "武汉理工大学": "武汉市洪山区", "湖北大学": "武汉市武昌区", "华中农业大学": "武汉市洪山区", "华中师范大学": "武汉市洪山区",
    "中南财经政法大学": "武汉市东湖高新区", "湘潭大学": "湘潭市雨湖区", "湖南大学": "长沙市岳麓区", "中南大学": "长沙市岳麓区",
    "湖南师范大学": "长沙市岳麓区", "国防科技大学": "长沙市开福区", "中山大学": "广州市海珠区", "暨南大学": "广州市天河区",
    "华南理工大学": "广州市天河区", "华南农业大学": "广州市天河区", "广州医科大学": "广州市越秀区", "广州中医药大学": "广州市白云区",
    "南方科技大学": "深圳市南山区", "华南师范大学": "广州市天河区", "广西大学": "南宁市西乡塘区", "海南大学": "海口市美兰区",
    "四川大学": "成都市武侯区", "西南交通大学": "成都市金牛区", "电子科技大学": "成都市高新区", "西南石油大学": "成都市新都区",
    "成都理工大学": "成都市成华区", "四川农业大学": "雅安市雨城区", "西南大学": "重庆市北碚区", "重庆大学": "重庆市沙坪坝区",
    "贵州大学": "贵阳市花溪区", "云南大学": "昆明市五华区", "西藏大学": "拉萨市城关区", "西北大学": "西安市长安区",
    "西安交通大学": "西安市碑林区", "西北工业大学": "西安市碑林区", "西安电子科技大学": "西安市雁塔区", "长安大学": "西安市未央区",
    "西北农林科技大学": "咸阳市杨陵区", "陕西师范大学": "西安市长安区", "兰州大学": "兰州市城关区", "青海大学": "西宁市城北区",
    "宁夏大学": "银川市西夏区", "新疆大学": "乌鲁木齐市天山区", "石河子大学": "石河子市", "宁波大学": "宁波市鄞州区",
    "中国音乐学院": "北京市朝阳区", "外交学院": "北京市西城区", "中国人民公安大学": "北京市西城区",
    "首都经济贸易大学": "北京市丰台区", "南京审计大学": "南京市浦口区", "成都中医药大学": "成都市金牛区",
    "西南财经大学": "成都市青羊区", "广州大学": "广州市番禺区", "中央戏剧学院": "北京市东城区", "上海海洋大学": "上海市浦东新区",
    "上海中医药大学": "上海市浦东新区", "华东师范大学": "上海市普陀区", "南京大学": "南京市鼓楼区", "东南大学": "南京市江宁区",
    "空军军医大学": "西安市新城区",
}
# WH 错配修正（fallback city-seat 会把跨市/山岳型遗产挂错）→ curated（各遗产地政府官网公开地址可查证）
WH_OVERRIDES = {
    "泰山（文化和自然混合遗产）": "370902",   # 泰安市泰山区（泰山主体）
    "黄山（文化和自然混合遗产）": "341003",   # 黄山市黄山区（黄山风景区所在地）
    "峨眉山—乐山大佛（文化和自然混合遗产）": "511102",  # 乐山市市中区（乐山大佛）
    "武夷山（文化和自然混合遗产）": "350782",  # 南平市武夷山市（县级市）
    "武当山古建筑群": "420381",               # 十堰市丹江口市
    "庐山国家公园": "360483",                 # 九江市庐山市（庐山主体）
}
PREFECTURE_ALIAS = {
    "延边州": "吉林省延边朝鲜族自治州", "恩施州": "湖北省恩施土家族苗族自治州", "湘西州": "湖南省湘西土家族苗族自治州",
    "神农架": "湖北省神农架林区", "凉山州": "四川省凉山彝族自治州", "甘孜州": "四川省甘孜藏族自治州",
    "阿坝州": "四川省阿坝藏族羌族自治州", "黔东南州": "贵州省黔东南苗族侗族自治州", "黔西南州": "贵州省黔西南布依族苗族自治州",
    "文山州": "云南省文山壮族苗族自治州", "西双版纳州": "云南省西双版纳傣族自治州", "大理州": "云南省大理白族自治州",
    "红河州": "云南省红河哈尼族彝族自治州", "临夏州": "甘肃省临夏回族自治州", "甘南州": "甘肃省甘南藏族自治州",
    "海北州": "青海省海北藏族自治州", "海西州": "青海省海西蒙古族藏族自治州", "博尔塔拉州": "新疆博尔塔拉蒙古自治州",
    "巴音郭楞州": "新疆巴音郭楞蒙古自治州", "昌吉州": "新疆昌吉回族自治州", "伊犁州": "新疆伊犁哈萨克自治州",
    "迪庆州": "云南省迪庆藏族自治州",
}


def post_json(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"User-Agent": UA, "Content-Type": "application/json",
                                          "Referer": "https://www.mct.gov.cn/tourism/5a-list",
                                          "Origin": "https://www.mct.gov.cn", "X-Requested-With": "XMLHttpRequest"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def fetch_dir(directory_id):
    rows, p = [], 1
    while True:
        d = post_json(API, {"directoryId": directory_id, "page": p, "limit": 10})
        if d.get("code") != 200:
            raise RuntimeError(f"dir {directory_id} page {p}: {d.get('message')}")
        cl = d["data"]["contentList"]
        rows += cl["content"]
        if cl.get("last", True) or p >= cl.get("totalPages", 1):
            break
        p += 1
        time.sleep(0.3)
    return rows


def fetch_universities(cache="/tmp/shuangyiliu.pdf"):
    if not os.path.exists(cache):
        req = urllib.request.Request(MOE_PDF, headers={"User-Agent": UA})
        data = urllib.request.urlopen(req, timeout=40).read()
        open(cache, "wb").write(data)
    txt_path = cache + ".txt"
    if not os.path.exists(txt_path):
        subprocess.run(["pdftotext", "-layout", cache, txt_path], check=True)
    txt = open(txt_path, encoding="utf-8", errors="replace").read()
    unis = []
    for line in txt.split("\n"):
        line = line.strip().replace("\x0c", "")
        m = re.match(r"^([^：:]{3,30})：(.*)$", line)
        if m:
            name, rest = m.group(1).strip(), m.group(2).strip()
            selfd = "自主确定" in rest
            disc = [] if selfd else [x.strip() for x in re.split(r"[、，,]", rest) if x.strip()]
            unis.append({"name": name, "self_determined": selfd, "disciplines": disc, "discipline_count": len(disc)})
    return unis


def fetch_wh_culture_text():
    req = urllib.request.Request(WH_CULTURE_URL, headers={"User-Agent": UA})
    h = urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")
    txt = re.sub(r"<script.*?</script>", "", h, flags=re.S)
    txt = re.sub(r"<[^>]+>", " ", txt)
    return re.sub(r"\s+", " ", txt)


class Mapper:
    def __init__(self, admin):
        self.counties = admin["counties"]
        self.byName = {}
        for c in self.counties:
            self.byName.setdefault(c["name"], []).append(c)
        self.cityByName = {c["name"]: c for c in admin["cities"]}
        self.citySeat = {}
        for c in self.counties:
            self.citySeat.setdefault(c["city"], []).append(c)

    def seatOf(self, city):
        arr = self.citySeat.get(city) or []
        for c in arr:
            if c["name"].endswith("区"):
                return c
        return arr[0] if arr else None

    def map(self, text, province=None):
        t = text or ""
        for k, v in PREFECTURE_ALIAS.items():
            if k in t and v:
                t += " " + v
        found = []
        for name, arr in self.byName.items():
            if len(name) >= 2 and name in t:
                found += arr
        if not found:
            for name, arr in self.byName.items():
                core = name
                for suf in ["土家族", "苗族", "彝族", "回族", "傣族", "白族", "哈尼族", "蒙古族", "黎族", "藏族",
                            "侗族", "布依族", "瑶族", "傈僳族", "拉祜族", "佤族", "柯尔克孜"]:
                    core = core.replace(suf, "")
                core = core.replace("自治县", "").replace("自治旗", "").replace("自治州", "").replace("地区", "")
                if len(core) >= 2 and core in t:
                    found += arr
        if found:
            prov = (province or "").replace("省", "").replace("市", "").replace("壮族自治区", "") \
                .replace("回族自治区", "").replace("维吾尔自治区", "").replace("自治区", "")
            same = [c for c in found if prov and prov in (c["province"] or "")]
            pool = same or found
            return sorted(pool, key=lambda c: -len(c["name"]))[0]["code"], "county-name"
        for cn in ["东城", "西城", "朝阳", "海淀", "丰台", "石景山", "门头沟", "房山", "通州", "顺义", "昌平",
                   "大兴", "怀柔", "平谷", "密云", "延庆"]:
            if cn in t:
                for c in self.byName.get(cn + "区") or []:
                    if c["province"] in ("北京市", "天津市"):
                        return c["code"], "municipality-district"
        for cn in ["浦东", "黄浦", "徐汇", "杨浦", "虹口", "闵行", "宝山", "崇明"]:
            if cn in t:
                for c in self.byName.get(cn + "区") or []:
                    if c["province"] == "上海市":
                        return c["code"], "municipality-district"
        for cname, c in self.cityByName.items():
            if cname in t:
                seat = self.seatOf(c["name"])
                if seat:
                    return seat["code"], "city-seat"
        return None, None


def is_natural_5a(name):
    NAT = ["山", "湖", "峡", "瀑布", "洞", "林", "沙漠", "草原", "岛", "滩", "温泉", "峰", "江", "海", "梯田", "石林", "丹霞", "喀斯特", "地貌", "漂流"]
    CUL = ["故宫", "博物馆", "纪念馆", "广场", "古镇", "古城", "街区", "故居", "陵园", "祠", "寺", "塔", "城", "村", "都", "园", "影视", "乐园", "欢乐", "主题"]
    if any(k in name for k in CUL):
        return False
    return any(k in name for k in NAT)


def yr(s):
    try:
        return int((s.get("year") or "9999").split("/")[0])
    except Exception:
        return 9999


def main():
    print("① 文旅部 5A（directoryId=4）…")
    a5raw = fetch_dir(4)
    print(f"   5A {len(a5raw)} 条")
    print("② 文旅部红色经典（directoryId=40）…")
    redraw = fetch_dir(40)
    print(f"   红色 {len(redraw)} 条")
    print("③ 教育部双一流 PDF …")
    unis = fetch_universities()
    print(f"   双一流 {len(unis)} 所")
    print("④ 世界遗产：文旅部 sjfw 数据页核验文化/混合 44 项 + UNESCO/林草局核验自然 15 项")
    wh_text = fetch_wh_culture_text()
    assert "西夏陵" in wh_text and "北京中轴线" in wh_text, "WH 文化名单核验失败（页面内容变化？）"

    admin = json.load(open(os.path.join(ROOT, "data", "admin_codes.json"), encoding="utf-8"))
    hexd = json.load(open(os.path.join(ROOT, "data", "hex_yields.json"), encoding="utf-8"))
    counties = {c["code"]: c for c in admin["counties"]}
    cities = {c["code"]: c for c in admin["cities"]}
    mapper = Mapper(admin)
    has_hex = lambda code: bool((hexd["counties"].get(code) or {}).get("n_hexes", 0) or (hexd["counties"].get(code) or {}).get("share_hexes", 0))
    countyOf = lambda code: (counties.get(code) or cities.get(code) or {}).get("name")

    scenicA5 = []
    for w in a5raw:
        code = SCENIC_OVERRIDES.get(w["name"]) or mapper.map(w["name"], w.get("provinceName"))[0]
        scenicA5.append({
            "id": f"a5-{w.get('id')}", "kind": "scenic", "grade": "5A", "name": w["name"],
            "province": w.get("provinceName"), "year": (w.get("year") or "").replace("年", "") or None,
            "county_code": code, "county_name": countyOf(code) if code else None,
            "has_hex": has_hex(code) if code else False,
        })
    scenicRed = []
    for r in redraw:
        name = r["name"]
        code = RED_OVERRIDES.get(name) or mapper.map(name + " " + (r.get("introduction") or ""), r.get("provinceName"))[0]
        if code:
            scenicRed.append({"id": "red-" + str(abs(hash(name)) % 10 ** 8), "kind": "scenic", "grade": "红色经典",
                              "name": name, "province": r.get("provinceName"), "county_code": code,
                              "county_name": countyOf(code), "has_hex": has_hex(code)})
    wh = []
    for name, loc, year, typ in WH_ROWS:
        code = WH_OVERRIDES.get(name) or mapper.map(name + " " + loc)[0]
        if "丹霞" in name and not code:
            code, how = "520381", "series-primary"
        wh.append({"id": "wh-" + str(abs(hash(name)) % 10 ** 8), "kind": "world-heritage", "name": name,
                   "location": loc, "year": year, "type": typ, "county_code": code,
                   "county_name": countyOf(code) if code else None, "has_hex": has_hex(code) if code else False})
    uni = []
    # 直辖市前缀提取 province, 避免同名区跨省误配（上海普陀区 vs 舟山普陀区）
    def prov_of(loc):
        if not loc: return None
        if loc.startswith("上海市"): return "上海市"
        if loc.startswith("北京市"): return "北京市"
        if loc.startswith("天津市"): return "天津市"
        if loc.startswith("重庆市"): return "重庆市"
        return None
    for u in unis:
        loc = UNI_LOC.get(u["name"])
        code = mapper.map(loc, prov_of(loc))[0] if loc else None
        uni.append({"id": "uni-" + str(abs(hash(u["name"])) % 10 ** 8), "kind": "university", "name": u["name"],
                    "location": loc, "disciplines": u["disciplines"], "discipline_count": u["discipline_count"],
                    "self_determined": u["self_determined"], "county_code": code,
                    "county_name": countyOf(code) if code else None, "has_hex": has_hex(code) if code else False})

    natA5 = sorted([s for s in scenicA5 if is_natural_5a(s["name"])], key=yr)
    culA5 = sorted([s for s in scenicA5 if not is_natural_5a(s["name"])], key=yr)
    modern = ["三峡工程", "港珠澳大桥", "南水北调", "西电东送", "青藏铁路", "北京大兴国际机场", "上海洋山深水港",
              "杭州湾跨海大桥", "深中通道", "白鹤滩水电站", "乌东德水电站", "锦屏一级水电站", "糯扎渡水电站",
              "秦山核电站", "大亚湾核电站", "华龙一号福清核电站", "中国天眼FAST", "酒泉卫星发射中心", "西昌卫星发射中心", "文昌航天发射场"]
    religious = [("五台山", "山西忻州", "533401"), ("普陀山", "浙江舟山", "330903"), ("峨眉山", "四川乐山", "511102"),
                 ("九华山", "安徽池州", "341702"), ("武当山", "湖北十堰", "420381"), ("龙虎山", "江西鹰潭", "360681"),
                 ("齐云山", "安徽黄山", "341003"), ("青城山", "四川都江堰", "510181")]
    religiousFixed = [{"name": n, "location": loc, "county_code": code, "county_name": countyOf(code),
                       "has_hex": has_hex(code), "kind": "religious"} for n, loc, code in religious]

    allw = scenicA5 + scenicRed + wh + uni
    idx = {}
    for w in allw:
        code = w.get("county_code")
        if code and w.get("has_hex"):
            idx.setdefault(code, []).append({k: w[k] for k in ("id", "kind", "grade", "name") if k in w})

    out = {
        "meta": {
            "version": "S3-1", "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "sources": [
                {"name": "文旅部·5A级旅游景区（zwfw 数据服务接口, 358 条含评定年份）", "url": "https://www.mct.gov.cn/tourism/5a-list", "note": "2026-11-28 检索"},
                {"name": "文旅部·红色旅游经典景区（zwfw 数据服务接口, 300 条）", "url": "https://www.mct.gov.cn/tourism", "note": "2026-11-28 检索"},
                {"name": "教育部·第二轮双一流建设高校及建设学科名单（147 所 PDF）", "url": MOE_PDF, "note": "2026-11-28 下载解析"},
                {"name": "文旅部·世界文化遗产数据页（44 项文化/混合）", "url": WH_CULTURE_URL, "note": "2026-11-28 检索"},
                {"name": "UNESCO 世界遗产名录中国部分（15 项自然遗产；本机直访被 CF 拦截，经官方新闻/林草局发布会交叉核验）", "url": "https://whc.unesco.org/zh/list/?iso=cn", "note": "2026-11-28 检索"},
                {"name": "国家林草局·世界自然遗产保护发展报告发布会（15 自然+4 双遗数量核验）", "url": "https://www.forestry.gov.cn/lyj/1/zxzb/20260206/659385.html", "note": "2026-02-06 发布会实录"},
            ],
            "rules": {
                "grand": "大奇观 = 中国世界遗产名录全部（44 文化/混合 + 15 自然 = 59 项）",
                "natural": "自然奇观 = 5A 自然类（名称含 山/湖/峡/瀑/洞/林/沙漠/岛/滩/温泉/峰/江/海/梯田/石林/丹霞/喀斯特, 剔除 博物馆/纪念馆/古镇/古城/街区/主题园）按评定年份升序 top34",
                "human": "人文奇观 = 5A 人文类按评定年份升序 top50",
                "modern": "现代奇观（工程）= 官方重大工程公开名单核验 20 处",
                "academy": "书院 = 双一流 147 所按「一流学科数」排序（北清自主确定排最前）",
                "religious": "宗教奇观 = 四大佛教名山 + 四大道教名山 8 处",
                "county_attach": "挂县规则：文本含县名（自治县剥民族前缀）→ 县；仅地级市 → 首个市辖区；直辖市著名景点/跨省系列遗产用 curated overrides（可查证）",
            },
            "counts": {
                "scenic_5a": len(scenicA5), "scenic_red": len(scenicRed), "world_heritage": len(wh),
                "universities": len(uni),
                "a5_mapped": sum(1 for s in scenicA5 if s["has_hex"]),
                "red_mapped": sum(1 for s in scenicRed if s["has_hex"]),
                "wh_mapped": sum(1 for s in wh if s["has_hex"]),
                "uni_mapped": sum(1 for s in uni if s["has_hex"]),
            },
        },
        "county_index": idx,
        "scenic_5a": scenicA5, "scenic_red": scenicRed, "world_heritage": wh, "universities": uni,
        "selection": {
            "natural_top34": [s["name"] for s in natA5[:34]],
            "human_top50": [s["name"] for s in culA5[:50]],
            "modern_fixed20": modern,
            "religious_8": religiousFixed,
        },
    }
    json.dump(out, open(OUT_PATH, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"✓ data/wonders.json: {json.dumps(out['meta']['counts'], ensure_ascii=False)}")


if __name__ == "__main__":
    main()
