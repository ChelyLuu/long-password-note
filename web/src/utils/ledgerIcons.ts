import type { SelectOption } from '../types';

// 记账 / 标签可选的图标集合（从设置页抽出，供账簿账户与分类管理复用）
export const ICON_OPTIONS: SelectOption[] = [
  { value: 'folder', label: '文件夹', icon: 'folder' },
  { value: 'key', label: '钥匙', icon: 'key' },
  { value: 'wallet', label: '钱包', icon: 'wallet' },
  { value: 'coins', label: '现金', icon: 'coins' },
  { value: 'creditCard', label: '银行卡', icon: 'creditCard' },
  { value: 'loan', label: '贷款', icon: 'loan' },
  { value: 'huabei', label: '花呗', icon: 'huabei' },
  { value: 'interest', label: '利息', icon: 'interest' },
  { value: 'home', label: '居家', icon: 'home' },
  { value: 'cart', label: '购物', icon: 'cart' },
  { value: 'car', label: '交通', icon: 'car' },
  { value: 'coffee', label: '餐饮', icon: 'coffee' },
  { value: 'heart', label: '医疗', icon: 'heart' },
  { value: 'film', label: '娱乐', icon: 'film' },
  { value: 'briefcase', label: '工资', icon: 'briefcase' },
  { value: 'smartphone', label: '通讯', icon: 'smartphone' },
  { value: 'trendingUp', label: '理财', icon: 'trendingUp' },
  { value: 'book', label: '账本', icon: 'book' },
  { value: 'star', label: '星标', icon: 'star' },
  { value: 'shield', label: '盾牌', icon: 'shield' },
  { value: 'tag', label: '标签', icon: 'tag' },
  { value: 'globe', label: '网络', icon: 'globe' },
  { value: 'refresh', label: '订阅', icon: 'refresh' },
  { value: 'sparkles', label: '礼金', icon: 'sparkles' },
  { value: 'receipt', label: '票据', icon: 'receipt' },
  { value: 'mail', label: '邮件', icon: 'mail' },
  { value: 'cloudDrive', label: '网盘', icon: 'cloudDrive' },
  { value: 'cloudServer', label: '云服务器', icon: 'cloudServer' },
  { value: 'appWindow', label: 'APP', icon: 'appWindow' },
  { value: 'database', label: '数据库', icon: 'database' },
  { value: 'code', label: '开发/代码', icon: 'code' },
  { value: 'keySquare', label: '密钥/证书', icon: 'keySquare' },
  { value: 'wifi', label: 'Wi-Fi/路由器', icon: 'wifi' },
  { value: 'laptop', label: '电脑设备', icon: 'laptop' },
  { value: 'share', label: '社交', icon: 'share' },
  { value: 'gamepad', label: '游戏', icon: 'gamepad' }
];

// 记账功能专用图标集合：在通用集合基础上补充支付方式图标
export const LEDGER_ICON_OPTIONS: SelectOption[] = [
  ...ICON_OPTIONS,
  { value: 'wechat', label: '微信', icon: 'wechat' },
  { value: 'alipay', label: '支付宝', icon: 'alipay' }
];
