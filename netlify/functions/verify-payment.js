// netlify/functions/verify-payment.js
import { connectLambda, getStore } from "@netlify/blobs";

const REQUIRED_AMOUNT_NLE = 20;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const ALLOWED_METHODS = new Set(["Orange Money", "Afrimoney"]);
const ALERT_TIMEOUT_MS = 5000;

function normalizeContactKey(raw) {
  return String(raw || "").trim().replace(/\s+/g, "").toLowerCase();
}

function openStore(name) {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_BLOBS_TOKEN;
  if (siteID && token) {
    return getStore({ name, siteID, token });
  }
  return getStore(name);
}

async function sendPaymentAlert(record, customerName) {
  const discordUrl = String(process.env.DISCORD_WEBHOOK_URL || "").trim();
  const ntfyUrl = String(process.env.NTFY_TOPIC_URL || "").trim();
  const webhookUrl = String(process.env.PAYMENT_ALERT_WEBHOOK_URL || "").trim();

  const summary = [
    `TxID: ${record.txId}`,
    `Series: ${record.seriesId}`,
    `Amount: NLe ${record.amountNle}`,
    `Method: ${record.method}`,
    `Customer: ${customerName ? `${customerName} (${record.phone})` : record.phone}`,
    "Open Admin Dashboard to approve.",
  ].join("\n");

  const tasks = [];

  if (discordUrl) {
    tasks.push(
      fetch(discordUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
        body: JSON.stringify({
          content: `🔔 **AlfredPlay Pending Payment**\n${summary}`,
        }),
      }).catch((err) => console.error("Discord alert failed:", err))
    );
  }

  if (ntfyUrl) {
    tasks.push(
      fetch(ntfyUrl, {
        method: "POST",
        headers: {
          Title: "AlfredPlay Pending Payment",
          Priority: "high",
          Tags: "money_with_wings,bell",
        },
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
        body: summary,
      }).catch((err) => console.error("ntfy alert failed:", err))
    );
  }

  if (webhookUrl) {
    tasks.push(
      fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
        body: JSON.stringify({
          event: "pending_payment",
          record,
          customerName,
          text: `🔔 AlfredPlay Pending Payment\n${summary}`,
        }),
      }).catch((err) => console.error("Webhook alert failed:", err))
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export async function handler(event) {
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method Not Allowed" }),
    };
  }

  let body = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid JSON request body" }),
    };
  }

  const method = String(body.method || "").trim();
  const txId = String(body.txId || "").trim().toUpperCase();
  const seriesId = String(body.seriesId || "").trim().toLowerCase();
  const customerKey = normalizeContactKey(body.phone || body.userEmail);
  const customerName = String(body.customerName || body.name || "").trim().slice(0, 80);
  const amountNle = Number(body.amountNle);

  if (!ALLOWED_METHODS.has(method)) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Select Orange Money or Afrimoney." }),
    };
  }

  if (!/^[A-Z0-9._-]{6,40}$/.test(txId)) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid SMS Transaction ID." }),
    };
  }

  if (!/^[a-z0-9-]{2,80}$/.test(seriesId)) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Invalid series identifier." }),
    };
  }

  if (!customerKey || customerKey.length < 7) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ error: "Enter a valid phone number." }),
    };
  }

  if (amountNle !== REQUIRED_AMOUNT_NLE) {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({
        error: `Series unlock requires exactly NLe ${REQUIRED_AMOUNT_NLE}.`,
      }),
    };
  }

  try {
    connectLambda(event);

    const paymentsStore = openStore("alfredplay-payments");
    const existing = await paymentsStore.get(txId, { type: "json" });

    if (existing) {
      return {
        statusCode: 409,
        headers,
        body: JSON.stringify({
          status: "already_used",
          txId,
          error: `Transaction ID ${txId} has already been used and cannot be submitted again.`,
        }),
      };
    }

    const nowIso = new Date().toISOString();
    const record = {
      txId,
      method,
      seriesId,
      userEmail: customerKey,
      phone: customerKey,
      customerName: customerName || "Guest",
      amountNle: REQUIRED_AMOUNT_NLE,
      status: "pending_review",
      usedOnce: true,
      submittedAt: nowIso,
      expiresAt: new Date(Date.now() + THIRTY_DAYS_MS).toISOString(),
    };

    try {
      await paymentsStore.setJSON(txId, record, { onlyIfNew: true });
    } catch (writeErr) {
      const recheck = await paymentsStore.get(txId, { type: "json" });
      if (recheck) {
        return {
          statusCode: 409,
          headers,
          body: JSON.stringify({
            status: "already_used",
            txId,
            error: `Transaction ID ${txId} has already been used and cannot be submitted again.`,
          }),
        };
      }
      throw writeErr;
    }

    await sendPaymentAlert(record, customerName);

    return {
      statusCode: 202,
      headers,
      body: JSON.stringify({
        status: "pending_review",
        txId,
        seriesId,
        amountNle: REQUIRED_AMOUNT_NLE,
        message: `Receipt ${txId} submitted for NLe ${REQUIRED_AMOUNT_NLE}. Once approved, ALL episodes unlock for 30 days.`,
      }),
    };
  } catch (err) {
    console.error("verify-payment error:", err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Storage error while verifying payment.",
        detail: err?.message || String(err),
      }),
    };
  }
}
