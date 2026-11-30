const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = process.cwd();
const POSTS_FILE = path.join(ROOT, 'data', 'posts.json');
const CATEGORIES_FILE = path.join(ROOT, 'data', 'categories.json');
const FEISHU_API = 'https://open.feishu.cn/open-apis';
const ZHIPU_API = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';

const DOC_TOKEN = process.env.DOC_TOKEN || '';
const CHAT_ID = process.env.CHAT_ID || '';
const CATEGORY_HINT = (process.env.CATEGORY || '').trim();
const SECTIONS_HINT = (process.env.SECTIONS || '').trim();

const VALID_SECTIONS = ['platforms', 'usdt', 'magic', 'adsterra', 'netdisk', 'submit'];
function parseSections(value) {
  const values = String(value || '').split(/[,，]/).map(s => s.trim()).filter(s => VALID_SECTIONS.includes(s));
  return Array.from(new Set(values));
}

function requireEnv(name) {
  const value = process.env[name] || '';
  if (!value) throw new Error(`${name} 未配置`);
  return value;
}

function todayCST() {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function elementsText(container) {
  if (!container) return '';
  if (typeof container === 'string') return container;
  if (Array.isArray(container)) {
    return container.map((element) => {
      if (element && element.text_run) return element.text_run.text || element.text_run.content || '';
      if (element && element.mention) return element.mention.user_name || element.mention.name || '';
      return '';
    }).join('').trim();
  }
  const elements = Array.isArray(container.elements) ? container.elements : [];
  return elements.map((element) => {
    if (element.text_run) return element.text_run.text || element.text_run.content || '';
    if (element.mention) return element.mention.user_name || element.mention.name || '';
    if (element.equation) return element.equation.content || '';
    if (element.inline_block) return '';
    return '';
  }).join('').trim();
}

const FIELD_BY_TYPE = {
  2: 'text',
  3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4',
  7: 'heading5', 8: 'heading6', 9: 'heading7', 10: 'heading8', 11: 'heading9',
  12: 'bullet', 13: 'ordered', 14: 'code', 15: 'quote', 17: 'todo', 19: 'callout',
};

function blockText(block) {
  const field = FIELD_BY_TYPE[block.block_type];
  return field ? elementsText(block[field]) : '';
}

async function feishuRequest(apiPath, accessToken, options = {}) {
  const response = await fetch(`${FEISHU_API}${apiPath}`, {
    method: options.method || 'GET',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json();
  if (!response.ok || data.code !== 0) {
    throw new Error(`${apiPath} 失败 ${response.status}: ${data.code || ''} ${data.msg || ''}`);
  }
  return data.data || {};
}

async function tenantAccessToken() {
  const response = await fetch(`${FEISHU_API}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      app_id: requireEnv('FEISHU_APP_ID'),
      app_secret: requireEnv('FEISHU_APP_SECRET'),
    }),
  });
  const data = await response.json();
  if (!response.ok || data.code !== 0) {
    throw new Error(`获取 tenant_access_token 失败: ${data.code || ''} ${data.msg || ''}`);
  }
  return data.tenant_access_token;
}

async function allBlocks(docId, accessToken) {
  const items = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({ page_size: '500', document_revision_id: '-1' });
    if (pageToken) query.set('page_token', pageToken);
    const data = await feishuRequest(`/docx/v1/documents/${encodeURIComponent(docId)}/blocks?${query}`, accessToken);
    items.push(...(data.items || []));
    pageToken = data.has_more ? data.page_token : '';
  } while (pageToken);
  return items;
}

function topLevelBlocks(blocks) {
  const byId = new Map(blocks.map((block) => [block.block_id, block]));
  const page = blocks.find((block) => block.block_type === 1);
  const ids = page && Array.isArray(page.children)
    ? page.children
    : blocks.filter((block) => page && block.parent_id === page.block_id).map((block) => block.block_id);
  const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
  return ordered.length ? ordered : blocks.filter((block) => block.block_type !== 1);
}

function tableBlockToData(block, byId) {
  const table = block.table || {};
  const cellIds = Array.isArray(table.cells) ? table.cells : [];
  const rows = cellIds.map((row) => {
    const cellArray = Array.isArray(row) ? row : [row];
    return cellArray.map((cell) => {
      if (typeof cell === 'string') return elementsText(byId.get(cell));
      if (cell && cell.elements) return elementsText(cell);
      return '';
    });
  });
  if (!rows.length) return null;
  const head = rows[0];
  const body = rows.slice(1);
  return { type: 'table', head, rows: body };
}

function imageExt(contentType) {
  const value = (contentType || '').toLowerCase();
  if (value.includes('png')) return 'png';
  if (value.includes('webp')) return 'webp';
  if (value.includes('gif')) return 'gif';
  if (value.includes('svg')) return 'svg';
  if (value.includes('jpeg') || value.includes('jpg')) return 'jpg';
  return 'png';
}

async function downloadImage(accessToken, fileToken, slug, index) {
  try {
    const response = await fetch(`${FEISHU_API}/drive/v1/medias/${encodeURIComponent(fileToken)}/download`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      // 常见原因：应用未开通 docs:document.media:download 权限（HTTP 400/403）
      console.warn(`跳过图片 ${fileToken}: 下载失败 HTTP ${response.status}（请确认应用已开通「下载云文档中的图片和附件」权限 docs:document.media:download）`);
      return null;
    }
    const ext = imageExt(response.headers.get('content-type'));
    const relative = `assets/images/feishu/${slug}/${String(index).padStart(2, '0')}.${ext}`;
    const absolute = path.join(ROOT, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, Buffer.from(await response.arrayBuffer()));
    return relative;
  } catch (error) {
    console.warn(`跳过图片 ${fileToken}: ${error.message}`);
    return null;
  }
}

async function buildChineseBlocks(topBlocks, byId, accessToken, slug) {
  const result = [];
  let pendingList = null;
  let imageIndex = 0;

  const flushList = () => {
    if (!pendingList) return;
    result.push(pendingList);
    pendingList = null;
  };

  for (const block of topBlocks) {
    const type = block.block_type;

    if (type === 12 || type === 13) {
      const listType = type === 12 ? 'ul' : 'ol';
      if (!pendingList || pendingList.type !== listType) {
        flushList();
        pendingList = { type: listType, items: [] };
      }
      const value = blockText(block) || elementsText(childrenSafe(block, byId));
      if (value) pendingList.items.push(value);
      continue;
    }
    flushList();

    if (type >= 3 && type <= 11) {
      const text = blockText(block);
      if (text) result.push({ type: type === 3 ? 'h2' : 'h3', text });
      continue;
    }

    if (type === 2 || type === 14 || type === 15 || type === 17) {
      const text = blockText(block);
      if (text) result.push({ type: type === 15 ? 'quote' : 'p', text });
      continue;
    }

    if (type === 19) {
      const text = blockText(block);
      if (text) result.push({ type: 'tip', title: '提示', text });
      continue;
    }

    if (type === 27) {
      const image = block.image || {};
      const token = image.file_token || image.token;
      if (token) {
        imageIndex += 1;
        const src = await downloadImage(accessToken, token, slug, imageIndex);
        if (!src) {
          result.push({ type: 'tip', title: '图片', text: '（原图未能导出，请在飞书应用开通「下载云文档中的图片和附件」权限后重发）' });
          continue;
        }
        const caption = typeof image.caption === 'string'
          ? image.caption
          : elementsText(image.caption);
        result.push({ type: 'img', src, caption });
      }
      continue;
    }

    if (type === 31) {
      const table = tableBlockToData(block, byId);
      if (table) result.push(table);
      continue;
    }
  }
  flushList();
  return result;
}

function childrenSafe(block, byId) {
  const child = block && Array.isArray(block.children) ? block.children[0] : null;
  return child && byId ? byId.get(child) : null;
}

function collectStrings(blocks) {
  const values = [];
  for (const block of blocks) {
    if (['p', 'h2', 'h3', 'quote'].includes(block.type) && block.text) values.push(block.text);
    if (block.type === 'tip') {
      values.push(block.title || '提示');
      if (block.text) values.push(block.text);
    }
    if ((block.type === 'ul' || block.type === 'ol') && Array.isArray(block.items)) values.push(...block.items);
    if (block.type === 'table') {
      if (Array.isArray(block.head)) values.push(...block.head);
      for (const row of block.rows || []) values.push(...row);
    }
    if (block.type === 'img' && block.caption) values.push(block.caption);
  }
  return values;
}

function applyStrings(blocks, translations) {
  let index = 0;
  const next = () => translations[index++] || '';
  for (const block of blocks) {
    if (['p', 'h2', 'h3', 'quote'].includes(block.type) && block.text) block.text = next();
    if (block.type === 'tip') {
      block.title = next();
      if (block.text) block.text = next();
    }
    if ((block.type === 'ul' || block.type === 'ol') && Array.isArray(block.items)) {
      block.items = block.items.map(() => next());
    }
    if (block.type === 'table') {
      if (Array.isArray(block.head)) block.head = block.head.map(() => next());
      block.rows = (block.rows || []).map((row) => row.map(() => next()));
    }
    if (block.type === 'img' && block.caption) block.caption = next();
  }
  return blocks;
}

async function translateChunk(chunk, apiKey, model) {
  const response = await fetch(ZHIPU_API, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'Translate each Chinese string into natural, concise English. You MUST return a JSON array with EXACTLY the same number of elements as the input array, in the same order. Even empty or duplicate strings keep their own slot. Output only the JSON array, no markdown, no explanation.',
        },
        { role: 'user', content: JSON.stringify(chunk) },
      ],
    }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(`智谱翻译失败 ${response.status}: ${JSON.stringify(payload).slice(0, 300)}`);
  let content = payload.choices && payload.choices[0] && payload.choices[0].message && payload.choices[0].message.content;
  content = String(content || '').replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (_) {
    throw new Error(`智谱返回非JSON: ${content.slice(0, 200)}`);
  }
  if (!Array.isArray(parsed) && parsed && Array.isArray(parsed.translations)) parsed = parsed.translations;
  return Array.isArray(parsed) ? parsed.map((item) => String(item)) : null;
}

async function translateStrings(values) {
  if (!values.length) return [];
  const apiKey = requireEnv('ZHIPU_API_KEY');
  const model = process.env.ZHIPU_MODEL || 'glm-4-flash';
  const result = [];
  const chunkSize = 30;

  for (let start = 0; start < values.length; start += chunkSize) {
    const chunk = values.slice(start, start + chunkSize);
    let parsed = null;
    // 最多重试 2 次，取数量完全匹配的结果
    for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
      try {
        const candidate = await translateChunk(chunk, apiKey, model);
        if (candidate && candidate.length === chunk.length) parsed = candidate;
      } catch (error) {
        console.warn(`智谱翻译第 ${attempt + 1} 次失败: ${error.message}`);
      }
    }
    if (!parsed) {
      // 兜底：数量对不上时用「译文优先、原文补位」按槽位对齐，保证不中断发布
      console.warn(`智谱翻译数量不匹配，改用原文补位（${chunk.length} 条）`);
      parsed = chunk.slice();
    }
    result.push(...parsed);
  }
  return result;
}

function plainText(blocks) {
  const parts = [];
  for (const block of blocks) {
    if (block.text) parts.push(block.text);
    if (Array.isArray(block.items)) parts.push(...block.items);
    if (Array.isArray(block.head)) parts.push(...block.head);
    for (const row of block.rows || []) parts.push(...row);
    if (block.caption) parts.push(block.caption);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function git(args) {
  execFileSync('git', args, { cwd: ROOT, stdio: 'inherit' });
}

async function safeReply(accessToken, text) {
  if (!CHAT_ID || !accessToken) return;
  try {
    await feishuRequest('/im/v1/messages?receive_id_type=chat_id', accessToken, {
      method: 'POST',
      body: {
        receive_id: CHAT_ID,
        msg_type: 'text',
        content: JSON.stringify({ text }),
      },
    });
  } catch (error) {
    console.error('飞书回复失败:', error.message);
  }
}

async function publish(accessToken) {
  if (!DOC_TOKEN) throw new Error('DOC_TOKEN 缺失');
  const postsData = JSON.parse(fs.readFileSync(POSTS_FILE, 'utf8'));
  const posts = postsData.posts || [];
  if (posts.some((post) => post.sourceDocToken === DOC_TOKEN)) {
    return { skipped: true, reason: '该文档已发布过' };
  }

  const categoriesData = JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf8'));
  const categories = categoriesData.categories || [];
  const validCategory = categories.some((item) => item.slug === CATEGORY_HINT)
    ? CATEGORY_HINT
    : (categories[0] && categories[0].slug) || 'side-hustles';

  const blocks = await allBlocks(DOC_TOKEN, accessToken);
  const byId = new Map(blocks.map((block) => [block.block_id, block]));
  const page = blocks.find((block) => block.block_type === 1);
  const ordered = topLevelBlocks(blocks);

  // 诊断：把块结构摘要回执到群，便于定位正文丢失问题
  try {
    const diag = blocks.slice(0, 14).map((b) => {
      const preview = (blockText(b) || '').slice(0, 40);
      return `t${b.block_type}|p:${String(b.parent_id || '-').slice(-6)}|${preview}`;
    }).join('\n');
    await safeReply(accessToken, `【诊断】总块数=${blocks.length} 顶层=${ordered.length}\n${diag}`);
    const firstT2 = blocks.find((b) => b.block_type === 2);
    if (firstT2) {
      await safeReply(accessToken, `【诊断T2结构】${JSON.stringify(firstT2).slice(0, 700)}`);
    }
  } catch (_) {}

  const zhBlocks = await buildChineseBlocks(ordered, byId, accessToken, DOC_TOKEN.toLowerCase().slice(-12));
  if (!zhBlocks.length) throw new Error('文档中未提取到可发布内容');

  const firstHeading = zhBlocks.find((block) => block.type === 'h2' || block.type === 'h3');
  // 标题优先取文档元数据接口 /docx/v1/documents/{token} 的 title（最可靠），
  // 其次 page block 的 page.title，最后回退首个标题。
  let docTitle = '';
  try {
    const docMeta = await feishuRequest(`/docx/v1/documents/${encodeURIComponent(DOC_TOKEN)}`, accessToken);
    // 飞书返回结构：data.document.title（不是 data.title）
    const metaTitle = docMeta && docMeta.document && docMeta.document.title;
    if (typeof metaTitle === 'string' && metaTitle.trim()) docTitle = metaTitle.trim();
  } catch (error) {
    console.warn('获取文档元数据标题失败:', error.message);
  }
  if (!docTitle && page) {
    const titleContainer = (page.page && (page.page.title || page.page.elements)) || page.title;
    docTitle = elementsText(titleContainer);
  }
  const title = docTitle || (firstHeading && firstHeading.text) || `飞书文档 ${DOC_TOKEN.slice(-8)}`;
  const excerpt = plainText(zhBlocks).slice(0, 120);
  const sourceStrings = [title, excerpt, ...collectStrings(zhBlocks)];
  const translated = await translateStrings(sourceStrings);
  const titleEn = translated[0] || title;
  const excerptEn = translated[1] || excerpt;
  const enBlocks = applyStrings(JSON.parse(JSON.stringify(zhBlocks)), translated.slice(2));

  const slug = `feishu-${DOC_TOKEN.toLowerCase().slice(-12)}`;
  const nextId = posts.reduce((max, post) => Math.max(max, Number(post.id) || 0), 0) + 1;
  const wordCount = plainText(zhBlocks).length;
  const readTime = Math.max(3, Math.ceil(wordCount / 400));

  const post = {
    id: nextId,
    slug,
    category: validCategory,
    sections: parseSections(SECTIONS_HINT),
    tags: ['飞书导入'],
    tagsEn: ['Feishu import'],
    date: todayCST(),
    readTime,
    featured: false,
    emoji: '📄',
    title,
    titleEn,
    excerpt,
    excerptEn,
    sourceDocToken: DOC_TOKEN,
    content: { zh: zhBlocks, en: enBlocks },
  };

  posts.unshift(post);
  fs.writeFileSync(POSTS_FILE, JSON.stringify({ posts }, null, 2) + '\n');

  const imagePaths = [];
  for (const block of zhBlocks) {
    if (block.type === 'img' && block.src && block.src.startsWith('assets/images/feishu/')) {
      imagePaths.push(block.src);
    }
  }
  git(['add', 'data/posts.json', ...imagePaths]);
  git(['-c', 'user.name=WorkBuddy', '-c', 'user.email=workbuddy@72tool.com', 'commit', '-m', `feishu: 发布文章 ${title}`]);
  git(['push', 'origin', 'HEAD:main']);

  return { skipped: false, title, titleEn, slug, images: imagePaths.length };
}

async function main() {
  let accessToken = '';
  try {
    accessToken = await tenantAccessToken();
    const result = await publish(accessToken);
    if (result.skipped) {
      await safeReply(accessToken, `飞书文档已处理：${result.reason}`);
      console.log(result.reason);
      return;
    }
    const message = `已发布到网站：${result.title}\n英文标题：${result.titleEn}\n链接：https://fuye.72tool.com/post/${result.slug}.html\n图片：${result.images} 张`;
    await safeReply(accessToken, message);
    console.log(message);
  } catch (error) {
    await safeReply(accessToken, `飞书文档发布失败：${error.message}`);
    throw error;
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
