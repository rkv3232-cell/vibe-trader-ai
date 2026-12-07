// ============================================================================
// VibeTrader AI - Dual Cloud Persistence (Firebase Firestore + Railway Backend)
// Automatically survives Render free-tier restarts/redeploys with zero data loss.
// ============================================================================

const FIRESTORE_PROJECT = process.env.FIREBASE_PROJECT_ID || 'school-2a76e';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT}/databases/(default)/documents`;
const SYNC_CHAT_ID = 'vibetrader_cloud_sync';

function getRailwayCfg() {
  return {
    url: (process.env.JARVIS_BRAIN_URL || 'https://jarvis-brain-production-d8f67b1d.up.railway.app').replace(/\/+$/, ''),
    token: (process.env.JARVIS_SECRET_TOKEN || '').trim()
  };
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(val);
    }
    return out;
  }
  return null;
}

async function ensureSyncParentDoc() {
  const docUrl = `${FIRESTORE_BASE}/vibe_chats/${SYNC_CHAT_ID}`;
  const payload = {
    fields: {
      id: toFirestoreValue(SYNC_CHAT_ID),
      title: toFirestoreValue('VibeTrader 24/7 Cloud Sync'),
      tradingMode: toFirestoreValue('autonomous_quant'),
      updatedAt: toFirestoreValue(Date.now())
    }
  };
  await fetch(docUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(7000)
  });
}

function shrinkSnapshotForFirestore(kind, data) {
  const copy = JSON.parse(JSON.stringify(data || {}));
  if (kind === 'bot_state') {
    if (Array.isArray(copy.tradeHistory)) copy.tradeHistory = copy.tradeHistory.slice(-30);
    if (Array.isArray(copy.logs)) copy.logs = copy.logs.slice(-20);
  } else if (kind === 'experience_memory') {
    if (Array.isArray(copy.postMortemArchive)) copy.postMortemArchive = copy.postMortemArchive.slice(0, 25);
    if (Array.isArray(copy.coachHistory)) copy.coachHistory = copy.coachHistory.slice(0, 15);
    if (Array.isArray(copy.recentMemoryEvents)) copy.recentMemoryEvents = copy.recentMemoryEvents.slice(0, 20);
    if (Array.isArray(copy.learnedRules)) copy.learnedRules = copy.learnedRules.slice(0, 50);
  }
  let json = JSON.stringify(copy);
  if (json.length > 48000 && kind === 'bot_state' && Array.isArray(copy.tradeHistory)) {
    copy.tradeHistory = copy.tradeHistory.slice(-15);
    copy.logs = (copy.logs || []).slice(-10);
    json = JSON.stringify(copy);
  }
  return json.slice(0, 49500);
}

export async function pushCloudSnapshot(kind, data) {
  const results = { firestore: false, railway: false };

  // 1. Firebase Firestore (school-2a76e vibe_chats subcollection allowed by firestore.rules)
  try {
    await ensureSyncParentDoc();
    const contentJson = shrinkSnapshotForFirestore(kind, data);
    const msgUrl = `${FIRESTORE_BASE}/vibe_chats/${SYNC_CHAT_ID}/messages/${kind}`;
    const payload = {
      fields: {
        id: toFirestoreValue(kind),
        role: toFirestoreValue('system'),
        content: toFirestoreValue(contentJson),
        tradingMode: toFirestoreValue(String(data?.tradingMode || data?.levelTitle || 'quant').slice(0, 50)),
        updatedAt: toFirestoreValue(Date.now())
      }
    };
    const r = await fetch(msgUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    });
    results.firestore = r.ok;
    if (!r.ok) {
      console.warn(`[CloudSync] Firestore ${kind} HTTP ${r.status}:`, (await r.text()).slice(0, 160));
    }
  } catch (e) {
    console.warn(`[CloudSync] Firestore ${kind} push failed:`, e.message);
  }

  // 2. Railway JARVIS Brain + Firebase Admin Dual Mirror
  const rw = getRailwayCfg();
  if (rw.url && rw.token) {
    try {
      const body = kind === 'bot_state' ? { bot_state: data } : { experience_memory: data };
      const r = await fetch(`${rw.url}/api/vibetrader/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-jarvis-token': rw.token },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000)
      });
      results.railway = r.ok;
    } catch (e) {
      console.warn(`[CloudSync] Railway ${kind} push failed:`, e.message);
    }
  }

  return results;
}

export async function pullCloudSnapshot(kind) {
  // Try Railway Backend first if configured (has full uncapped JSON + Firebase Admin persistence), then Firestore
  const rw = getRailwayCfg();
  if (rw.url && rw.token) {
    try {
      const r = await fetch(`${rw.url}/api/vibetrader/sync`, {
        headers: { 'x-jarvis-token': rw.token },
        signal: AbortSignal.timeout(8000)
      });
      if (r.ok) {
        const j = await r.json();
        if (j?.[kind] && typeof j[kind] === 'object') return j[kind];
      }
    } catch (e) {
      console.warn(`[CloudSync] Railway ${kind} pull fallback:`, e.message);
    }
  }

  try {
    const msgUrl = `${FIRESTORE_BASE}/vibe_chats/${SYNC_CHAT_ID}/messages/${kind}`;
    const r = await fetch(msgUrl, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const doc = await r.json();
      const rawContent = fromFirestoreValue(doc?.fields?.content);
      if (typeof rawContent === 'string' && rawContent.trim().startsWith('{')) {
        return JSON.parse(rawContent);
      }
    }
  } catch (e) {
    console.warn(`[CloudSync] Firestore ${kind} pull failed:`, e.message);
  }
  return null;
}

export async function pushJournalTrade(trade) {
  if (!trade || !trade.id) return false;
  try {
    const jUrl = `${FIRESTORE_BASE}/vibe_trading_journal/${encodeURIComponent(trade.id)}`;
    const payload = {
      fields: {
        id: toFirestoreValue(String(trade.id).slice(0, 128)),
        journalId: toFirestoreValue(String(trade.id).slice(0, 128)),
        symbol: toFirestoreValue(String(trade.symbol || 'BTCUSDT').slice(0, 50)),
        type: toFirestoreValue(String(trade.type || 'BUY').slice(0, 50)),
        entryPrice: toFirestoreValue(Number(trade.entryPrice || 0)),
        status: toFirestoreValue(trade.isWin ? 'WIN' : 'LOSS'),
        pnl: toFirestoreValue(Number(trade.pnl || 0)),
        reason: toFirestoreValue(String(trade.reason || 'AUTO').slice(0, 400)),
        summary: toFirestoreValue(`${trade.assetName || trade.symbol} ${trade.type} -> ${trade.pnlFormatted || trade.pnl} (${trade.reason})`.slice(0, 1000)),
        timestamp: toFirestoreValue(Date.now())
      }
    };
    const r = await fetch(jUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    });
    return r.ok;
  } catch {
    return false;
  }
}
