/**
 * Decap CMS OAuth - Step 2: GitHub 回调，交换 access_token 并回传给 CMS
 * 环境变量: GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET（在 Cloudflare Pages 后台配置）
 */
function renderBody(status, content) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Authorization</title></head><body>
<script>
  var receiveMessage = function (message) {
    window.opener.postMessage(
      'authorization:github:${status}:${JSON.stringify(content)}',
      message.origin
    );
    window.removeEventListener('message', receiveMessage, false);
  };
  window.addEventListener('message', receiveMessage, false);
  window.opener.postMessage('authorizing:github', '*');
</script>
</body></html>`;
}

export async function onRequest(context) {
  const { request, env } = context;
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.GITHUB_CLIENT_SECRET;
  try {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    if (!code) {
      return new Response(renderBody('error', { error: 'missing code' }), {
        headers: { 'content-type': 'text/html;charset=UTF-8' }, status: 401
      });
    }
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'fuye-decap-cms-oauth',
        'accept': 'application/json'
      },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code })
    });
    const result = await response.json();
    if (result.error) {
      return new Response(renderBody('error', result), {
        headers: { 'content-type': 'text/html;charset=UTF-8' }, status: 401
      });
    }
    return new Response(renderBody('success', { token: result.access_token, provider: 'github' }), {
      headers: { 'content-type': 'text/html;charset=UTF-8' }, status: 200
    });
  } catch (error) {
    return new Response(error.message, {
      headers: { 'content-type': 'text/html;charset=UTF-8' }, status: 500
    });
  }
}
