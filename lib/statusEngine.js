// Shared status auto-view / auto-like pipeline.
//
// Statuses reach the bot through two independent delivery paths:
//   1. raw CB:status stanzas — the pinned Baileys fork only ACKs top-level
//      <status> stanzas (see its messages-recv.js handleChannelStatus), so a
//      direct ws listener is the primary path for contact statuses;
//   2. messages.upsert with key.remoteJid === 'status@broadcast'.
// Both paths funnel into processStatusId(), which claims every status id
// exactly once (claim persisted to status-likes.json, 24h TTL so likes
// survive reconnects and restarts) and RELEASES the claim when the like
// send fails, so the next delivery can retry.
//
// Nothing in this module swallows errors silently: every failed action is
// logged (single line, always), and per-status activity is logged as one
// short line whenever DEBUG_STATUS=1 is set in the environment.
import fs from 'fs';
import path from 'path';

const STATUS_BROADCAST = 'status@broadcast';
const STATUS_LIKE_TTL = 24 * 60 * 60 * 1000;
const STATUS_LIKE_MAX = 3000;
const LID_RESOLVE_TIMEOUT = 4000;
const DEFAULT_EMOJIS = ['❤️', '🩶', '🔥', '🤍', '♦️', '🎉', '💚', '💯', '✨', '☢️', '😍', '🎊'];

const dbg = (...args) => {
  if (process.env.DEBUG_STATUS) console.log('[STATUS-DBG]', ...args);
};
const logStatus = (line) => {
  if (process.env.DEBUG_STATUS) console.log('[STATUS]', line);
};
const logErr = (line) => {
  console.error(`[STATUS] ${line}`);
};

// Persisted claim store: statusId -> timestamp of the claim. Claims older
// than 24h are dropped on load/flush (statuses themselves expire in 24h).
class StatusClaimStore {
  constructor(file) {
    this.file = file;
    this.map = new Map();
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        const now = Date.now();
        for (const [id, ts] of Object.entries(raw || {})) {
          if (typeof ts === 'number' && (now - ts) < STATUS_LIKE_TTL) this.map.set(id, ts);
        }
      }
    } catch (e) {
      logErr(`claim store unreadable, starting fresh: ${e?.message || e}`);
    }
    return this.map;
  }

  has(id) { return this.map.has(id); }

  claim(id) {
    this.map.set(id, Date.now());
    this.saveSoon();
  }

  release(id) {
    if (this.map.delete(id)) this.saveSoon();
  }

  prune() {
    const now = Date.now();
    for (const [id, ts] of this.map) {
      if ((now - ts) >= STATUS_LIKE_TTL) this.map.delete(id);
    }
    while (this.map.size > STATUS_LIKE_MAX) {
      this.map.delete(this.map.keys().next().value);
    }
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 5000);
  }

  flush() {
    try {
      const now = Date.now();
      const out = {};
      for (const [id, ts] of this.map) {
        if ((now - ts) < STATUS_LIKE_TTL) out[id] = ts;
      }
      fs.writeFileSync(this.file, JSON.stringify(out));
    } catch (e) {
      logErr(`claim store write failed (likes will repeat after restart): ${e?.message || e}`);
    }
  }
}

function pickEmoji(raw) {
  if (typeof raw === 'string' && raw.length > 0 && raw !== 'random') return raw;
  return DEFAULT_EMOJIS[Math.floor(Math.random() * DEFAULT_EMOJIS.length)];
}

function settingOn(v) {
  return v === true || v === 'true' || v === 1;
}

// Parse a raw CB:status stanza. Returns { id, participant } or { skip, reason }.
// Verified shapes (see fork messages-recv.js:1644 — it only acks these):
//   personal:  <status from="<poster @s.whatsapp.net | @lid>" id="..."/>
//   legacy:    <status from="status@broadcast" participant="<poster>" id="..."/>
// Newsletter (@newsletter) and group (@g.us) statuses are decoded by the fork
// itself on separate paths and must not be liked here.
export function parseStatusNode(node) {
  const from = node?.attrs?.from || '';
  const id = node?.attrs?.id || '';
  let participant = '';
  if (from === STATUS_BROADCAST) {
    participant = node?.attrs?.participant || '';
  } else if (from.endsWith('@s.whatsapp.net') || from.endsWith('@lid')) {
    participant = from;
  } else {
    return { skip: true, reason: `ignored stanza from ${from || '(no from)'}` };
  }
  if (!id) return { skip: true, reason: 'stanza has no id' };
  if (!participant) return { skip: true, reason: 'no poster jid' };
  return { id, participant };
}

export function createStatusEngine({
  sessionDir,
  getSettings,
  resolveLid = null,
  lidPhoneCache = null,
} = {}) {
  const claims = new StatusClaimStore(path.join(sessionDir || '.', 'status-likes.json'));

  async function resolvePosterJid(client, rawParticipant) {
    let posterJid = rawParticipant;
    if (String(rawParticipant).endsWith('@lid')) {
      const lidNum = rawParticipant.split('@')[0].split(':')[0];
      const cached = lidPhoneCache?.get(lidNum);
      if (cached) {
        const n = String(cached).replace(/\D/g, '');
        if (n && n !== lidNum) posterJid = n + '@s.whatsapp.net';
      }
      if (posterJid === rawParticipant && resolveLid) {
        posterJid = await Promise.race([
          Promise.resolve(resolveLid(client, rawParticipant)).catch(() => rawParticipant),
          new Promise((resolve) => setTimeout(() => resolve(rawParticipant), LID_RESOLVE_TIMEOUT)),
        ]) || rawParticipant;
      }
    }
    return posterJid || rawParticipant;
  }

  async function viewStatus(client, statusId, participant, keyExtras) {
    try {
      await client.readMessages([{ ...keyExtras, remoteJid: STATUS_BROADCAST, id: statusId, participant, fromMe: false }]);
      dbg(`view ok ${statusId} ${participant}`);
      return true;
    } catch (e) {
      logErr(`view failed ${statusId} ${participant}: ${e?.message || e}`);
      return false;
    }
  }

  async function likeStatus(client, statusId, participant, emoji, keyExtras, statusJidList) {
    try {
      await client.sendMessage(STATUS_BROADCAST,
        { react: { text: emoji, key: { ...keyExtras, remoteJid: STATUS_BROADCAST, id: statusId, participant, fromMe: false } } },
        { statusJidList });
      dbg(`like ok ${statusId} ${participant} emoji=${emoji}`);
      return true;
    } catch (e) {
      logErr(`like failed ${statusId} ${participant} emoji=${emoji}: ${e?.message || e}`);
      return false;
    }
  }

  async function processStatusId(client, statusId, rawParticipant, path = 'cb:status', keyExtras = {}) {
    if (!statusId || !rawParticipant) {
      logStatus(`${path} skipped statusId=${statusId || '(none)'} poster=${rawParticipant || '(none)'} reason=missing-id-or-poster`);
      return;
    }
    if (String(rawParticipant).endsWith('@g.us')) {
      logStatus(`${path} skipped statusId=${statusId} reason=group-jid`);
      return;
    }
    const st = (typeof getSettings === 'function' ? (getSettings() || {}) : {}) || {};
    const autoviewOn = settingOn(st.autoview);
    const autolikeOn = settingOn(st.autolike);
    if (!autoviewOn && !autolikeOn) {
      logStatus(`${path} skipped statusId=${statusId} poster=${rawParticipant} reason=autolike+autoview-off`);
      return;
    }

    // Claim synchronously so the two delivery paths can never both act on the
    // same status id. Released again below if the like send fails.
    if (claims.has(statusId)) {
      dbg(`${path} duplicate ${statusId}`);
      logStatus(`${path} skipped statusId=${statusId} poster=${rawParticipant} reason=already-claimed`);
      return;
    }
    claims.claim(statusId);
    claims.prune();

    const posterJid = await resolvePosterJid(client, rawParticipant);
    const botJid = client.decodeJid?.(client.user?.id) || client.user?.id || '';
    if (posterJid && botJid && posterJid === botJid) {
      claims.release(statusId);
      logStatus(`${path} skipped statusId=${statusId} poster=${rawParticipant} reason=own-status`);
      return;
    }

    const emoji = pickEmoji(st.autolikeemoji);
    const statusJidList = [posterJid, botJid].filter(Boolean);

    let liked = false;
    let viewed = false;
    if (autoviewOn) viewed = await viewStatus(client, statusId, posterJid, keyExtras);
    if (autolikeOn) liked = await likeStatus(client, statusId, posterJid, emoji, keyExtras, statusJidList);

    // Release the claim when the like could not be delivered so the next
    // delivery of the same status (other path, reconnect, retry) can retry.
    if (autolikeOn && !liked) {
      claims.release(statusId);
      dbg(`claim released for ${statusId} (like failed, will retry on next delivery)`);
    }

    logStatus(`${path} statusId=${statusId} poster=${posterJid} ${autolikeOn ? (liked ? 'liked' : 'like-failed') : 'like-off'} ${autoviewOn ? (viewed ? 'viewed' : 'view-failed') : 'view-off'}`);
  }

  async function handleStatusNode(client, node) {
    try {
      const parsed = parseStatusNode(node);
      if (parsed.skip) {
        dbg(`stanza ignored: ${parsed.reason}`);
        return;
      }
      dbg(`cb:status stanza id=${parsed.id} poster=${parsed.participant}`);
      await processStatusId(client, parsed.id, parsed.participant, 'cb:status');
    } catch (e) {
      logErr(`cb:status handler error: ${e?.message || e}`);
    }
  }

  async function handleUpsertStatus(client, mek) {
    try {
      const key = mek?.key || {};
      if (key.remoteJid !== STATUS_BROADCAST && key.remoteJidAlt !== STATUS_BROADCAST) return;
      if (key.fromMe) return;
      const id = key.id || '';
      const participant = key.participantAlt || key.participant || '';
      if (!id || !participant) {
        logStatus(`upsert skipped statusId=${id || '(none)'} poster=${participant || '(none)'} reason=missing-id-or-poster`);
        return;
      }
      dbg(`upsert status id=${id} poster=${participant}`);
      await processStatusId(client, id, participant, 'upsert', { fromMe: false });
    } catch (e) {
      logErr(`upsert status handler error: ${e?.message || e}`);
    }
  }

  return {
    processStatusId,
    handleStatusNode,
    handleUpsertStatus,
    flush: () => claims.flush(),
  };
}
