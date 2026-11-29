/**
 * Decap CMS OAuth - Step 1: 重定向到 GitHub 授权页
 * 环境变量: GITHUB_CLIENT_ID（在 Cloudflare Pages 后台配置）
 */
export async function onRequest(context) {
  const { request, env } = context;
  const clientId = env.GITHUB_CLIENT_ID;
  try {
    if (!clientId) {
      return new Response('GITHUB_CLIENT_ID 未配置，请在 Cloudflare Pages 环境变量中添加。', { status: 500 });
    }
    const url = new URL(request.url);
    const redirectUrl = new URL('https://github.com/login/oauth/authorize');
    redirectUrl.searchParams.set('client_id', clientId);
    redirectUrl.searchParams.set('redirect_uri', url.origin + '/api/callback');
    redirectUrl.searchParams.set('scope', 'repo user');
    redirectUrl.searchParams.set('state', Array.from(crypto.getRandomValues(new Uint8Array(12))).join(''));
    return Response.redirect(redirectUrl.href, 301);
  } catch (error) {
    return new Response(error.message, { status: 500 });
  }
}
