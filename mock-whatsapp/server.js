// Mock WhatsApp Business Cloud API, for the demo. Nothing is ever sent to WhatsApp.
//
// It answers the same call the connector makes to Meta,
//   POST /v21.0/:phoneNumberId/messages   { messaging_product, to, type: 'text', text: { body } }
// and then, like WhatsApp, reports the message's progress by calling the connector's webhook
// (signed with X-Hub-Signature-256): sent, then delivered, then read.
//
// What happens depends on the last digit of the number, so a demo is predictable:
//   0      fails ("Message undeliverable")
//   1, 2   is delivered but never read (the customer has read receipts off)
//   other  is delivered after a few seconds, then read a few seconds later
//
// Environment (all optional):
//   MOCK_WHATSAPP_PORT      port to listen on                      (9100)
//   WHATSAPP_WEBHOOK_URL    where to send receipts                 (http://localhost:<PORT>/api/whatsapp/webhook)
//   WHATSAPP_APP_SECRET     signs the receipts                     (demo-app-secret)
//   MOCK_WHATSAPP_SPEED     1 = real-time demo delays, 0.2 = five times faster   (1)

import crypto from 'node:crypto';
import http from 'node:http';
import 'dotenv/config';

const PORT = Number(process.env.MOCK_WHATSAPP_PORT) || 9100;
const WEBHOOK_URL = process.env.WHATSAPP_WEBHOOK_URL || `http://localhost:${Number(process.env.PORT) || 4000}/api/whatsapp/webhook`;
const APP_SECRET = process.env.WHATSAPP_APP_SECRET || 'demo-app-secret';
const SPEED = Number(process.env.MOCK_WHATSAPP_SPEED) > 0 ? Number(process.env.MOCK_WHATSAPP_SPEED) : 1;

const messages = [];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms * SPEED));

function graphError(res, status, code, message) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message, type: 'OAuthException', code, fbtrace_id: 'MOCK' } }));
}

async function postStatus(status) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'demo-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: 'demo-phone' },
              statuses: [status],
            },
          },
        ],
      },
    ],
  });
  const signature = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
  // The connector may be restarting (it reloads on every code change); try a few times.
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) return;
      console.warn(`[mock-whatsapp] webhook answered HTTP ${res.status} for ${status.status}`);
      if (res.status === 401 || res.status === 403) return; // wrong secret: retrying will not help
    } catch {
      /* connector not reachable yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.warn(`[mock-whatsapp] gave up delivering the "${status.status}" receipt to ${WEBHOOK_URL}`);
}

/** The life of one message: what WhatsApp would report, and when. */
async function simulate(message) {
  const report = (status, extra = {}) =>
    postStatus({ id: message.id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: message.to, ...extra }).then(() => {
      message.status = status;
    });

  await wait(600);
  const last = message.to.slice(-1);
  if (last === '0') {
    await wait(900);
    return report('failed', {
      errors: [
        {
          code: 131026,
          title: 'Message undeliverable',
          message: 'Message undeliverable',
          error_data: { details: 'Unable to deliver the message. The recipient may not be a WhatsApp user.' },
        },
      ],
    });
  }
  await report('sent');
  await wait(2500 + Math.random() * 2500);
  await report('delivered');
  if (last === '1' || last === '2') return;
  await wait(4000 + Math.random() * 5000);
  await report('read');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch (err) {
        reject(err);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, service: 'mock-whatsapp', messages: messages.length }));
  }
  if (req.method === 'GET' && url.pathname === '/__mock/messages') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(messages.slice(-50).reverse()));
  }

  const match = url.pathname.match(/^\/v[\d.]+\/([^/]+)\/messages$/);
  if (req.method === 'POST' && match) {
    if (!/^Bearer .+/.test(req.headers.authorization || '')) return graphError(res, 401, 190, 'Invalid OAuth access token.');
    let body;
    try {
      body = await readJson(req);
    } catch {
      return graphError(res, 400, 100, 'Invalid JSON in the request body.');
    }
    const to = String(body.to ?? '').replace(/\D/g, '');
    if (body.messaging_product !== 'whatsapp') return graphError(res, 400, 100, '(#100) Param messaging_product must be "whatsapp".');
    if (to.length < 10) return graphError(res, 400, 100, '(#100) Param to must be a valid phone number.');
    if (body.type !== 'text' || !String(body.text?.body ?? '').trim()) return graphError(res, 400, 100, '(#100) Param text["body"] is required.');

    const message = {
      id: `wamid.DEMO${crypto.randomBytes(12).toString('hex').toUpperCase()}`,
      to,
      text: String(body.text.body),
      status: 'accepted',
      acceptedAt: new Date().toISOString(),
    };
    messages.push(message);
    if (messages.length > 500) messages.shift();
    console.log(`[mock-whatsapp] accepted ${message.id.slice(0, 18)}… for +${to}`);
    simulate(message).catch((err) => console.warn('[mock-whatsapp]', err.message));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ messaging_product: 'whatsapp', contacts: [{ input: to, wa_id: to }], messages: [{ id: message.id }] }));
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'Unknown request', code: 100 } }));
});

server.listen(PORT, () => {
  console.log(`[mock-whatsapp] Simulated WhatsApp Business API on http://localhost:${PORT} (receipts go to ${WEBHOOK_URL})`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[mock-whatsapp] Port ${PORT} is already in use. Set MOCK_WHATSAPP_PORT to use another port.`);
    process.exit(1);
  }
  throw err;
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
