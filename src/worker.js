const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const PBKDF2_ITERATIONS = 100000;
const APP_VERSION = '1.3.3';

let schemaReady = false;

function toHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function randomHex(byteLen = 16) {
  const arr = new Uint8Array(byteLen);
  crypto.getRandomValues(arr);
  return toHex(arr);
}

function randomBase64(byteLen = 16) {
  const arr = new Uint8Array(byteLen);
  crypto.getRandomValues(arr);
  return toBase64(arr);
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(digest);
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(password)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: fromHex(saltHex),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return toHex(bits);
}

function timingSafeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown'
  );
}

function getBearerToken(request, url) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const qToken = url.searchParams.get('token');
  return qToken ? qToken.trim() : '';
}

async function readJson(request) {
  try {
    return await request.json();
  } catch (_e) {
    return null;
  }
}

async function ensureSchema(db) {
  if (!db || schemaReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        password_salt TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'pending',
        last_ip TEXT,
        last_seen_at INTEGER,
        created_at INTEGER NOT NULL,
        encrypted_vault TEXT,
        vault_salt TEXT,
        vault_iv TEXT,
        vault_updated_at INTEGER DEFAULT 0
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        device_name TEXT,
        platform TEXT,
        ip TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_ips (
        user_id INTEGER NOT NULL,
        ip TEXT NOT NULL,
        last_seen_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, ip),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    )
    .run();

  const adminRow = await db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).first();
  if (!adminRow) {
    const salt = randomHex(16);
    const pwHash = await hashPassword('hasnett', salt);
    const vaultSalt = randomBase64(16);
    const now = Date.now();
    await db
      .prepare(
        `INSERT OR IGNORE INTO users (username, password_hash, password_salt, role, status, created_at, vault_salt, vault_updated_at)
         VALUES (?, ?, ?, 'admin', 'approved', ?, ?, 0)`
      )
      .bind('dan', pwHash, salt, now, vaultSalt)
      .run();
  }

  schemaReady = true;
}

async function recordUserIp(db, userId, ip) {
  if (!ip || ip === 'unknown') return;
  const now = Date.now();
  await db
    .prepare(`UPDATE users SET last_ip = ?, last_seen_at = ? WHERE id = ?`)
    .bind(ip, now, userId)
    .run();
  await db
    .prepare(
      `INSERT INTO user_ips (user_id, ip, last_seen_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id, ip) DO UPDATE SET last_seen_at = excluded.last_seen_at`
    )
    .bind(userId, ip, now)
    .run();
}

async function authenticateRequest(request, url, env) {
  if (!env.DB) return null;
  const token = getBearerToken(request, url);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.expires_at, u.id, u.username, u.role, u.status, u.vault_salt
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first();

  if (!row) return null;
  if (row.expires_at < now || row.status !== 'approved') {
    await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
    return null;
  }
  return {
    tokenHash,
    id: row.id,
    username: row.username,
    role: row.role,
    status: row.status,
    vaultSalt: row.vault_salt,
  };
}

/**
 * Durable Object (SQLite-backed) for per-user real-time WebSocket Hibernation sync:
 * - Instant LAN proxy remote start/stop commands across devices (e.g. iPad -> Android/Desktop)
 * - Instant vault_updated notifications across devices
 */
export class UserSyncHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  _collectNodes() {
    const sockets = this.ctx.getWebSockets();
    const nodes = [];
    for (const ws of sockets) {
      let meta = null;
      try {
        meta = ws.deserializeAttachment();
      } catch (_e) {}
      if (!meta || !meta.deviceId) continue;
      if (meta.canProxy) {
        nodes.push({
          deviceId: meta.deviceId,
          deviceName: meta.deviceName || meta.platform || 'Dispositivo',
          platform: meta.platform || 'unknown',
          proxyRunning: Boolean(meta.proxyRunning),
          lanUrls: Array.isArray(meta.lanUrls) ? meta.lanUrls : [],
          lanToken: meta.lanToken || '',
          updatedAt: meta.updatedAt || Date.now(),
        });
      }
    }
    return nodes;
  }

  _broadcast(payload, excludeWs = null) {
    const text = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        ws.send(text);
      } catch (_e) {}
    }
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/internal/nodes') {
      return jsonResponse({ ok: true, nodes: this._collectNodes() });
    }

    if (url.pathname === '/internal/vault-notify' && request.method === 'POST') {
      const body = await readJson(request);
      this._broadcast({
        type: 'vault_updated',
        updatedAt: (body && body.updatedAt) || Date.now(),
        senderDeviceId: (body && body.senderDeviceId) || '',
      });
      return jsonResponse({ ok: true });
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      const meta = {
        deviceId: url.searchParams.get('deviceId') || randomHex(8),
        deviceName: (url.searchParams.get('deviceName') || 'Dispositivo').slice(0, 64),
        platform: (url.searchParams.get('platform') || 'web').slice(0, 24),
        canProxy: url.searchParams.get('canProxy') === '1',
        proxyRunning: false,
        lanUrls: [],
        lanToken: '',
        updatedAt: Date.now(),
      };

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(meta);

      try {
        server.send(JSON.stringify({ type: 'nodes_update', nodes: this._collectNodes() }));
      } catch (_e) {}
      if (meta.canProxy) {
        this._broadcast({ type: 'nodes_update', nodes: this._collectNodes() }, server);
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }

  async webSocketMessage(ws, message) {
    let msg;
    try {
      msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message));
    } catch (_e) {
      return;
    }
    if (!msg || typeof msg !== 'object' || !msg.type) return;

    let meta = {};
    try {
      meta = ws.deserializeAttachment() || {};
    } catch (_e) {}

    if (msg.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong', ts: Date.now() })); } catch (_e) {}
      return;
    }

    if (msg.type === 'proxy_state') {
      meta.canProxy = msg.canProxy !== undefined ? Boolean(msg.canProxy) : Boolean(meta.canProxy);
      meta.proxyRunning = Boolean(msg.proxyRunning);
      meta.lanUrls = Array.isArray(msg.lanUrls) ? msg.lanUrls.slice(0, 6) : [];
      meta.lanToken = typeof msg.lanToken === 'string' ? msg.lanToken : '';
      meta.updatedAt = Date.now();
      ws.serializeAttachment(meta);

      const nodes = this._collectNodes();
      this._broadcast({ type: 'nodes_update', nodes });

      if (meta.proxyRunning && meta.lanUrls.length > 0 && msg.requesterDeviceId) {
        for (const targetWs of this.ctx.getWebSockets()) {
          let tMeta = null;
          try { tMeta = targetWs.deserializeAttachment(); } catch (_e) {}
          if (tMeta && tMeta.deviceId === msg.requesterDeviceId) {
            try {
              targetWs.send(
                JSON.stringify({
                  type: 'lan_ready',
                  targetDeviceId: meta.deviceId,
                  lanUrls: meta.lanUrls,
                  lanToken: meta.lanToken,
                })
              );
            } catch (_e) {}
          }
        }
      }
      return;
    }

    if (msg.type === 'request_lan_start' && msg.targetDeviceId) {
      let forwarded = false;
      for (const targetWs of this.ctx.getWebSockets()) {
        let tMeta = null;
        try { tMeta = targetWs.deserializeAttachment(); } catch (_e) {}
        if (tMeta && tMeta.deviceId === msg.targetDeviceId && tMeta.canProxy) {
          if (tMeta.proxyRunning && Array.isArray(tMeta.lanUrls) && tMeta.lanUrls.length > 0) {
            try {
              ws.send(
                JSON.stringify({
                  type: 'lan_ready',
                  targetDeviceId: tMeta.deviceId,
                  lanUrls: tMeta.lanUrls,
                  lanToken: tMeta.lanToken || '',
                })
              );
            } catch (_e) {}
            forwarded = true;
            break;
          }
          try {
            targetWs.send(
              JSON.stringify({
                type: 'cmd_lan_start',
                requesterDeviceId: meta.deviceId || '',
              })
            );
            forwarded = true;
          } catch (_e) {}
          break;
        }
      }
      if (!forwarded) {
        try {
          ws.send(JSON.stringify({ type: 'lan_error', error: 'Dispositivo ospite non raggiungibile.' }));
        } catch (_e) {}
      }
      return;
    }

    if (msg.type === 'request_lan_stop' && msg.targetDeviceId) {
      for (const targetWs of this.ctx.getWebSockets()) {
        let tMeta = null;
        try { tMeta = targetWs.deserializeAttachment(); } catch (_e) {}
        if (tMeta && tMeta.deviceId === msg.targetDeviceId && tMeta.canProxy) {
          try {
            targetWs.send(JSON.stringify({ type: 'cmd_lan_stop' }));
          } catch (_e) {}
          break;
        }
      }
    }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch (_e) {}
    this._broadcast({ type: 'nodes_update', nodes: this._collectNodes() }, ws);
  }

  async webSocketError(ws) {
    try { ws.close(); } catch (_e) {}
    this._broadcast({ type: 'nodes_update', nodes: this._collectNodes() }, ws);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/health' && request.method === 'GET') {
      return jsonResponse({
        ok: true,
        app: 'NET-Flex',
        version: APP_VERSION,
        pwa: true,
        engine: 'plugin-declarative',
        mode: 'hosting',
        authRequired: Boolean(env.DB),
        hasRealtimeHub: Boolean(env.USER_HUB),
        extensionDownloadUrl: '/extension/net-flex-extension.zip',
        userscriptUrl: '/extension/net-flex-companion.user.js',
        minExtensionVersion: '1.0.0',
      });
    }

    if (env.DB && (pathname.startsWith('/api/') || pathname.startsWith('/ws/'))) {
      await ensureSchema(env.DB);
    }

    // --- Auth endpoints ---
    if (pathname === '/api/auth/register' && request.method === 'POST') {
      if (!env.DB) return jsonResponse({ ok: false, error: 'Database D1 non configurato.' }, 503);
      const body = await readJson(request);
      const username = String((body && body.username) || '').trim();
      const password = String((body && body.password) || '');
      if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
        return jsonResponse({ ok: false, error: 'Username non valido (3-32 caratteri: lettere, numeri, ., _, -).' }, 400);
      }
      if (password.length < 6) {
        return jsonResponse({ ok: false, error: 'La password deve avere almeno 6 caratteri.' }, 400);
      }
      const existing = await env.DB.prepare(`SELECT id FROM users WHERE username = ?`).bind(username).first();
      if (existing) {
        return jsonResponse({ ok: false, error: 'Username già registrato.' }, 409);
      }
      const salt = randomHex(16);
      const pwHash = await hashPassword(password, salt);
      const vaultSalt = randomBase64(16);
      const ip = getClientIp(request);
      const now = Date.now();
      const ins = await env.DB.prepare(
        `INSERT INTO users (username, password_hash, password_salt, role, status, last_ip, last_seen_at, created_at, vault_salt, vault_updated_at)
         VALUES (?, ?, ?, 'user', 'pending', ?, ?, ?, ?, 0)`
      )
        .bind(username, pwHash, salt, ip, now, now, vaultSalt)
        .run();
      if (ins && ins.meta && ins.meta.last_row_id) {
        await recordUserIp(env.DB, ins.meta.last_row_id, ip);
      }
      return jsonResponse(
        {
          ok: true,
          status: 'pending',
          message: 'Registrazione inviata! Attendi l\'approvazione del super-admin per accedere.',
        },
        201
      );
    }

    if (pathname === '/api/auth/login' && request.method === 'POST') {
      if (!env.DB) return jsonResponse({ ok: false, error: 'Database D1 non configurato.' }, 503);
      const body = await readJson(request);
      const username = String((body && body.username) || '').trim();
      const password = String((body && body.password) || '');
      if (!username || !password) {
        return jsonResponse({ ok: false, error: 'Inserisci username e password.' }, 400);
      }
      const user = await env.DB.prepare(
        `SELECT id, username, password_hash, password_salt, role, status, vault_salt FROM users WHERE username = ?`
      )
        .bind(username)
        .first();
      if (!user) {
        return jsonResponse({ ok: false, error: 'Credenziali non valide.' }, 401);
      }
      const computed = await hashPassword(password, user.password_salt);
      if (!timingSafeEqual(computed, user.password_hash)) {
        return jsonResponse({ ok: false, error: 'Credenziali non valide.' }, 401);
      }
      const ip = getClientIp(request);
      await recordUserIp(env.DB, user.id, ip);

      if (user.status === 'pending') {
        return jsonResponse(
          { ok: false, status: 'pending', error: 'Account in attesa di approvazione dal super-admin.' },
          403
        );
      }
      if (user.status !== 'approved') {
        return jsonResponse({ ok: false, error: 'Account disabilitato.' }, 403);
      }

      const rawToken = randomHex(32);
      const tokenHash = await sha256Hex(rawToken);
      const now = Date.now();
      const expiresAt = now + SESSION_TTL_MS;
      const deviceName = String((body && body.deviceName) || 'Browser').slice(0, 64);
      const platform = String((body && body.platform) || 'web').slice(0, 24);

      await env.DB.prepare(
        `INSERT INTO sessions (token_hash, user_id, device_name, platform, ip, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(tokenHash, user.id, deviceName, platform, ip, now, expiresAt)
        .run();

      return jsonResponse({
        ok: true,
        token: rawToken,
        expiresAt,
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          vaultSalt: user.vault_salt,
        },
      });
    }

    if (pathname === '/api/auth/me' && request.method === 'GET') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      await recordUserIp(env.DB, user.id, getClientIp(request));
      return jsonResponse({
        ok: true,
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          vaultSalt: user.vaultSalt,
        },
      });
    }

    if (pathname === '/api/auth/logout' && request.method === 'POST') {
      const user = await authenticateRequest(request, url, env);
      if (user) {
        await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(user.tokenHash).run();
      }
      return jsonResponse({ ok: true });
    }

    if (pathname === '/api/auth/change-password' && request.method === 'POST') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      const body = await readJson(request);
      const currentPassword = String((body && body.currentPassword) || '');
      const newPassword = String((body && body.newPassword) || '');
      if (newPassword.length < 6) {
        return jsonResponse({ ok: false, error: 'La nuova password deve avere almeno 6 caratteri.' }, 400);
      }
      const dbUser = await env.DB.prepare(`SELECT password_hash, password_salt FROM users WHERE id = ?`)
        .bind(user.id)
        .first();
      const computed = await hashPassword(currentPassword, dbUser.password_salt);
      if (!timingSafeEqual(computed, dbUser.password_hash)) {
        return jsonResponse({ ok: false, error: 'Password attuale errata.' }, 403);
      }

      const newSalt = randomHex(16);
      const newHash = await hashPassword(newPassword, newSalt);
      const now = Date.now();

      if (body && body.encryptedVault && body.vaultSalt && body.vaultIv) {
        await env.DB.prepare(
          `UPDATE users SET password_hash = ?, password_salt = ?, encrypted_vault = ?, vault_salt = ?, vault_iv = ?, vault_updated_at = ? WHERE id = ?`
        )
          .bind(newHash, newSalt, String(body.encryptedVault), String(body.vaultSalt), String(body.vaultIv), now, user.id)
          .run();
      } else {
        await env.DB.prepare(`UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?`)
          .bind(newHash, newSalt, user.id)
          .run();
      }
      return jsonResponse({ ok: true });
    }

    // --- Encrypted Zero-Knowledge Vault ---
    if (pathname === '/api/vault' && request.method === 'GET') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      const row = await env.DB.prepare(
        `SELECT encrypted_vault, vault_salt, vault_iv, vault_updated_at FROM users WHERE id = ?`
      )
        .bind(user.id)
        .first();
      return jsonResponse({
        ok: true,
        encryptedVault: row ? row.encrypted_vault : null,
        vaultSalt: row ? row.vault_salt : user.vaultSalt,
        vaultIv: row ? row.vault_iv : null,
        updatedAt: row ? Number(row.vault_updated_at || 0) : 0,
      });
    }

    if (pathname === '/api/vault' && request.method === 'PUT') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      const body = await readJson(request);
      if (!body || !body.encryptedVault || !body.vaultIv) {
        return jsonResponse({ ok: false, error: 'Vault cifrato mancante.' }, 400);
      }
      const encryptedVault = String(body.encryptedVault);
      if (encryptedVault.length > 4 * 1024 * 1024) {
        return jsonResponse({ ok: false, error: 'Vault troppo grande (max 4MB).' }, 413);
      }
      const now = Date.now();
      const vaultSalt = body.vaultSalt ? String(body.vaultSalt) : user.vaultSalt;
      await env.DB.prepare(
        `UPDATE users SET encrypted_vault = ?, vault_salt = ?, vault_iv = ?, vault_updated_at = ? WHERE id = ?`
      )
        .bind(encryptedVault, vaultSalt, String(body.vaultIv), now, user.id)
        .run();

      if (env.USER_HUB) {
        try {
          const stub = env.USER_HUB.get(env.USER_HUB.idFromName(`user:${user.id}`));
          await stub.fetch('https://hub.internal/internal/vault-notify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updatedAt: now, senderDeviceId: body.deviceId || '' }),
          });
        } catch (_e) {}
      }

      return jsonResponse({ ok: true, updatedAt: now });
    }

    // --- Real-time Durable Object WebSocket & LAN Nodes ---
    if (pathname === '/ws/sync') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      if (!env.USER_HUB) return jsonResponse({ ok: false, error: 'Realtime hub non configurato.' }, 503);
      await recordUserIp(env.DB, user.id, getClientIp(request));
      const stub = env.USER_HUB.get(env.USER_HUB.idFromName(`user:${user.id}`));
      return stub.fetch(request);
    }

    if (pathname === '/api/lan/nodes' && request.method === 'GET') {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      if (!env.USER_HUB) return jsonResponse({ ok: true, nodes: [] });
      const stub = env.USER_HUB.get(env.USER_HUB.idFromName(`user:${user.id}`));
      return stub.fetch('https://hub.internal/internal/nodes');
    }

    // --- Super-Admin Dashboard API ---
    if (pathname.startsWith('/api/admin/')) {
      const user = await authenticateRequest(request, url, env);
      if (!user) return jsonResponse({ ok: false, error: 'Non autenticato.' }, 401);
      if (user.role !== 'admin') return jsonResponse({ ok: false, error: 'Accesso riservato al super-admin.' }, 403);

      if (pathname === '/api/admin/users' && request.method === 'GET') {
        const usersRes = await env.DB.prepare(
          `SELECT id, username, role, status, last_ip, last_seen_at, created_at FROM users ORDER BY created_at DESC`
        ).all();
        const ipsRes = await env.DB.prepare(
          `SELECT user_id, ip, last_seen_at FROM user_ips ORDER BY last_seen_at DESC`
        ).all();
        const sessRes = await env.DB.prepare(
          `SELECT user_id, COUNT(*) as cnt FROM sessions WHERE expires_at > ? GROUP BY user_id`
        )
          .bind(Date.now())
          .all();

        const ipsByUser = new Map();
        for (const r of (ipsRes && ipsRes.results) || []) {
          if (!ipsByUser.has(r.user_id)) ipsByUser.set(r.user_id, []);
          ipsByUser.get(r.user_id).push({ ip: r.ip, lastSeenAt: r.last_seen_at });
        }
        const sessByUser = new Map();
        for (const r of (sessRes && sessRes.results) || []) {
          sessByUser.set(r.user_id, Number(r.cnt || 0));
        }

        const list = ((usersRes && usersRes.results) || []).map((u) => ({
          id: u.id,
          username: u.username,
          role: u.role,
          status: u.status,
          lastIp: u.last_ip || '',
          ips: ipsByUser.get(u.id) || [],
          lastSeenAt: u.last_seen_at || 0,
          createdAt: u.created_at || 0,
          activeSessions: sessByUser.get(u.id) || 0,
        }));
        return jsonResponse({ ok: true, users: list });
      }

      if (pathname === '/api/admin/users/approve' && request.method === 'POST') {
        const body = await readJson(request);
        const uid = Number(body && body.userId);
        if (!uid) return jsonResponse({ ok: false, error: 'userId mancante.' }, 400);
        await env.DB.prepare(`UPDATE users SET status = 'approved' WHERE id = ?`).bind(uid).run();
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/admin/users/disable' && request.method === 'POST') {
        const body = await readJson(request);
        const uid = Number(body && body.userId);
        if (!uid || uid === user.id) return jsonResponse({ ok: false, error: 'Operazione non consentita.' }, 400);
        await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).bind(uid).run();
        await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(uid).run();
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/admin/users/revoke-sessions' && request.method === 'POST') {
        const body = await readJson(request);
        const uid = Number(body && body.userId);
        if (!uid) return jsonResponse({ ok: false, error: 'userId mancante.' }, 400);
        await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(uid).run();
        return jsonResponse({ ok: true });
      }

      if (pathname === '/api/admin/users/delete' && request.method === 'POST') {
        const body = await readJson(request);
        const uid = Number(body && body.userId);
        if (!uid || uid === user.id) return jsonResponse({ ok: false, error: 'Non puoi eliminare te stesso.' }, 400);
        await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(uid).run();
        await env.DB.prepare(`DELETE FROM user_ips WHERE user_id = ?`).bind(uid).run();
        await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(uid).run();
        return jsonResponse({ ok: true });
      }
    }

    if (pathname.startsWith('/api/')) {
      return jsonResponse({ ok: false, error: 'Backend API disabled (hosting-only worker)' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
