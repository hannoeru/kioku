import type { EvalNote } from '../types'

export const chineseNotes: EvalNote[] = [
  {
    path: 'facts/taipei-family-home',
    title: '臺北的老家',
    type: 'fact',
    tags: ['family', 'taiwan'],
    body: `老家在臺北市大安區，離捷運站走路五分鐘。爸媽每週六早上去傳統市場買菜。`,
  },
  {
    path: 'preferences/bubble-tea',
    title: '珍珠奶茶的喜好',
    type: 'preference',
    tags: ['food', 'taiwan'],
    body: `喜歡半糖少冰的珍珠奶茶。最常去的店在台北車站附近，回國時一定會買。`,
  },
  {
    path: 'facts/nhi-card',
    title: '全民健保卡',
    type: 'fact',
    tags: ['health', 'taiwan'],
    body: `健保卡放在錢包的夾層。回臺灣看牙醫時要帶健保卡，掛號費大約一百五十元。`,
  },
  {
    path: 'events/taiwan-trip-2026',
    title: '2026 年十月回臺灣',
    type: 'event',
    tags: ['travel', 'taiwan'],
    body: `十月回臺灣一週。先在高雄跟大學同學吃飯，然後搭高鐵回臺北陪爸媽。`,
  },
  {
    path: 'facts/scooter-license',
    title: '機車駕照',
    type: 'fact',
    tags: ['taiwan'],
    body: `機車駕照是在臺北監理站考的，有效期限到 2031 年。換照要帶身分證和照片。`,
  },
  {
    path: 'facts/roc-id-card',
    title: '中華民國身分證',
    type: 'fact',
    tags: ['taiwan', 'documents'],
    body: `身分證放在東京家裡的保險箱。字號只記在密碼管理器，不寫進筆記。`,
  },
  {
    path: 'facts/api-key-rotation',
    title: 'ＡＰＩ金鑰輪替',
    type: 'fact',
    tags: ['security'],
    body: `每九十天輪替一次ＡＰＩ金鑰。提醒設在行事曆，舊的金鑰在新金鑰上線一天後停用。`,
  },
  {
    path: 'notes/nas-memory-upgrade',
    title: '家里 NAS 内存升级',
    type: 'note',
    tags: ['homelab'],
    body: `家里 NAS 的内存从 8GB 升级到 32GB，之后数据库查询明显变快。下次升级前先确认主板支持的最大容量。`,
  },
  {
    path: 'decisions/personal-vector-search',
    title: '个人项目的向量检索',
    type: 'decision',
    tags: ['search'],
    body: `个人项目的向量检索直接用 SQLite 全表扫描，不另外部署向量数据库。

- [reason] 笔记不到一万条，全表扫描足够快 #search`,
  },
  {
    path: 'facts/shanghai-payment',
    title: '上海出差的付款方式',
    type: 'fact',
    tags: ['travel', 'china'],
    body: `在上海出差时用微信支付付款，绑定的是招商银行的卡。出租车和便利店都能扫码。`,
  },
  {
    path: 'preferences/hotpot',
    title: '火锅口味',
    type: 'preference',
    tags: ['food'],
    body: `吃火锅喜欢鸳鸯锅，不吃香菜。蘸料要芝麻酱加一点辣油。`,
  },
]
