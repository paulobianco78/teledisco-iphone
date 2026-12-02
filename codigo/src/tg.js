// Acesso ao canal "TeleDisco Storage" pelo Telegram (GramJS, no navegador).
import { Buffer } from "buffer";
import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions";
import bigInt from "big-integer";

import { CHANNEL_TITLE, INDEX_TAG, INBOX_TAG } from "./const.js";
const REQ = 512 * 1024;                 // tamanho de cada pedido ao Telegram
const UP = 512 * 1024;                  // tamanho de cada pedaço enviado

export class Tg {
  constructor({ apiId, apiHash, session }) {
    this.apiId = Number(apiId);
    this.apiHash = apiHash;
    this.client = new TelegramClient(new StringSession(session || ""), this.apiId, apiHash, {
      connectionRetries: 10, retryDelay: 2000, useWSS: true, autoReconnect: true,
      deviceModel: "TeleDisco iPhone", appVersion: "1.0", systemVersion: "web",
      langCode: "pt", systemLangCode: "pt-BR",
    });
    this.client.setLogLevel("error");
    this.media = new Map();
  }

  async connect() { await this.client.connect(); }
  async authorized() { return this.client.checkAuthorization(); }
  session() { return this.client.session.save(); }

  /** Login com callbacks da interface (telefone, código, senha de 2 etapas). */
  async login(ui) {
    await this.client.start({
      phoneNumber: ui.phone,
      phoneCode: ui.code,
      password: ui.password,
      onError: async (e) => ui.error(e),
    });
  }

  async logout() { try { await this.client.invoke(new Api.auth.LogOut()); } catch { /* ignore */ } }
  async disconnect() { try { await this.client.disconnect(); } catch { /* ignore */ } }

  /** Encontra o canal: pelo id/hash que vieram do PC, ou pelo nome. */
  async findChannel(hint) {
    if (hint && hint.channelId && hint.accessHash) {
      this.peer = new Api.InputPeerChannel({
        channelId: bigInt(String(hint.channelId)), accessHash: bigInt(String(hint.accessHash)) });
      try { await this.client.getMessages(this.peer, { limit: 1 }); return hint; } catch { /* tenta pelo nome */ }
    }
    for await (const d of this.client.iterDialogs({})) {
      const e = d.entity;
      if (e && e.className === "Channel" && e.title === CHANNEL_TITLE && e.creator) {
        this.peer = new Api.InputPeerChannel({ channelId: e.id, accessHash: e.accessHash });
        return { channelId: e.id.toString(), accessHash: e.accessHash.toString() };
      }
    }
    throw new Error(`Não achei o canal "${CHANNEL_TITLE}" nesta conta. Entrou com a conta certa?`);
  }

  /** Baixa a cópia mais recente do índice (SQLite). Devolve {data, date} ou null. */
  async latestIndex(progress) {
    const msgs = await this.client.getMessages(this.peer, { search: INDEX_TAG, limit: 10 });
    for (const m of msgs) {
      if (m.document && (m.message || "").startsWith(INDEX_TAG)) {
        const data = await this.client.downloadMedia(m, { progressCallback: progress });
        return { data: new Uint8Array(data), date: new Date(m.date * 1000), msgId: m.id };
      }
    }
    return null;
  }

  async inbox() {
    const out = [];
    let offsetId = 0;
    for (;;) {
      const msgs = await this.client.getMessages(this.peer, { search: INBOX_TAG, limit: 100, offsetId });
      for (const m of msgs) if ((m.message || "").startsWith(INBOX_TAG)) out.push({ id: m.id, text: m.message });
      if (msgs.length < 100) break;
      offsetId = msgs[msgs.length - 1].id;
    }
    return out;
  }

  async _media(msgId, refresh = false) {
    if (!refresh && this.media.has(msgId)) return this.media.get(msgId);
    const [m] = await this.client.getMessages(this.peer, { ids: [msgId] });
    if (!m || !m.media) throw new Error(`A mensagem ${msgId} não existe mais no canal`);
    this.media.set(msgId, m.media);
    return m.media;
  }

  /** Lê `length` bytes da mensagem `msgId` a partir de `offset`. */
  async download(msgId, offset, length, signal) {
    const start = offset - (offset % REQ);
    const n = Math.ceil((offset + length - start) / REQ);
    const go = async (refresh) => {
      const media = await this._media(msgId, refresh);
      const parts = [];
      for await (const chunk of this.client.iterDownload({
        file: media, offset: bigInt(start), requestSize: REQ, limit: n })) {
        if (signal?.aborted) throw new DOMException("cancelado", "AbortError");
        parts.push(chunk);
      }
      const all = concat(parts);
      return all.subarray(offset - start, offset - start + length);
    };
    try { return await go(false); } catch (e) {
      if (String(e.errorMessage || e.message).includes("FILE_REFERENCE")) return go(true);
      throw e;
    }
  }

  /**
   * Envia um documento cujo conteúdo vem de `reader(pos, n)` (Promise<Uint8Array>)
   * e devolve o id da mensagem criada.
   */
  async uploadDocument(name, size, reader, caption, onBytes, signal) {
    const fileId = bigInt.randBetween(bigInt("-9223372036854775808"), bigInt("9223372036854775807"));
    const big = size > 10 * 1024 * 1024;
    const total = Math.ceil(size / UP);
    const send = async (i) => {
      const bytes = await reader(i * UP, Math.min(UP, size - i * UP));
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const req = big
        ? new Api.upload.SaveBigFilePart({ fileId, filePart: i, fileTotalParts: total, bytes: buf })
        : new Api.upload.SaveFilePart({ fileId, filePart: i, bytes: buf });
      for (let attempt = 0; ; attempt++) {
        if (signal?.aborted) throw new DOMException("cancelado", "AbortError");
        try { await this.client.invoke(req); break; } catch (e) {
          if (attempt >= 4) throw e;
          await sleep(1000 * (attempt + 1) + (e.seconds || 0) * 1000);
        }
      }
      onBytes?.(bytes.byteLength);
    };
    // até 3 pedaços ao mesmo tempo (mais rápido, sem exagerar)
    let next = 0;
    const worker = async () => { while (next < total) await send(next++); };
    await Promise.all([worker(), worker(), worker()]);
    const file = big
      ? new Api.InputFileBig({ id: fileId, parts: total, name })
      : new Api.InputFile({ id: fileId, parts: total, name, md5Checksum: "" });
    const res = await this.client.invoke(new Api.messages.SendMedia({
      peer: this.peer,
      media: new Api.InputMediaUploadedDocument({
        file, mimeType: "application/octet-stream", forceFile: true,
        attributes: [new Api.DocumentAttributeFilename({ fileName: name })],
      }),
      message: caption,
      randomId: bigInt.randBetween(bigInt(1), bigInt("9223372036854775807")),
    }));
    return messageIdFrom(res);
  }

  async sendText(text) {
    const res = await this.client.invoke(new Api.messages.SendMessage({
      peer: this.peer, message: text, noWebpage: true,
      randomId: bigInt.randBetween(bigInt(1), bigInt("9223372036854775807")),
    }));
    return messageIdFrom(res);
  }

  async deleteMessages(ids) {
    if (ids.length) await this.client.deleteMessages(this.peer, ids, { revoke: true });
  }
}

function messageIdFrom(res) {
  for (const u of res.updates || []) {
    if ((u.className === "UpdateNewChannelMessage" || u.className === "UpdateNewMessage") && u.message?.id) return u.message.id;
  }
  for (const u of res.updates || []) if (u.className === "UpdateMessageID") return u.id;
  if (res.id) return res.id;
  throw new Error("O Telegram não devolveu o número da mensagem enviada");
}

function concat(parts) {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
