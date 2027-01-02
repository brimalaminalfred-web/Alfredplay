export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Handle the Admin PIN check
    if (url.pathname === "/api/verify-pin" && request.method === "POST") {
      try {
        const { pin } = await request.json();

        if (pin && pin === env.ADMIN_PIN) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }

        return new Response(JSON.stringify({ ok: false, error: "Invalid PIN" }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: "Bad request" }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
    }

    // Serve all your normal HTML/CSS/JS/JSON files
    return env.ASSETS.fetch(request);
  }
};
