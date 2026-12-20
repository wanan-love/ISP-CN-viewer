/** Shared carrier / region / category constants. */

export const CARRIERS = {
  cmcc: { id: 'cmcc', name: '中国移动', short: '移动', color: '#1677ff', official: 'https://www.10086.cn/' },
  ctcc: { id: 'ctcc', name: '中国电信', short: '电信', color: '#0a7cff', official: 'https://www.189.cn/' },
  cucc: { id: 'cucc', name: '中国联通', short: '联通', color: '#e60027', official: 'https://www.10010.com/' },
  cbn: { id: 'cbn', name: '中国广电', short: '广电', color: '#d4380d', official: 'https://www.10099.com.cn/' },
};

/** Standard two-digit / six-digit administrative divisions (mainland only). */
export const PROVINCES = [
  { code: '110000', name: '北京', fullName: '北京市' },
  { code: '120000', name: '天津', fullName: '天津市' },
  { code: '130000', name: '河北', fullName: '河北省' },
  { code: '140000', name: '山西', fullName: '山西省' },
  { code: '150000', name: '内蒙古', fullName: '内蒙古自治区' },
  { code: '210000', name: '辽宁', fullName: '辽宁省' },
  { code: '220000', name: '吉林', fullName: '吉林省' },
  { code: '230000', name: '黑龙江', fullName: '黑龙江省' },
  { code: '310000', name: '上海', fullName: '上海市' },
  { code: '320000', name: '江苏', fullName: '江苏省' },
  { code: '330000', name: '浙江', fullName: '浙江省' },
  { code: '340000', name: '安徽', fullName: '安徽省' },
  { code: '350000', name: '福建', fullName: '福建省' },
  { code: '360000', name: '江西', fullName: '江西省' },
  { code: '370000', name: '山东', fullName: '山东省' },
  { code: '410000', name: '河南', fullName: '河南省' },
  { code: '420000', name: '湖北', fullName: '湖北省' },
  { code: '430000', name: '湖南', fullName: '湖南省' },
  { code: '440000', name: '广东', fullName: '广东省' },
  { code: '450000', name: '广西', fullName: '广西壮族自治区' },
  { code: '460000', name: '海南', fullName: '海南省' },
  { code: '500000', name: '重庆', fullName: '重庆市' },
  { code: '510000', name: '四川', fullName: '四川省' },
  { code: '520000', name: '贵州', fullName: '贵州省' },
  { code: '530000', name: '云南', fullName: '云南省' },
  { code: '540000', name: '西藏', fullName: '西藏自治区' },
  { code: '610000', name: '陕西', fullName: '陕西省' },
  { code: '620000', name: '甘肃', fullName: '甘肃省' },
  { code: '630000', name: '青海', fullName: '青海省' },
  { code: '640000', name: '宁夏', fullName: '宁夏回族自治区' },
  { code: '650000', name: '新疆', fullName: '新疆维吾尔自治区' },
];

export const REGION_NAMES = Object.fromEntries(PROVINCES.map((p) => [p.code, p.name]));
export const REGION_FULL_NAMES = Object.fromEntries(PROVINCES.map((p) => [p.code, p.fullName]));

export function regionName(code) {
  if (!code || code === 'national') return '全国';
  return REGION_NAMES[code] || code;
}

/** Normalised tariff categories used by every carrier. */
export const CATEGORY_ORDER = ['套餐', '加装包', '营销活动', '国际/港澳台资费', '标准资费', '其他'];

export const CHANGE_KINDS = {
  add: '新上架',
  del: '已下架',
  edit: '信息有变',
};

/** CMCC province portal codes, extracted from the official tariff page bundle. */
export const CMCC_PROVINCE_CODES = {
  北京: '100', 天津: '220', 河北: '311', 山西: '351', 内蒙古: '471',
  辽宁: '240', 吉林: '431', 黑龙江: '451', 上海: '210', 江苏: '250',
  浙江: '571', 安徽: '551', 福建: '591', 江西: '791', 山东: '531',
  河南: '371', 湖北: '270', 湖南: '731', 广东: '200', 广西: '771',
  海南: '898', 重庆: '230', 四川: '280', 贵州: '851', 云南: '871',
  西藏: '891', 陕西: '290', 甘肃: '931', 青海: '971', 宁夏: '951',
  新疆: '991',
};

/** China Telecom provCode values, extracted from the official tariff page bundle. */
export const CTCC_PROVINCE_CODES = {
  北京: '609001', 天津: '609902', 河北: '609906', 山西: '609907', 内蒙古: '609908',
  辽宁: '609905', 吉林: '609909', 黑龙江: '609910', 上海: '600102', 江苏: '600103',
  浙江: '600104', 安徽: '600301', 福建: '600105', 江西: '600305', 山东: '609903',
  河南: '609904', 湖北: '600202', 湖南: '600203', 广东: '600101', 广西: '600302',
  海南: '600403', 重庆: '600304', 四川: '600201', 贵州: '600402', 云南: '600205',
  西藏: '600406', 陕西: '600204', 甘肃: '600401', 青海: '600405', 宁夏: '600404',
  新疆: '600303',
};
export const CTCC_NATIONAL_CODE = '1000000037';

/** China Broadnet area codes, from /busi/qryAreaList. City-level GZ00/SZ00 are skipped. */
export const CBN_PROVINCE_CODES = {
  北京: 'BJ00', 天津: 'TJ00', 河北: 'HB00', 山西: 'SX00', 内蒙古: 'NMG0',
  辽宁: 'LN00', 吉林: 'JL00', 黑龙江: 'HLJ0', 上海: 'SH00', 江苏: 'JS00',
  浙江: 'ZJ00', 安徽: 'AH00', 福建: 'FJ00', 江西: 'JX00', 山东: 'SD00',
  河南: 'HN01', 湖北: 'HB01', 湖南: 'HN00', 广东: 'GD00', 广西: 'GX00',
  海南: 'HN02', 重庆: 'CQ00', 四川: 'SC00', 贵州: 'GZ01', 云南: 'YN00',
  西藏: 'XZ00', 陕西: 'SX01', 甘肃: 'GS00', 青海: 'QH00', 宁夏: 'NX00',
  新疆: 'XJ00',
};
export const CBN_NATIONAL_CODE = 'ZZZZ';

export const CN_DATE = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
