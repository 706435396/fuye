const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_SKEW_MS = 5 * 60 * 1000;
// 站点所有者 open_id：当 CF 未配置 FEISHU_ALLOWED_OPEN_IDS 时作为默认白名单
const DEFAULT_ALLOWED_OPEN_ID = 'ou_643bafb526b0b4e3303017fdfa54cadc';

const SECTION_ALIASES = {
  platforms: 'platforms', '靠谱赚钱': 'platforms', '平台': 'platforms',
  usdt: 'usdt', '泰达币': 'usdt', '泰达币搬砖': 'usdt',
  magic: 'magic', '魔法工具': 'magic',
  adsterra: 'adsterra',
  netdisk: 'netdisk', '网盘拉新': 'netdisk',
  submit: 'submit', '投稿平台': 'submit', '投稿': 'submit'
};

function parseSections(text) {
  const match = String(text || '').match(/#板块[:：]\s*([^\s#]+)/);
  if (!match) return '';
  // 剥离 JSON 串尾部的引号/花括号等噪声：netdisk"} -> netdisk
  const values = match[1].split(/[,，]/).map(s => {
    const clean = String(s).replace(/["'}\]\\]+$/g, '').trim();
    return SECTION_ALIASES[clean] || '';
  }).filter(Boolean);
  return Array.from(new Set(values)).join(',');
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function base64ToBytes(value) {
  let normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const remainder = normalized.length % 4;
  if (remainder) normalized += '='.repeat(4 - remainder);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function decryptEvent(encrypted, encryptKey) {
  if (!encryptKey) throw new Error('事件已加密但未配置 FEISHU_ENCRYPT_KEY');
  const payload = base64ToBytes(encrypted);
  if (payload.length <= 16) throw new Error('加密事件内容过短');
  const iv = payload.slice(0, 16);
  const cipher = payload.slice(16);
  const keyBytes = await crypto.subtle.digest('SHA-256', encoder.encode(encryptKey));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, cipher);
  return JSON.parse(decoder.decode(plain));
}

function eventToken(body) {
  return body && body.header && body.header.token ? body.header.token : body && body.token;
}

function isFresh(request) {
  const timestamp = Number(request.headers.get('X-Lark-Request-Timestamp') || 0);
  if (!timestamp) return true;
  return Math.abs(Date.now() - timestamp) <= MAX_SKEW_MS;
}

function extractDocTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || {});
  const tokens = new Set();
  const pattern = /https?:\/\/[^\s"'<>\\]+/g;
  const matches = text.match(pattern) || [];
  for (const raw of matches) {
    try {
      const url = new URL(raw);
      const match = url.pathname.match(/\/docx\/([A-Za-z0-9]+)/);
      if (match) tokens.add(match[1]);
    } catch (_) {
      // 忽略无法解析的字符串
    }
  }
  return Array.from(tokens);
}

function messageText(content) {
  if (!content) return '';
  if (typeof content === 'string') {
    // 飞书 text 消息的 content 是 JSON 字符串 '{"text":"..."}'，需先解析出纯文本，
    // 否则 #板块/#分类 正则会匹配到尾部引号（如 netdisk"}）导致解析失败。
    try {
      const parsed = JSON.parse(content);
      if (parsed && typeof parsed.text === 'string') return parsed.text;
    } catch (_) {
      // 非 JSON 的纯文本，原样返回
    }
    return content;
  }
  if (typeof content.text === 'string') return content.text;
  return JSON.stringify(content);
}

async function dispatchGitHub(env, payload) {
  const token = env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN 未配置');
  const repo = env.GH_REPO || '706435396/fuye';
  const response = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
    method: 'POST',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'fuye-feishu-webhook',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify({
      event_type: 'feishu-publish',
      client_payload: payload,
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`GitHub dispatch 失败 ${response.status}: ${detail.slice(0, 300)}`);
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method not allowed' }, 405);
  }

  const rawBody = await request.text();
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch (_) {
    return json({ ok: false, error: 'invalid json' }, 400);
  }

  try {
    if (!isFresh(request)) {
      return json({ ok: false, error: 'stale timestamp' }, 401);
    }

    const encryptKey = env.FEISHU_ENCRYPT_KEY || '';
    const verificationToken = env.FEISHU_VERIFICATION_TOKEN || '';
    const eventTokenValue = eventToken(body);

    if (encryptKey) {
      const signature = request.headers.get('X-Lark-Signature') || '';
      const timestamp = request.headers.get('X-Lark-Request-Timestamp') || '';
      const nonce = request.headers.get('X-Lark-Request-Nonce') || '';
      const expected = await sha256Hex(timestamp + nonce + encryptKey + rawBody);
      if (!signature || signature !== expected) {
        return json({ ok: false, error: 'invalid signature' }, 401);
      }
      if (body && body.encrypt) body = await decryptEvent(body.encrypt, encryptKey);
    } else if (verificationToken && eventTokenValue && eventTokenValue !== verificationToken) {
      return json({ ok: false, error: 'invalid verification token' }, 401);
    }
    // 飞书后台关闭 Encrypt Key / Verification Token 后，事件不带 token，
    // 此时跳过校验；白名单 open_id 仍是唯一放行门槛。

    if (!body || typeof body !== 'object') {
      return json({ ok: false, error: 'invalid event body' }, 400);
    }

    if (body.challenge) {
      return json({ challenge: body.challenge });
    }

    const header = body.header || {};
    if (header.event_type !== 'im.message.receive_v1') {
      return json({ ok: true, ignored: 'unsupported event', eventType: header.event_type });
    }

    const event = body.event || {};
    const senderId = (event.sender && event.sender.sender_id && event.sender.sender_id.open_id) || '';
    const configured = (env.FEISHU_ALLOWED_OPEN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const allowlist = configured.length ? configured : [DEFAULT_ALLOWED_OPEN_ID];
    if (!allowlist.includes(senderId)) {
      return json({ ok: true, ignored: 'sender not allowed' });
    }

    const message = event.message || {};
    const docTokens = extractDocTokens(message.content || messageText(message.content));
    if (!docTokens.length) {
      return json({ ok: true, ignored: 'no docx link' });
    }

    const content = messageText(message.content);
    const categoryMatch = content.match(/#分类[:：]\s*([a-z0-9-]+)/i);
    const payload = {
      docToken: docTokens[0],
      messageId: message.message_id || '',
      chatId: (event.message && event.message.chat_id) || '',
      senderOpenId: senderId,
      category: categoryMatch ? categoryMatch[1] : '',
      sections: parseSections(content),
      eventId: header.event_id || '',
    };
    await dispatchGitHub(env, payload);
    return json({ ok: true, dispatched: true, docToken: payload.docToken });
  } catch (error) {
    return json({ ok: false, error: error.message || String(error) }, 500);
  }
}
