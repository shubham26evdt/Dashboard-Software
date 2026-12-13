// WhatsApp Business Cloud API: sending a message and receiving its delivery receipts.
//
// WhatsApp tells the sender how far a message got through a webhook:
//   sent       WhatsApp accepted it
//   delivered  it reached the customer's phone
//   read       the customer opened it (only if they have read receipts on)
//   failed     it could not be delivered
// Messages opened through WhatsApp Web are sent from the user's own phone, outside this
// API, so none of this applies to them.

import crypto from 'node:crypto';
import { config } from '../config.js';
import { applyDeliveryStatus } from '../store/db.js';

const wa = config.whatsapp;

export const whatsappInfo = () => ({
  mode: wa.mode,
  tracked: wa.mode !== 'web',
  demo: wa.mode === 'demo',
});

/** "9490785789" / "+91 94907 85789" -> "919490785789" (digits only, with the country code). */
export function toWaNumber(value) {
  const d = String(value ?? '').replace(/\D/g, '');
  return d.length === 10 ? `91${d}` : d;
}

class WhatsAppError extends Error {
  status = 502;
}

// What WhatsApp's most common error codes mean for the person sending.
const HINTS = {
  190: 'The access token is invalid or has expired. Create a new one in Meta Business settings.',
  131030: 'This number is not on the list of recipients allowed for the test phone number.',
  131047: 'WhatsApp only allows free-form messages within 24 hours of the customer last writing to you. Use an approved template message for first contact.',
  131026: 'The message could not be delivered. The number may not be on WhatsApp.',
};

/** Sends a text message. Resolves with the id WhatsApp gives it (used to match its receipts). */
export async function sendText({ to, body }) {
  const url = `${wa.apiBase}/${wa.apiVersion}/${wa.phoneNumberId}/messages`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${wa.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: toWaNumber(to),
        type: 'text',
        text: { preview_url: true, body },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new WhatsAppError(`Could not reach WhatsApp (${err.cause?.code || err.message})`);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error;
    throw new WhatsAppError(HINTS[e?.code] || e?.error_data?.details || e?.message || `WhatsApp rejected the message (HTTP ${res.status})`);
  }
  const id = data?.messages?.[0]?.id;
  if (!id) throw new WhatsAppError('WhatsApp accepted the message but returned no message id');
  return id;
}

// ------------------------------------------------------------------ webhook

/** Checks the X-Hub-Signature-256 header: HMAC-SHA256 of the raw request body with the app secret. */
export function verifySignature(rawBody, header) {
  if (!wa.appSecret || !rawBody || typeof header !== 'string') return false;
  const given = header.replace(/^sha256=/, '');
  const expected = crypto.createHmac('sha256', wa.appSecret).update(rawBody).digest('hex');
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export const verifyToken = (token) => Boolean(wa.verifyToken) && token === wa.verifyToken;

/** The statuses inside a webhook payload, as { waId, status, at, error }. */
export function parseStatuses(payload) {
  const out = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const s of change?.value?.statuses ?? []) {
        if (!s?.id || !['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
        const seconds = Number(s.timestamp);
        const e = s.errors?.[0];
        out.push({
          waId: String(s.id),
          status: s.status,
          at: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : null,
          error: e ? [e.title, e.message || e.error_data?.details].filter(Boolean).join(': ') : null,
        });
      }
    }
  }
  return out;
}

// A receipt can, rarely, beat the moment we save the message. Keep those for a few minutes.
const early = new Map();
const EARLY_TTL_MS = 10 * 60_000;

function stash(status) {
  const now = Date.now();
  for (const [id, item] of early) if (now - item.at > EARLY_TTL_MS) early.delete(id);
  if (early.size >= 500) return;
  const item = early.get(status.waId) ?? { at: now, list: [] };
  item.list.push(status);
  early.set(status.waId, item);
}

/** Applies receipts; returns the log entries that actually changed. */
export async function handleStatuses(statuses) {
  const changed = [];
  for (const s of statuses) {
    const result = await applyDeliveryStatus(s);
    if (!result) stash(s);
    else if (result.changed) changed.push(result.entry);
  }
  return changed;
}

/** Applies any receipts that arrived before the message with this id was saved. */
export async function applyEarlyStatuses(waId) {
  const item = early.get(waId);
  if (!item) return [];
  early.delete(waId);
  return handleStatuses(item.list);
}
