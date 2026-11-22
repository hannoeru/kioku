import type { EvalNote } from '../types'

export const longNotes: EvalNote[] = [
  {
    path: 'projects/kioku/architecture-notes',
    title: 'Kioku architecture notes',
    type: 'note',
    tags: ['kioku', 'architecture'],
    body: `## Overview

Kioku is a single-owner memory server. One Worker serves OAuth, the MCP endpoint, a small REST API and later the dashboard. The owner deploys it to their own Cloudflare account, so no data leaves that account. Every agent the owner uses, from chat apps to coding agents in a terminal, talks to the same /mcp endpoint and sees the same notes.

The Worker itself keeps no state. It reads the auth context that the OAuth provider attaches to each request and calls the vault Durable Object over RPC. A vault is a separate memory namespace such as personal or work, and each vault is one Durable Object addressed by its name.

## Write flow

A write first passes the secret scanner. If a rule matches, the write stops and the client gets the rule ids. Next comes the tombstone check: if the content hash matches a note that the owner deleted, the write stops with the date of the deletion. Then the duplicate check runs before the commit. It looks for the same topic key, the same title ignoring case, or a similar title, and from M2 also for a note with a similar meaning. With on_duplicate set to return, the write stops and returns the candidates so the agent can edit the existing note instead.

If the write goes ahead, one transaction inserts the note, the first version, the FTS rows and the audit row. Supersession happens only when the client asks for it with supersedes or supersede_topic. After the commit the Durable Object sends an index job to the Queue and returns the note id, version and path. Keyword search sees the note at once; semantic search sees it a few seconds later.

## Indexer

The Queue consumer loads the committed note and writes its Markdown mirror to R2. It then extracts observations and links from the body and stores them back in the vault. From M2 it also splits the body into chunks along headings, prefixes each chunk with the note title, embeds the chunks whose hash changed and upserts the vectors into Vectorize in the vault namespace. Vectors of chunks that no longer exist are deleted. Failed jobs retry with exponential backoff, from 10 seconds up to five minutes.

## Search

Keyword search runs two FTS5 tables in the vault: one with the unicode61 tokenizer for whole words, and one with trigram for Japanese text without spaces. Hybrid search adds a Vectorize query filtered to active notes, and fuses the lists with reciprocal rank fusion. Exact title matches always come first. Results are snippets, so a search costs few tokens; the agent reads the full note with memory_read only when it needs it.

## Forget

Archive sets the status to archived and removes the note's vectors. Delete removes the rows, versions, FTS entries, vectors and the mirror object, and writes a tombstone so that an import does not bring the note back. Two copies survive for up to 30 days and cannot be purged on demand: the Durable Object point-in-time history and the nightly R2 snapshots. The forget result names both and the date each copy expires.

## Backup and drift

A nightly cron writes a snapshot to R2: a JSONL file that holds notes, note versions, audit rows and tombstones, plus a zip of the Markdown mirror and a manifest. A lifecycle rule deletes snapshots after 30 days. The same cron runs a reconcile job that compares the rows in the Durable Object with the vector ids in Vectorize and the keys in R2. It repairs missing vectors and stale mirror objects, and the dashboard will show what it found as a drift panel.

## Open questions

Whether Kioku should replace Notion as the shared memory layer or sit next to it is still open. Another open point is whether Markdown in git should become the source of truth, with the Durable Object as an index that can be rebuilt.`,
  },
  {
    path: 'notes/moving-checklist',
    title: '引越しの手続きまとめ',
    type: 'note',
    tags: ['home', 'documents'],
    body: `## 二か月前まで

まず今の部屋の解約予告の期限を契約書で確認する。前のマンションは解約の一か月前までに書面で通知する決まりだった。新居の契約では、初期費用として敷金一か月、礼金一か月、仲介手数料、火災保険、鍵の交換代がかかった。引越し業者は三社から見積もりを取り、訪問見積もりのときに段ボールの数と大型家具を伝えた。繁忙期の三月は料金が高いので、平日の午前便にすると数万円安くなった。

## 一か月前まで

インターネット回線の移転を申し込む。光回線は工事の予約が埋まりやすく、三週間以上待つこともある。電気とガスと水道は、それぞれのウェブサイトで使用停止と使用開始の日付を入れる。ガスの開栓は立ち会いが必要なので、引越し当日の午後に予約した。子どもがいる場合は、保育園の転園の相談も早めに区役所でしておく。転園先が決まらないと、育休の延長や勤務時間の調整が必要になることがある。

## 二週間前まで

粗大ゴミの収集は区のウェブサイトで申し込み、二週間以上先の日付しか選べないことが多い。ソファと古い本棚はこの方法で出した。シール代はコンビニで買う。冷蔵庫と洗濯機は家電リサイクル法の対象なので粗大ゴミでは出せず、買い替えの店に引き取ってもらった。郵便局の転居届はオンラインの e転居で出せて、届け出から一年間、旧住所あての郵便が新住所に転送される。

## 引越し当日

搬出の前に、電気・ガス・水道のメーターの数字を写真に撮っておく。旧居の退去立ち会いでは、壁の汚れや床の傷について、入居時の写真を見せると原状回復の費用で揉めにくい。鍵はすべて返却し、返却したことを書面にしてもらう。新居では、家具を入れる前に部屋の傷を写真で記録した。

## 引越し後の手続き

転入届は引越しから十四日以内に新しい区役所に出す。マイナンバーカードの住所変更も同じ窓口で一緒にできる。運転免許証の住所変更は警察署か免許センターで、新しい住民票か、住所変更後のマイナンバーカードを持っていく。銀行、証券会社、クレジットカード、携帯電話、勤務先の人事にも新住所を届ける。車がある場合は、車庫証明を取り直してから車検証の住所を変える必要があり、これに二週間かかった。NHK の住所変更はウェブで五分で終わる。最後に、通販サイトに登録している配送先の住所を全部書き換えるのを忘れやすいので、リストにしておくとよい。`,
  },
  {
    path: 'projects/payments-migration',
    title: 'Card payment provider migration plan',
    type: 'project',
    topic_key: 'work/payments-migration',
    tags: ['work', 'payments'],
    body: `## Goal

Move card payments from the old provider to the new one by the end of the first half of the fiscal year, without downtime and without double charges. The offsite in Hakone set this date. The new provider charges 0.4 percentage points less per transaction and supports 3-D Secure 2 natively, which the old provider only offers through a plugin.

## Phases

Phase one is the adapter. We add a provider interface in the payments service so that both providers sit behind the same calls: authorize, capture, refund and void. The old provider keeps all live traffic. Contract tests run against both sandboxes every night.

Phase two is shadow traffic. For one percent of authorizations, the service also sends a zero-amount verification to the new provider and compares the responses. We log mismatches in decline codes, because decline codes map differently between the providers. The mapping table lives in the repository, not in a spreadsheet.

Phase three is the ramp. New cards go to the new provider, starting with five percent of traffic for internal employees, then ten, twenty-five, fifty and one hundred percent, with at least three business days at each step. Stored cards stay on the old provider until their tokens are migrated in a batch job that the provider runs for us.

Phase four is cleanup. After the stored-card migration, the old provider receives only refunds for older charges. Its contract ends ninety days after the last capture.

## Risks

The biggest risk is double capture during the ramp, when a retry goes to a different provider than the first attempt. Every request carries an idempotency key, and the routing decision is stored with the payment, so a retry always goes to the same provider. Another risk is the settlement report: finance reconciles daily files from both providers, and the file formats differ.

## Rollback

Rollback is one switch: the routing flag in LaunchDarkly sends all new authorizations back to the old provider within a minute. Payments that were already authorized on the new provider are still captured there. Finance keeps reading settlement files from both providers until the end of the quarter, even after a rollback.

## Owners

Tanaka-san owns the adapter and the contract tests. I own the shadow traffic, the decline code mapping and the dashboards. Mika signs off on each ramp step.`,
  },
  {
    path: 'notes/furusato-nozei',
    title: 'ふるさと納税と確定申告のメモ',
    type: 'note',
    tags: ['money', 'documents'],
    body: `## ふるさと納税の上限

ふるさと納税は、寄付した金額から二千円を引いた分が所得税と住民税から控除される。ただし控除には上限があり、年収や家族構成で変わる。うちは共働きで子どもが一人なので、ポータルサイトのシミュレーターで出した上限の目安は年に九万円前後だった。上限を超えた分は単なる寄付になるので、年末にまとめて寄付するときは、その年の源泉徴収票の見込み額で計算し直す。

## 返礼品の選び方

返礼品は、普段買うものを選ぶと家計の節約になる。米、トイレットペーパー、冷凍の魚などが定番。冷凍品は届く日を指定できないことが多く、冷凍庫が一杯になったことがあるので、一度に頼みすぎない。寄付の受領証明書は自治体から郵送で届くので、確定申告まで一つのファイルにまとめておく。

## ワンストップ特例と確定申告

会社員で確定申告をしない人は、ワンストップ特例制度を使えば申告なしで控除が受けられる。ただし寄付先は一年で五つの自治体までで、翌年の一月十日までに申請書を各自治体に送る必要がある。六つ目の自治体に寄付した年や、医療費控除などで確定申告をする年は、ワンストップ特例は無効になり、すべての寄付を確定申告に書く。

うちは個人開発のアプリに副業収入があるので、毎年確定申告をしている。そのためワンストップ特例は使わず、寄付の記録は全部申告書に入れる。e-Tax ではマイナポータル連携を使うと、ふるさと納税の寄付の記録をポータルサイトから自動で取り込める。

## 確定申告のその他のメモ

副業の所得が二十万円を超えると確定申告が必要になる。アプリの売上は App Store の支払いレポートで確認し、開発用の Apple Developer Program の年会費やサーバー代は経費にする。住民税の徴収方法は「自分で納付」を選ぶと、副業の分の住民税が会社の給与から天引きされない。申告の期限は三月十五日で、還付だけなら一月から出せる。`,
  },
  {
    path: 'facts/kioku-rrf',
    title: 'Reciprocal rank fusion in Kioku',
    type: 'fact',
    tags: ['kioku', 'search'],
    body: `Kioku fuses ranked lists with reciprocal rank fusion: each list adds 1 / (k + rank) to a note's score, with k = 60. The exact-title match is always ranked first, before the fused score.`,
  },
  {
    path: 'facts/kioku-body-cap',
    title: 'ノート本文の上限は 64KB',
    type: 'fact',
    tags: ['kioku', 'limits'],
    body: `Durable Object の SQL 文は 100KB、行は 8MB が上限なので、Kioku はノート本文を 64KB までにしている。長い資料はリンクでつないだ複数のノートに分ける。`,
  },
  {
    path: 'facts/camera',
    title: 'Camera gear',
    type: 'fact',
    tags: ['hardware', 'photo'],
    body: `Fujifilm X-T5 with the 18-55 mm kit lens and a 35 mm f/1.4. Photos sync to Google Photos from the phone; RAW files go to the NAS in the closet and to Backblaze every night.`,
  },
  {
    path: 'facts/nas-backup',
    title: 'NAS のバックアップ設定',
    type: 'fact',
    tags: ['homelab', 'backup'],
    body: `クローゼットの Synology DS224+ に写真と書類を置いている。Hyper Backup で毎晩 3 時に Backblaze B2 へ暗号化してバックアップ。ディスクは 4TB の 2 台で RAID 1。`,
  },
  {
    path: 'preferences/kids-weekend',
    title: '週末の子どもとの過ごし方',
    type: 'preference',
    tags: ['family'],
    body: `土曜の午前は砧公園か二子玉川の河原で遊ぶ。雨の日は世田谷の児童館か、科学館のキッズスペース。お昼寝が 13 時からなので、外出は午前中に終える。`,
  },
  {
    path: 'events/flu-shot',
    title: 'Flu shots in November',
    type: 'event',
    tags: ['health', 'family'],
    body: `Got the flu vaccine on 8 November 2026 at the clinic near the office. Hinata got her two doses at the pediatric clinic, four weeks apart. The ward subsidizes children's shots, so bring the coupon.`,
  },
  {
    path: 'tasks/kioku-eval-set',
    title: 'Build the Kioku eval set',
    type: 'task',
    tags: ['kioku', 'eval'],
    body: `Collect about 100 real questions, half in Japanese, with the notes that answer each one. Measure recall@5 and MRR for keyword-only, vector-only and hybrid search, and gate ranking changes on the result.`,
  },
  {
    path: 'facts/bicycle',
    title: '自転車',
    type: 'fact',
    tags: ['transport'],
    body: `電動アシスト自転車はパナソニックのギュット・クルームで、子ども乗せ付き。駐輪場は月 2,000 円の区営。防犯登録の番号は保証書の裏。タイヤの空気は月一回入れる。`,
  },
  {
    path: 'preferences/desk-setup',
    title: 'Desk setup at home',
    type: 'preference',
    tags: ['hardware', 'work'],
    body: `Standing desk from FlexiSpot, a 27-inch 4K monitor on an arm, and a split keyboard (Moonlander) with a Colemak-DH layout. Standing for the first hour after lunch helps avoid the afternoon dip.`,
  },
]
