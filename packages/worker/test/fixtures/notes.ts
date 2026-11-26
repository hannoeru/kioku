export interface FixtureNote {
  id: string
  title: string
  body: string
  tags: string[]
}

export const notes: FixtureNote[] = [
  {
    id: 'run',
    title: 'Morning run routine',
    body: 'I run 5 km before work.',
    tags: ['health'],
  },
  {
    id: 'marathon',
    title: 'Marathon training log',
    body: 'Long runs on Sunday.',
    tags: ['health'],
  },
  {
    id: 'cf-workers',
    title: 'Cloudflare Workers basics',
    body: 'Workers execute JavaScript at the edge.',
    tags: ['cloudflare'],
  },
  {
    id: 'cf-tokyo',
    title: 'Cloudflare 東京 データセンター',
    body: 'Cloudflare has a data center in 東京 (NRT).',
    tags: ['cloudflare', '東京'],
  },
  {
    id: 'tocho',
    title: '東京都庁の展望台',
    body: '東京都庁は新宿にある。展望台は無料。',
    tags: ['観光'],
  },
  {
    id: 'tokyo',
    title: '東京',
    body: '日本の首都。',
    tags: ['地名'],
  },
  {
    id: 'kyoto',
    title: '京都の寺',
    body: '京都には多くの寺がある。',
    tags: ['観光'],
  },
  {
    id: 'tokyo-station',
    title: '東京駅の待ち合わせ',
    body: '丸の内北口で待ち合わせ。',
    tags: ['予定'],
  },
  {
    id: 'trip',
    title: 'Weekend trip plan',
    body: '東京から箱根へ行く。',
    tags: ['予定'],
  },
  {
    id: 'd1',
    title: 'D1 export limitation',
    body: 'D1 cannot export databases with FTS5 virtual tables.',
    tags: ['cloudflare', 'd1'],
  },
  {
    id: 'hyperdrive',
    title: 'Hyperdrive metadata filters',
    body: 'Create metadata indexes before inserting records.',
    tags: ['cloudflare'],
  },
  {
    id: 'sushi',
    title: '寿司の好み',
    body: 'サーモンとマグロが好き。',
    tags: ['preference'],
  },
  {
    id: 'card',
    title: 'カードの暗証番号',
    body: 'カードは財布に入れる。',
    tags: ['生活'],
  },
  {
    id: 'cart',
    title: 'ショッピングカート',
    body: 'カートに商品を入れる。',
    tags: ['生活'],
  },
  {
    id: 'percent',
    title: '100% uptime goal',
    body: 'Target 99.9 percent, not 100%.',
    tags: ['ops'],
  },
  {
    id: 'snake',
    title: 'snake_case naming',
    body: 'Use snake_case for SQL columns.',
    tags: ['style'],
  },
  {
    id: 'cafe',
    title: 'Café opening hours',
    body: 'The café opens at 8.',
    tags: ['food'],
  },
  {
    id: 'go',
    title: 'Go',
    body: 'Go language notes.',
    tags: ['code'],
  },
  {
    id: 'do',
    title: 'Durable Objects',
    body: 'SQLite storage.',
    tags: ['cloudflare'],
  },
  {
    id: 'do-limits',
    title: 'Durable Objects storage limits',
    body: 'Durable Objects store up to 10 GB. Durable Objects on Free store less.',
    tags: ['cloudflare', 'durable', 'objects'],
  },
]
