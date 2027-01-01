// netlify/functions/delete-series.js
import { connectLambda, getStore } from "@netlify/blobs";

function openStore(name) {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_BLOBS_TOKEN;
  if (siteID && token) {
    return getStore({ name, siteID, token });
  }
  return getStore(name);
}

function encodeRepoPath(filePath) {
  return String(filePath || "")
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
}

function extractProvidedPin(event, body = {}) {
  const headerPin =
    event.headers?.["x-admin-pin"] ||
    event.headers?.["X-Admin-Pin"] ||
    event.headers?.["authorization"]?.replace(/^Bearer\s+/i, "") ||
    "";
  return String(body.pin || body.adminPin || headerPin || "").trim();
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const adminPin = String(process.env.ADMIN_PIN || "").trim();
  const providedPin = extractProvidedPin(event, body);
  if (!adminPin || !providedPin || providedPin !== adminPin) {
    return { statusCode: 401, headers, body: JSON.stringify({ error: "Unauthorized" }) };
  }

  const seriesId = String(body.seriesId || "").trim().toLowerCase();
  if (!seriesId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "seriesId is required" }) };
  }

  const githubToken = process.env.GITHUB_TOKEN || "";
  const githubRepo = process.env.GITHUB_REPO || "";
  const githubBranch = process.env.GITHUB_BRANCH || "main";
  const encodedCatalogPath = encodeRepoPath(process.env.CATALOG_PATH || "catalog.json");

  if (!githubToken || !githubRepo || !encodedCatalogPath) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: "Missing GitHub config" }) };
  }

  const ghHeaders = {
    Authorization: `Bearer ${githubToken}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "AlfredPlay-Delete-Series",
  };

  const getRes = await fetch(
    `https://api.github.com/repos/${githubRepo}/contents/${encodedCatalogPath}?ref=${encodeURIComponent(githubBranch)}`,
    { headers: ghHeaders }
  );

  if (!getRes.ok) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: "Failed to read catalog.json" }) };
  }

  const fileData = await getRes.json();
  const catalog = JSON.parse(Buffer.from(fileData.content || "", "base64").toString("utf8") || '{"series":[]}');
  const beforeCount = Array.isArray(catalog.series) ? catalog.series.length : 0;
  catalog.series = (catalog.series || []).filter((s) => String(s?.id || "").toLowerCase() !== seriesId);

  if (catalog.series.length === beforeCount) {
    return { statusCode: 404, headers, body: JSON.stringify({ error: "Series not found in catalog" }) };
  }

  const putRes = await fetch(
    `https://api.github.com/repos/${githubRepo}/contents/${encodedCatalogPath}`,
    {
      method: "PUT",
      headers: { ...ghHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `Delete series: ${seriesId}`,
        content: Buffer.from(JSON.stringify(catalog, null, 2) + "\n", "utf8").toString("base64"),
        branch: githubBranch,
        sha: fileData.sha,
      }),
    }
  );

  if (!putRes.ok) {
    return { statusCode: 502, headers, body: JSON.stringify({ error: "Failed to update catalog.json" }) };
  }

  try {
    connectLambda(event);
    const episodesStore = openStore("alfredplay-episodes");
    await episodesStore.delete(seriesId);
  } catch (err) {
    console.error("Blob delete warning:", err);
  }

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({ ok: true, seriesId, message: `Deleted series "${seriesId}".` }),
  };
}
