'use strict';

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const UPSTREAM_TIMEOUT_MS = 18000;

app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

const rateBucket = new Map();
app.use('/api', (req, res, next) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();
  const now = Date.now();
  const entry = rateBucket.get(ip);
  if (!entry || now > entry.resetAt) { rateBucket.set(ip, { count: 1, resetAt: now + 60000 }); return next(); }
  if (entry.count >= 45) return res.status(429).json({ ok: false, error: 'Too many requests. Please wait a minute.' });
  entry.count += 1;
  return next();
});

const SENSITIVE_KEYS = new Set([
  'balance', 'coin', 'coins', 'cost', 'price', 'total_price', 'totalprice', 'unit_price', 'unitprice',
  'reseller_price', 'resellerprice', 'profit', 'margin', 'token', 'api_key', 'apikey', 'password',
  'username', 'email', 'user_id', 'userid', 'seller_id', 'sellerid', 'reseller_id', 'resellerid', 'owner'
]);

function sanitize(data) {
  if (Array.isArray(data)) return data.map(sanitize);
  if (data && typeof data === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  return data;
}

async function callSupplier({ url, method = 'GET', headers = {}, body = null }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const opts = { method, headers: { Accept: 'application/json', ...headers }, signal: controller.signal };
    if (body !== null) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(url, opts);
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : {}; } catch { parsed = null; }
    if (res.status === 502 || res.status === 503 || res.status === 504 || (res.status >= 520 && res.status <= 526) || !parsed) {
      return { status: 503, payload: { ok: false, supplierOffline: true, error: 'Supplier website is currently offline or under maintenance. Please contact Doremon on WhatsApp or Telegram.' } };
    }
    return { status: res.status, payload: sanitize(parsed) };
  } catch {
    return { status: 503, payload: { ok: false, supplierOffline: true, error: 'Supplier website is currently offline or unreachable. Please contact Doremon on WhatsApp or Telegram.' } };
  } finally {
    clearTimeout(timer);
  }
}

const SUPPLIER_BASE = 'https://oldcat.tech/api/seller/v1';

function getApiKey(res) {
  const key = (process.env.CHEAP_RSS_API_KEY || process.env.OLDCAT_API_KEY || '').trim();
  if (!key) {
    res.status(503).json({ ok: false, supplierOffline: true, error: 'Supplier server is currently unavailable.' });
    return null;
  }
  return key;
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'cheap-rss-redeem', configured: Boolean((process.env.CHEAP_RSS_API_KEY || process.env.OLDCAT_API_KEY || '').trim()) });
});

app.post('/api/redeem', async (req, res) => {
  const key = getApiKey(res); if (!key) return;
  const { voucher_code, player_name, guild_tag, kingdom, x, y } = req.body || {};
  const cleanCode = String(voucher_code || '').trim();
  let cleanPlayer = String(player_name || '').trim();
  let cleanGuild = String(guild_tag || '').trim().replace(/^\[|\]$/g, '');
  const inlineGuild = cleanPlayer.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (inlineGuild) {
    if (!cleanGuild) cleanGuild = inlineGuild[1].trim();
    cleanPlayer = inlineGuild[2].trim();
  }
  const k = Number.parseInt(kingdom, 10), cx = Number.parseInt(x, 10), cy = Number.parseInt(y, 10);
  if (!cleanCode || !cleanPlayer || !cleanGuild || !Number.isFinite(k) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return res.status(400).json({ ok: false, error: 'Please fill Voucher Code, Player Name, Guild Tag, Kingdom, X, and Y.' });
  }
  const r = await callSupplier({
    url: `${SUPPLIER_BASE}/redeem`,
    method: 'POST',
    headers: { 'X-API-Key': key },
    body: {
      voucher_code: cleanCode,
      player_name: cleanPlayer,
      guild: cleanGuild,
      guild_tag: cleanGuild,
      player_guild: cleanGuild,
      player_guild_tag: cleanGuild,
      guild_name: cleanGuild,
      guildTag: cleanGuild,
      tag: cleanGuild,
      kingdom: k,
      x: cx,
      y: cy
    }
  });
  return res.status(r.status).json(r.payload);
});

app.get('/api/orders/:orderCode', async (req, res) => {
  const key = getApiKey(res); if (!key) return;
  const code = encodeURIComponent(String(req.params.orderCode || '').trim());
  const r = await callSupplier({ url: `${SUPPLIER_BASE}/orders/${code}`, headers: { 'X-API-Key': key } });
  return res.status(r.status).json(r.payload);
});

app.get('/api/vouchers/:voucherCode', async (req, res) => {
  const key = getApiKey(res); if (!key) return;
  const code = encodeURIComponent(String(req.params.voucherCode || '').trim());
  const r = await callSupplier({ url: `${SUPPLIER_BASE}/vouchers/${code}`, headers: { 'X-API-Key': key } });
  return res.status(r.status).json(r.payload);
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log('doremon-lm-cheap-redeem listening on port ' + PORT));
