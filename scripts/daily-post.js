#!/usr/bin/env node
/**
 * 每日发文生成器 —— 副业掘金 (fuye.72tool.com)
 * ------------------------------------------------------------------
 * 从 315 项目库原文 (data/315-raw/project-originals.json) 中取出尚未发布的
 * 项目，按「忠实原文摘录 + 中立运作说明 + 风险提示」结构生成中英双语文章，
 * 追加到 data/posts.json，并写入发布状态 data/post-state.json 防止重复。
 *
 * 原文段落 (passages[].text) 原样保留，不改写、不润色；来源与配图以链接形式
 * 保留，避免外链图片被构建器的相对路径前缀破坏。
 *
 * 用法：
 *   node scripts/daily-post.js                # 默认生成 2 篇
 *   node scripts/daily-post.js --count 1      # 指定篇数 (1-5)
 *   node scripts/daily-post.js --dry          # 预演，不写文件
 *
 * 输出：
 *   - 更新 data/posts.json、data/post-state.json
 *   - 写 data/last-post-urls.txt（逗号分隔的新文章绝对 URL，供 IndexNow 增量推送）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'data');
const ORIGINALS = path.join(DATA, '315-raw', 'project-originals.json');
const META = path.join(DATA, 'project-posts.json');
const POSTS = path.join(DATA, 'posts.json');
const STATE = path.join(DATA, 'post-state.json');
const URLS_OUT = path.join(DATA, 'last-post-urls.txt');

const BASE = 'https://fuye.72tool.com';

// ---- 参数 ----
const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
const countIdx = argv.indexOf('--count');
let DAILY_COUNT = 2;
if (countIdx > -1) {
  const n = parseInt(argv[countIdx + 1], 10);
  if (Number.isFinite(n)) DAILY_COUNT = Math.max(1, Math.min(5, n));
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.error(`✗ 无法解析 ${file}: ${e.message}`); process.exit(1); }
}

const originals = readJson(ORIGINALS, null);
// posts.json 顶层为对象 { posts: [...] }（Decap CMS 要求），兼容旧数组格式
const postsData = readJson(POSTS, { posts: [] });
const posts = Array.isArray(postsData) ? postsData : (postsData.posts || []);
const state = readJson(STATE, { publishedIds: [], log: [] });
const metaList = (readJson(META, { posts: [] }).posts) || [];

if (!originals || !Array.isArray(originals.projects)) {
  console.error(`✗ 缺少或无效 ${ORIGINALS}`);
  process.exit(1);
}

const metaById = new Map(metaList.map(m => [m.id, m]));
const published = new Set((state.publishedIds || []).map(Number));

// 尚未发布、且确实有原文段落的项目；保持项目库原有顺序（出现频次由高到低）
const candidates = originals.projects.filter(p =>
  !published.has(Number(p.id)) && Array.isArray(p.passages) && p.passages.length
);

if (!candidates.length) {
  console.log('✓ 没有可发布的新项目（6708 个已全部发完）');
  fs.writeFileSync(URLS_OUT, '', 'utf8');
  process.exit(0);
}

const picked = candidates.slice(0, DAILY_COUNT);

// ---- 文案常量（中立科普，不改写原文）----
const EMOJI = { crypto: '₿', cashback: '🎁', task: '📝', game: '🎮', farm: '🌱', other: '🔎' };

const MECHANISM = {
  crypto: {
    zh: ['这类项目通常打着「算力 / 区块链 / 预测交易」旗号，宣称靠算法或涨跌预测获利。', '常见套路是先用小额收益取信，再诱导加大投入或拉人返佣，最终可能因平台关停或无法提现而损失。'],
    en: ['Such projects often claim profits via "computing power / blockchain / price prediction".', 'A common pattern: small early payouts build trust, then larger deposits or referral rewards are pushed, until withdrawals fail.']
  },
  farm: {
    zh: ['这类项目以「合成 / 养殖 / 农场」为玩法，靠每日签到、看广告加速来累积虚拟资产。', '收益多来自拉新与广告分成，提现门槛会随金额提高，后期往往需要不断拉人才能维持。'],
    en: ['These use "merge / farming" gameplay, accumulating virtual assets via daily check-ins and ads.', 'Payouts mostly come from referrals and ad revenue; withdrawal thresholds rise, often requiring constant recruiting.']
  },
  task: {
    zh: ['这类项目以「看广告 / 阅读 / 做任务」给奖励，单价通常很低。', '常见问题是任务量骤减、提现门槛过高，或以会员费、解冻费名义要求先交钱。'],
    en: ['These pay small rewards for ads, reading or tasks.', 'Common issues: tasks dry up, high withdrawal thresholds, or demands for membership / "unlock" fees.']
  },
  game: {
    zh: ['这类项目包装成游戏，用「神装 / 红包 / 交易」吸引投入时间和金钱。', '需警惕游戏道具无法兑现、账号被封，以及诱导充值的「首充返利」。'],
    en: ['These are packaged as games, using "gear / red packets / trading" to attract time and money.', 'Watch for non-cashable items, banned accounts and "first-top-up rebate" lures.']
  },
  cashback: {
    zh: ['这类项目以「返佣 / 福利 / 提现秒到」为卖点，常见于分销或拉新场景。', '多级返佣结构往往依赖持续拉人，一旦新增停滞，返佣就会中断。'],
    en: ['These sell "cashback / rewards / instant withdrawal", often in referral schemes.', 'Multi-level rebates depend on constant recruiting; when growth stops, payouts stop.']
  },
  other: {
    zh: ['这类项目名称多变，常见做法是短期引流、快速更名，避免留下负面记录。', '对陌生项目，最稳妥的做法是先观察、不投入、查投诉。'],
    en: ['Such projects change names often, quickly rebranding to avoid negative records.', 'For unfamiliar projects, the safest approach is to observe, not invest, and check complaints.']
  }
};

const RISK_ZH = [
  '「零撸、保底收益、日入几十」是常见引流话术，实际到账常附带提现门槛、拉人要求或突然关停。',
  '涉及虚拟货币、涨跌预测、多级返佣的项目，可能触及赌博、传销或非法集资的法律红线。',
  '要求下载不明 App、实名认证、人脸识别或充值解锁的，务必先核实主体资质。',
  '本站不承诺任何收益，也不为该项目背书。参与与否、资金安全由你自行判断并承担全部责任。'
];
const RISK_EN = [
  'Claims like "free money, guaranteed returns" are common lures; actual withdrawals often require referrals or the site simply shuts down.',
  'Projects involving crypto, price prediction or multi-level referrals may cross legal lines on gambling, pyramid schemes or illegal fundraising.',
  'Be cautious if asked to install unknown apps, submit ID, face scans or pay to unlock — verify the operator first.',
  'We promise no returns and do not endorse this project. You decide and bear all responsibility for any participation.'
];
const TIP_ZH = '先查公司主体与备案、看是否需要先投入、搜是否存在大量投诉；小额测试可以，但绝不要借贷或用生活资金投入。';
const TIP_EN = 'Check the operating entity, whether upfront payment is required, and whether complaints exist. Small tests are fine — never borrow or use essential funds.';

function truncate(s, n) {
  const clean = String(s || '').replace(/\s+/g, ' ').trim();
  return clean.length > n ? clean.slice(0, n) + '…' : clean;
}

// 北京时间 YYYY-MM-DD（GitHub Actions 运行在 UTC）
function beijingDate() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function makeArticle(proj, id) {
  const meta = metaById.get(Number(proj.id)) || {};
  const type = meta.type || 'other';
  const label = meta.typeLabel || { zh: '其他项目', en: 'Other' };
  const name = proj.name;
  const nameEn = meta.nameEn || `${name} (Chinese project)`;
  const count = Number(proj.count || 0);
  const span = meta.span || (() => {
    const ds = proj.passages.map(x => x.date).filter(Boolean).sort();
    return ds.length ? `${ds[0]} ~ ${ds[ds.length - 1]}` : '';
  })();
  const sources = [...new Set(
    (meta.sources || []).concat(proj.passages.map(x => x.link).filter(Boolean))
  )];
  const passages = [...proj.passages].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const mech = MECHANISM[type] || MECHANISM.other;
  const slug = `daily-${proj.id}`;
  const totalChars = passages.reduce((s, x) => s + String(x.text || '').length, 0);
  const readTime = Math.max(3, Math.min(12, Math.ceil(totalChars / 380)));

  const zh = [
    { type: 'p', text: `「${name}」是一个在「首码 / 零撸项目」信息源中被反复提及的项目名称（公开记录 ${count} 条）。本站不推广该项目，也不为其背书，仅按时间顺序客观摘录公开原文，供你识别与核查时参考。` },
    { type: 'h2', text: '基本信息' },
    { type: 'table', head: ['项目', '类型', '出现次数', '时间跨度'], rows: [[name, label.zh, `${count} 次`, span]] },
    { type: 'h2', text: '公开信息源原文摘录' },
    { type: 'p', text: '以下为公开信息源原文，未作改写；链接指向原始发布页，请自行核实内容的时效性与真实性。' }
  ];
  const en = [
    { type: 'p', text: `"${name}" is a project name repeatedly mentioned in Chinese "first-launch / zero-cost earning" sources (${count} public records). This site does not promote or endorse it; we only reproduce the original public text in chronological order for your verification.` },
    { type: 'h2', text: 'Basic information' },
    { type: 'table', head: ['Project', 'Type', 'Mentions', 'Active period'], rows: [[name, label.en, `${count} times`, span]] },
    { type: 'h2', text: 'Original public records (verbatim, in Chinese)' },
    { type: 'p', text: 'The passages below are reproduced verbatim from public sources and are not rewritten. Links point to the original posts — please verify timeliness and authenticity yourself.' }
  ];

  passages.forEach((ps, i) => {
    const when = ps.date || '未标注日期';
    const title = truncate(ps.title || '', 42);
    const text = String(ps.text || '').trim();
    if (!text) return;
    const linkLine = `原文：[${truncate(ps.title || '来源', 30)}](${ps.link})` +
      ((ps.imgs || []).length ? ' · 配图：' + ps.imgs.map((u, j) => `[图 ${j + 1}](${u})`).join(' · ') : '');
    zh.push({ type: 'h3', text: `${i + 1}. ${when} · ${title}` });
    zh.push({ type: 'p', text });
    zh.push({ type: 'p', text: linkLine });
    en.push({ type: 'h3', text: `${i + 1}. ${when} · [Original text in Chinese]` });
    en.push({ type: 'p', text });
    en.push({ type: 'p', text: `Source: [${truncate(ps.title || 'Original post', 30)}](${ps.link})` +
      ((ps.imgs || []).length ? ' · Images: ' + ps.imgs.map((u, j) => `[${j + 1}](${u})`).join(' · ') : '') });
  });

  zh.push({ type: 'h2', text: '这类项目通常怎么运作' });
  mech.zh.forEach(t => zh.push({ type: 'p', text: t }));
  zh.push({ type: 'h2', text: '风险提示（务必阅读）' });
  zh.push({ type: 'ul', items: RISK_ZH });
  zh.push({ type: 'tip', title: '核查建议', text: TIP_ZH });
  zh.push({ type: 'h2', text: '信息来源' });
  zh.push({ type: 'p', text: sources.slice(0, 12).map((u, i) => `[来源 ${i + 1}](${u})`).join(' · ') || '暂无公开链接。' });

  en.push({ type: 'h2', text: 'How projects like this usually work' });
  mech.en.forEach(t => en.push({ type: 'p', text: t }));
  en.push({ type: 'h2', text: 'Risk warning (read carefully)' });
  en.push({ type: 'ul', items: RISK_EN });
  en.push({ type: 'tip', title: 'Verification tips', text: TIP_EN });
  en.push({ type: 'h2', text: 'Sources' });
  en.push({ type: 'p', text: sources.slice(0, 12).map((u, i) => `[${i + 1}](${u})`).join(' · ') || 'No public links recorded.' });

  return {
    id,
    slug,
    category: 'side-hustles',
    tags: [name, label.zh, '原文记录', '风险提示'],
    tagsEn: [nameEn, label.en, 'Original records', 'Risk warnings'],
    date: beijingDate(),
    readTime,
    featured: false,
    emoji: EMOJI[type] || EMOJI.other,
    title: `${name}：首码资讯原文记录与风险提示`,
    titleEn: `${nameEn}: Original Records & Risk Warnings`,
    excerpt: `「${name}」公开信息源原文摘录（${count} 条，${span}），附中立运作说明与风险提示。本站不推广、不承诺收益。`,
    excerptEn: `Verbatim public records of "${name}" (${count} mentions, ${span}) with neutral overview and risk warnings. No promotion or return promises.`,
    content: { zh, en }
  };
}

// ---- 生成 ----
const maxId = posts.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
const newPosts = picked.map((proj, i) => makeArticle(proj, maxId + i + 1));
const newUrls = newPosts.flatMap(p => [`${BASE}/post/${p.slug}.html`, `${BASE}/en/post/${p.slug}.html`]);

console.log(`原文库: ${originals.projects.length} 个项目 | 已发布: ${published.size} | 本次: ${picked.length} 篇`);
newPosts.forEach(p => console.log(`  + ${p.slug}  ${p.title}  (${p.readTime} 分钟, ${p.content.zh.length} 段)`));

if (dry) {
  console.log('\n[--dry] 未写入任何文件。将推送的 URL:');
  newUrls.forEach(u => console.log('  ', u));
  process.exit(0);
}

// 写 posts.json（追加，保持 { posts: [...] } 结构）
posts.push(...newPosts);
fs.writeFileSync(POSTS, JSON.stringify({ posts }, null, 2) + '\n', 'utf8');

// 写状态
state.publishedIds = [...published, ...picked.map(p => Number(p.id))];
state.log = state.log || [];
state.log.push({
  date: beijingDate(),
  count: newPosts.length,
  slugs: newPosts.map(p => p.slug),
  urls: newUrls
});
// 仅保留最近 200 条日志
if (state.log.length > 200) state.log = state.log.slice(-200);
fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n', 'utf8');

// 写增量 URL（供 IndexNow）
fs.writeFileSync(URLS_OUT, newUrls.join(',') + '\n', 'utf8');

console.log(`\n✓ 已写入 ${POSTS}（现 ${posts.length} 篇）`);
console.log(`✓ 已写入 ${STATE}（累计发布 ${state.publishedIds.length} 个项目）`);
console.log(`✓ 已写入 ${URLS_OUT}（${newUrls.length} 条 URL，供 IndexNow 增量推送）`);
