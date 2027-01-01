// netlify/functions/stats.js
import { connectLambda, getStore } from "@netlify/blobs";

function openStore(name) {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_BLOBS_TOKEN;
  if (siteID && token) {
    return getStore({ name, siteID, token });
  }
  return getStore(name);
}

function isAdmin(event, body = {}) {
  const adminPin = String(process.env.ADMIN_PIN || "").trim();
  const headerPin =
    event.headers?.["x-admin-pin"] ||
    event.headers?.["X-Admin-Pin"] ||
    event.headers?.["authorization"]?.replace(/^Bearer\s+/i, "") ||
    "";
  const provided = String(body.pin || body.adminPin || headerPin || "").trim();
  return Boolean(adminPin && provided && provided === adminPin);
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  connectLambda(event);
  const statsStore = openStore("alfredplay-stats");

  if (event.httpMethod === "GET") {
    if (!isAdmin(event, {})) {
      return { statusCode: 401, headers, body: JSON.stringify({ error: "Unauthorized" }) };
    }
    const data = (await statsStore.get("overview", { type: "json" })) || {
      likesCount: 0,
      followers: [],
      visitors: [],
      comments: [],
    };
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true, ...data }) };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const action = String(body.action || "");
  const data = (await statsStore.get("overview", { type: "json" })) || {
    likesCount: 0,
    followers: [],
    visitors: [],
    comments: [],
  };

  if (action === "like") {
    data.likesCount = Math.max(0, Number(data.likesCount || 0) + (body.delta === -1 ? -1 : 1));
  } else if (action === "follow") {
    const follower = String(body.user || "Visitor").trim().slice(0, 80);
    if (follower && !data.followers.includes(follower)) {
      data.followers.unshift(follower);
      data.followers = data.followers.slice(0, 200);
    }
  } else if (action === "register") {
    const contact = String(body.contact || "").trim().slice(0, 80);
    const name = String(body.name || "Visitor").trim().slice(0, 80);
    if (contact && !data.visitors.some((v) => v.contact === contact)) {
      data.visitors.unshift({ name, contact, joinedAt: new Date().toISOString() });
      data.visitors = data.visitors.slice(0, 300);
    }
  } else if (action === "comment") {
    const text = String(body.text || "").trim().slice(0, 300);
    const author = String(body.author || "Guest").trim().slice(0, 60);
    const epId = String(body.epId || "").trim().slice(0, 80);
    if (text) {
      data.comments.unshift({ epId, author, text, at: new Date().toISOString() });
      data.comments = data.comments.slice(0, 300);
    }
  } else {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Unknown action" }) };
  }

  await statsStore.setJSON("overview", data);
  return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
}
