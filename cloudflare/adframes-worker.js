const AD_FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'unsafe-eval' https://bauval.org; connect-src https:; img-src https: data:; frame-src https:; font-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors https://lsd-team-tracker.tsadeepa77.workers.dev http://localhost:3000 http://127.0.0.1:3000; object-src 'none'";

function withAdFrameHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", AD_FRAME_CSP);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed.", { status: 405 });
    }

    return withAdFrameHeaders(await env.ASSETS.fetch(request));
  }
};
