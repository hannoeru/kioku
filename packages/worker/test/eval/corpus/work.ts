import type { EvalNote } from '../types'

export const workNotes: EvalNote[] = [
  {
    path: 'projects/kioku/primary-store',
    title: 'Kioku primary store: one SQLite Durable Object per vault',
    type: 'decision',
    topic_key: 'kioku/primary-store',
    tags: ['kioku', 'cloudflare'],
    body: `Each vault lives in its own SQLite-backed Durable Object. All writes for a vault run in one thread, so version checks never race.

- [reason] D1 cannot export a database that has FTS5 tables #d1
- [reason] Serialized writes stop lost updates between parallel agents #consistency
- relates_to [[Kioku keyword search]]`,
  },
  {
    path: 'projects/kioku/keyword-search',
    title: 'Kioku keyword search',
    type: 'project',
    tags: ['kioku', 'search'],
    body: `Keyword search uses two FTS5 tables: unicode61 for whole words and trigram for Japanese substrings. Results from both lists are fused with reciprocal rank fusion, k = 60. Queries shorter than three characters fall back to LIKE on titles, because trigram needs at least three characters.`,
  },
  {
    path: 'projects/kioku/embedding-model',
    title: 'Embedding model for Kioku is bge-m3',
    type: 'decision',
    topic_key: 'kioku/embedding-model',
    tags: ['kioku', 'workers-ai'],
    body: `Use @cf/baai/bge-m3 on Workers AI for note and query embeddings. It returns 1024 dimensions and handles Japanese and English in one vector space.

- [reason] Multilingual, so an English question can find a Japanese note #multilingual
- [reason] Cheap: about 1,075 neurons per million tokens #cost
- [rejected] OpenAI text-embedding-3: needs a second vendor and an API key`,
  },
  {
    path: 'projects/kioku/vector-storage-size',
    title: 'One chunk vector takes 4 KB of vault storage',
    type: 'fact',
    tags: ['kioku', 'vectors', 'limits'],
    body: `A chunk vector is 1024 float32 values, so 4,096 bytes in the chunks table. 5,000 chunks take 20 MB of Durable Object storage. Workers Paid includes 5 GB-month of SQLite storage.`,
  },
  {
    path: 'projects/kioku/auth-github',
    title: 'Kioku sign-in uses GitHub only',
    type: 'decision',
    topic_key: 'kioku/sign-in',
    tags: ['kioku', 'auth'],
    body: `The only sign-in method is a GitHub App with no permissions. The allowlist holds numeric GitHub user IDs, never logins, because a login can be renamed and claimed by someone else.

- [reason] One identity for the dashboard and all MCP clients
- [rejected] Email magic links: needs an email provider`,
  },
  {
    path: 'projects/kioku/m2-plan',
    title: 'Kioku M2: semantic recall',
    type: 'project',
    tags: ['kioku', 'roadmap'],
    body: `M2 adds the Queue indexer that embeds chunks and stores the vectors in the vault, hybrid search with RRF, and near-duplicate checks by meaning when a note is written. The exit criterion is that hybrid search beats keyword-only search on the eval set.`,
  },
  {
    path: 'projects/kioku/mirror-r2',
    title: 'Kioku mirrors every note to R2 as Markdown',
    type: 'fact',
    tags: ['kioku', 'r2', 'backup'],
    body: `After each commit, the Queue consumer writes notes/<vault>/<path>.md to the R2 bucket with YAML frontmatter. A conditional put keeps an older job from overwriting a newer copy. The mirror is enough to rebuild the current notes, but not the version history.`,
  },
  {
    path: 'projects/dotfiles/nix-darwin',
    title: 'Dotfiles: nix-darwin with home-manager',
    type: 'project',
    tags: ['dotfiles', 'nix', 'macos'],
    body: `The Mac setup is a flake with nix-darwin and home-manager. Homebrew casks are declared in the same flake for GUI apps that nixpkgs does not ship. Rebuild with darwin-rebuild switch --flake ~/dotfiles.

- [gotcha] After a macOS major update, the /etc/zshrc hook disappears and nix is missing from PATH #macos`,
  },
  {
    path: 'decisions/package-manager-pnpm',
    title: 'Use pnpm for every JavaScript project',
    type: 'decision',
    topic_key: 'js/package-manager',
    tags: ['javascript', 'tooling'],
    body: `New projects use pnpm unless the repository already has an npm or yarn lockfile.

- [reason] Strict dependency resolution catches undeclared imports
- [reason] minimumReleaseAge blocks freshly published packages, which limits supply-chain attacks #security`,
  },
  {
    path: 'decisions/schema-library-old',
    title: 'Schema library: zod',
    type: 'decision',
    topic_key: 'js/schema-library',
    tags: ['javascript', 'validation'],
    body: `Use zod for runtime validation in all TypeScript projects. It has the largest ecosystem and good error messages.`,
  },
  {
    path: 'decisions/schema-library',
    title: 'Schema library: valibot by default, zod where a library needs it',
    type: 'decision',
    topic_key: 'js/schema-library',
    supersedes: 'decisions/schema-library-old',
    tags: ['javascript', 'validation'],
    body: `Default to valibot for runtime validation. Use zod only when a library requires it, such as the MCP SDK.

- [reason] valibot is modular, so bundles stay small in Workers #bundle-size
- [reason] Kioku needs zod for the MCP SDK, so Kioku keeps zod only`,
  },
  {
    path: 'instructions/commit-messages',
    title: 'Commit messages follow Conventional Commits',
    type: 'instruction',
    tags: ['git', 'style'],
    body: `Write every commit message and PR title as a Conventional Commit: feat, fix, docs, refactor, test, build, chore. The scope is the package name when there is one. The subject is imperative and lower case, with no period.`,
  },
  {
    path: 'instructions/no-code-comments',
    title: 'Avoid code comments unless they explain a constraint',
    type: 'instruction',
    tags: ['style'],
    body: `Do not add comments that repeat what the code says. Keep a comment only for a constraint, a workaround or a link to a bug that the code cannot express.`,
  },
  {
    path: 'instructions/japanese-replies',
    title: '日本語で質問されたら日本語で答える',
    type: 'instruction',
    tags: ['language'],
    body: `ユーザーが日本語で書いたときは日本語で返事をする。コード、コマンド、エラーメッセージは原文のまま残す。敬語は丁寧語で十分で、過度な謙譲語は使わない。`,
  },
  {
    path: 'decisions/editor-neovim',
    title: 'エディタは Neovim、設定は Lua で書く',
    type: 'decision',
    topic_key: 'tools/editor',
    tags: ['editor', 'neovim'],
    body: `メインのエディタは Neovim。設定はすべて Lua に移行し、プラグイン管理は lazy.nvim を使う。

- [理由] 起動が速く、ターミナルの中で完結する #速度
- [理由] VS Code は拡張が多すぎて重くなった
- [例外] ペアプロのときだけ VS Code の Live Share を使う`,
  },
  {
    path: 'decisions/terminal-ghostty',
    title: 'ターミナルを Ghostty に変更',
    type: 'decision',
    topic_key: 'tools/terminal',
    tags: ['terminal', 'macos'],
    body: `iTerm2 から Ghostty に乗り換えた。GPU 描画でスクロールが滑らかで、設定ファイルがテキスト一つで済む。フォントは JetBrains Mono、サイズ 14。`,
  },
  {
    path: 'facts/work-laptop',
    title: '仕事用の MacBook Pro のスペック',
    type: 'fact',
    tags: ['hardware'],
    body: `会社支給の MacBook Pro 14 インチ、M4 Pro、メモリ 48GB、SSD 1TB。資産番号は KT-2291。修理のときは情シスの窓口に資産番号を伝える。`,
  },
  {
    path: 'facts/home-server',
    title: '自宅サーバーは Intel NUC で Home Assistant を動かしている',
    type: 'fact',
    tags: ['homelab', 'home-assistant'],
    body: `リビングの棚にある Intel NUC 13 で Proxmox を動かし、その上で Home Assistant OS と AdGuard Home を仮想マシンとして起動している。UPS は APC の 550VA。停電時は約 20 分もつ。`,
  },
  {
    path: 'projects/blog/stack',
    title: 'Personal blog runs on Astro and Cloudflare Pages',
    type: 'project',
    tags: ['blog', 'astro'],
    body: `The blog is an Astro site with MDX posts, deployed to Cloudflare Pages from the main branch. Comments come from GitHub Discussions through giscus. Drafts live in the drafts/ folder and are not built.`,
  },
  {
    path: 'projects/blog/post-ideas',
    title: 'ブログに書きたいネタ',
    type: 'note',
    tags: ['blog'],
    body: `- Durable Object で全文検索を作った話
- 日本語の trigram 検索で 2 文字の単語が引っかからない問題
- nix-darwin を一年使った感想
- 子どもの保育園の申し込みで役所に三回行った話`,
  },
  {
    path: 'decisions/ci-github-actions',
    title: 'CI runs on GitHub Actions, deploys on Workers Builds',
    type: 'decision',
    topic_key: 'kioku/ci',
    tags: ['kioku', 'ci'],
    body: `GitHub Actions runs lint, typecheck, tests and a production build on each push with read-only permissions. Workers Builds watches main and deploys. No Cloudflare credentials are stored in GitHub.`,
  },
  {
    path: 'facts/oncall-rotation',
    title: 'On-call rotation at work',
    type: 'fact',
    tags: ['work', 'oncall'],
    body: `The payments team rotates on-call every Monday at 10:00 JST. Pages go to PagerDuty and then to the #pay-incident Slack channel. My next shifts are the weeks of 1 December and 12 January.`,
  },
  {
    path: 'events/incident-2026-10',
    title: '決済 API の障害（2026年10月）',
    type: 'event',
    tags: ['work', 'incident'],
    body: `10月14日の夜、決済 API のレイテンシが 8 秒まで悪化した。原因はコネクションプールの上限が 20 のままで、キャンペーンのトラフィックに耐えられなかったこと。上限を 100 に上げ、プールの使用率にアラートを追加した。ポストモーテムは社内 wiki にある。`,
  },
  {
    path: 'preferences/code-review-style',
    title: 'How I like code review comments',
    type: 'preference',
    tags: ['work', 'review'],
    body: `Short and direct. Name the defect, when it happens and why it matters. Prefix optional points with "nit:". I do not want praise padding or a summary of the PR back.`,
  },
  {
    path: 'preferences/meeting-hours',
    title: '会議は午後にまとめたい',
    type: 'preference',
    tags: ['work', 'schedule'],
    body: `午前中は集中してコードを書きたいので、会議は 14 時以降に入れてほしい。金曜の午後は会議なし。1on1 は 30 分で十分。`,
  },
  {
    path: 'facts/vpn-setup',
    title: 'Work VPN uses Tailscale with an exit node in Osaka',
    type: 'fact',
    tags: ['work', 'network'],
    body: `The company VPN is Tailscale. Production access needs the exit node osaka-1 and a hardware key. If the key is lost, ask the security team for a temporary one-day credential.`,
  },
  {
    path: 'projects/side/receipt-ocr',
    title: 'レシート読み取りアプリ（個人開発）',
    type: 'project',
    tags: ['side-project', 'ocr'],
    body: `スーパーのレシートを写真で撮って家計簿に入れる iOS アプリを作っている。OCR は Vision フレームワーク、データは SwiftData。品目名の揺れ（「ギュウニュウ」「牛乳」）を正規化する辞書が一番の課題。`,
  },
  {
    path: 'decisions/rust-for-cli',
    title: 'Write small CLIs in Rust only when startup time matters',
    type: 'decision',
    tags: ['rust', 'cli'],
    body: `Small CLIs default to TypeScript on Node with citty. Switch to Rust only when the tool runs in a shell prompt or a hook, where 50 ms of startup is noticeable.`,
  },
  {
    path: 'facts/aws-account-ids',
    title: 'Which AWS account is which',
    type: 'fact',
    tags: ['work', 'aws'],
    body: `The payments org has three AWS accounts: pay-dev for experiments, pay-stg for staging and pay-prd for production. Billing alerts for pay-dev fire at 300 USD a month.`,
  },
  {
    path: 'tasks/renew-domain',
    title: 'mysite.example のドメイン更新',
    type: 'task',
    tags: ['domain'],
    body: `mysite.example の更新期限は 2027年3月2日。レジストラは Cloudflare Registrar。自動更新はオンだが、登録しているカードの有効期限が 2027年1月なので先にカードを更新する。`,
  },
  {
    path: 'events/talk-tskaigi',
    title: 'Talk at TSKaigi 2026',
    type: 'event',
    tags: ['talk', 'typescript'],
    body: `Gave a 20-minute talk at TSKaigi 2026 in Tokyo on type-safe Durable Object RPC. About 300 people in the room. Slides are on Speaker Deck. Questions were mostly about migration of DO storage schemas.`,
  },
  {
    path: 'facts/kioku-latency-targets',
    title: 'Kioku latency targets',
    type: 'fact',
    tags: ['kioku', 'performance'],
    body: `Search p50 under 300 ms, write acknowledgment under 200 ms, and a new note visible to semantic search within 10 seconds.`,
  },
]
