#!/usr/bin/env node
/**
 * IndexNow 推送脚本
 * - 从 public/<key>.txt 读取 key（文件名即 key，不硬编码）
 * - URL 来源：默认读 dist/sitemap.xml；也可用 --urls 传逗号分隔的 URL（每日增量）
 * - 端点：api.indexnow.org + www.bing.com（IndexedURL 会被 IndexNow 联盟共享给其他引擎）
 * - 用法：
 *     node scripts/indexnow-push.js                 # 全量提交 sitemap 中所有 URL
 *     node scripts/indexnow-push.js --urls "https://fuye.72tool.com/post/x.html,https://fuye.72tool.com/"
 *     node scripts/indexnow-push.js --dry          # 只打印将要提交的 URL，不发请求
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SITEMAP = path.join(ROOT, 'dist', 'sitemap.xml');

// --- 解析参数 ---
const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
let manualUrls = null;
const uIdx = argv.indexOf('--urls');
if (uIdx > -1 && argv[uIdx + 1]) manualUrls = argv[uIdx + 1].split(',').map(s => s.trim()).filter(Boolean);

// --- 读取 key（public 目录下 <32位hex>.txt，文件名即 key）---
const keyFile = fs.readdirSync(PUBLIC).find(f => /^[0-9a-fA-F]{8,128}\.txt$/i.test(f));
if (!keyFile) {
  console.error('✗ 未找到 public/<key>.txt（文件名需为 8-128 位十六进制）');
  process.exit(1);
}
const KEY = path.basename(keyFile, '.txt');
const keyLocation = `https://fuye.72tool.com/${keyFile}`;
console.log(`Key 文件: public/${keyFile}`);
console.log(`Key location: ${keyLocation}`);

// --- 收集 URL ---
let urls = [];
if (manualUrls) {
  urls = manualUrls;
} else {
  if (!fs.existsSync(SITEMAP)) {
    console.error('✗ dist/sitemap.xml 不存在，请先 npm run build');
    process.exit(1);
  }
  const xml = fs.readFileSync(SITEMAP, 'utf8');
  urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
}
// 去重 + 只保留站内 https URL
urls = [...new Set(urls)].filter(u => /^https:\/\/fuye\.72tool\.com\//.test(u));
console.log(`待提交 URL: ${urls.length} 个`);

if (urls.length === 0) {
  console.error('✗ 没有可提交的 URL');
  process.exit(1);
}
if (urls.length > 10000) {
  console.error('✗ 单次最多 10000 个 URL，请分批');
  process.exit(1);
}
if (dry) {
  urls.slice(0, 20).forEach(u => console.log('  ', u));
  if (urls.length > 20) console.log(`   ... 其余 ${urls.length - 20} 个`);
  console.log('（--dry 模式，未发送任何请求）');
  process.exit(0);
}

// --- POST 到各端点 ---
const HOST = 'fuye.72tool.com';
const ENDPOINTS = [
  'https://api.indexnow.org/indexnow',
  'https://www.bing.com/indexnow'
];

const payload = JSON.stringify({
  host: HOST,
  key: KEY,
  keyLocation,
  urlList: urls
});

async function submit(endpoint) {
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: payload,
      signal: AbortSignal.timeout(30000)
    });
    const text = await res.text();
    return { endpoint, status: res.status, body: text.slice(0, 300) };
  } catch (e) {
    return { endpoint, status: -1, body: String(e.message || e) };
  }
}

(async () => {
  console.log('\n开始提交...');
  const results = await Promise.all(ENDPOINTS.map(submit));
  let ok = 0;
  for (const r of results) {
    const good = r.status === 200 || r.status === 202;
    if (good) ok++;
    console.log(`${good ? '✓' : '✗'} ${r.endpoint} -> HTTP ${r.status} ${r.body}`);
  }
  console.log(`\n完成：${ok}/${ENDPOINTS.length} 个端点接受（200/202 表示已收到，非立即收录）`);
  process.exit(ok === ENDPOINTS.length ? 0 : 1);
})();
