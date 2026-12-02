// Interface do TeleDisco para iPhone.
import { Buffer } from "buffer";
import * as C from "./crypt.js";
import { Drive } from "./drive.js";
import { Tg } from "./tg.js";

globalThis.Buffer = globalThis.Buffer || Buffer;

const $ = (s, el = document) => el.querySelector(s);
const app = $("#app");
const LS = {
  get(k) { try { return JSON.parse(localStorage.getItem("td." + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("td." + k, JSON.stringify(v)); } catch { /* sem armazenamento */ } },
  del(k) { try { localStorage.removeItem("td." + k); } catch { /* idem */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));

let tg, drive, cwd, indexDate;
const S = { uploads: [] };

// ---------- utilidades de tela ----------
function screen(html) { app.innerHTML = html; window.scrollTo(0, 0); }
const clearToasts = () => document.querySelectorAll(".toast").forEach((t) => t.remove());
function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"]; let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0).replace(".", ",")} ${u[i]}`;
}
function fmtDate(sec) {
  const d = new Date(sec * 1000);
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) + " " +
    d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}
function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = "toast " + kind; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add("show"), 10);
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 300); }, kind === "err" ? 6000 : 3000);
}
function friendly(e) {
  const m = String(e?.errorMessage || e?.message || e);
  if (m.includes("PHONE_CODE_INVALID")) return "Código errado. Confira e tente de novo.";
  if (m.includes("PHONE_CODE_EXPIRED")) return "O código expirou. Peça outro.";
  if (m.includes("PASSWORD_HASH_INVALID")) return "Senha de 2 etapas errada.";
  if (m.includes("PHONE_NUMBER_INVALID")) return "Número inválido. Use o formato +55 11 91234-5678.";
  if (m.includes("API_ID_INVALID")) return "api_id ou api_hash inválidos.";
  if (m.includes("FLOOD")) return "O Telegram pediu para esperar um pouco. Tente daqui a alguns minutos.";
  if (m.includes("AUTH_KEY_UNREGISTERED") || m.includes("SESSION_REVOKED")) return "A sessão foi encerrada. Entre de novo.";
  return m;
}
function ask(title, { label, type = "text", hint = "", placeholder = "", button = "Continuar", autocomplete = "off" }) {
  return new Promise((resolve) => {
    screen(`<main class="card">
      <h1>${esc(title)}</h1>
      ${hint ? `<p class="muted">${hint}</p>` : ""}
      <form id="f"><label>${esc(label)}<input id="v" type="${type}" placeholder="${esc(placeholder)}"
        autocomplete="${autocomplete}" ${type === "tel" || type === "number" ? 'inputmode="numeric"' : ""} required></label>
      <button class="primary">${esc(button)}</button></form></main>`);
    const v = $("#v"); setTimeout(() => v.focus(), 50);
    $("#f").onsubmit = (e) => { e.preventDefault(); const x = v.value.trim(); if (x) { screen(busy("Aguarde…")); resolve(x); } };
  });
}
const busy = (msg) => `<main class="card center"><div class="spinner"></div><p id="busy">${esc(msg)}</p></main>`;
const setBusy = (msg) => { const b = $("#busy"); if (b) b.textContent = msg; };

// ---------- configuração inicial (QR do PC) ----------
// Código de conexão = base64url do JSON {i, h, c, a} que o PC põe no QR (#setup=...).
function applySetupCode(code) {
  const m = String(code).match(/(?:setup=)?([A-Za-z0-9_-]{20,})/);
  if (!m) return false;
  try {
    const j = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
    if (!j.i || !j.h) return false;
    const old = LS.get("cfg");
    if (!old || old.apiId !== String(j.i)) LS.del("session");
    LS.set("cfg", { apiId: String(j.i), apiHash: j.h, channelId: j.c ? String(j.c) : "", accessHash: j.a ? String(j.a) : "" });
    LS.set("setupCode", m[1]);
    return true;
  } catch { return false; }
}
function readSetupFromUrl() {
  const m = location.hash.match(/setup=([A-Za-z0-9_-]+)/);
  if (m && applySetupCode(m[1])) {
    history.replaceState(null, "", location.pathname);
    return true;
  }
  return false;
}
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

/** No Safari, logo depois do QR: ensina a criar o ícone e copia o código para colar nele. */
function installScreen() {
  const code = LS.get("setupCode") || "";
  return new Promise((resolve) => {
    screen(`<main class="card">
      <div class="logo"><img src="icon-192.png" alt=""></div>
      <h1>Crie o ícone primeiro</h1>
      <ol>
        <li>Toque em <b>Copiar código</b> aqui embaixo.</li>
        <li>Toque em <b>Compartilhar</b> (quadrado com seta, na barra do Safari) → <b>Adicionar à Tela de Início</b> → <b>Adicionar</b>.</li>
        <li>Abra o <b>ícone TeleDisco</b> e toque em <b>Colar código</b>.</li>
      </ol>
      <button class="primary" id="copy">Copiar código</button>
      <button class="link" id="here">Prefiro usar aqui no Safari mesmo</button></main>`);
    $("#copy").onclick = async () => {
      try { await navigator.clipboard.writeText(code); toast("Código copiado. Agora crie o ícone."); }
      catch { prompt("Copie este código:", code); }
    };
    $("#here").onclick = () => resolve();
  });
}

function setupScreen() {
  const inApp = standalone();
  screen(`<main class="card">
    <div class="logo"><img src="icon-192.png" alt=""></div>
    <h1>TeleDisco</h1>
    ${inApp ? `<p>Cole o <b>código de conexão</b> que você copiou no Safari:</p>` : `
    <p>Para começar, ligue o PC uma única vez:</p>
    <ol>
      <li>Abra o <b>TeleDisco</b> no PC.</li>
      <li>Clique em <b>Conectar iPhone</b>.</li>
      <li>Aponte a <b>câmera do iPhone</b> para o QR code e toque no link.</li>
    </ol>
    <p class="muted">Ou cole aqui o código (ou o link) de conexão:</p>`}
    <form id="c"><label>Código de conexão<textarea id="code" rows="3" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea></label>
      <button type="button" class="secondary" id="paste">Colar código</button>
      <button class="primary">Continuar</button></form>
    ${inApp ? `<p class="muted">Não tem o código? No PC, clique em <b>Conectar iPhone</b>, leia o QR com a câmera
      e, na página que abrir no Safari, toque em <b>Copiar código</b>.</p>` : ""}
    <details><summary>Prefiro digitar api_id e api_hash</summary>
      <p class="muted">Em <a href="https://my.telegram.org" target="_blank" rel="noopener">my.telegram.org</a>
      (com a conta secundária) → <i>API development tools</i>.</p>
      <form id="f"><label>api_id<input id="i" inputmode="numeric" required></label>
      <label>api_hash<input id="h" autocapitalize="off" autocomplete="off" required></label>
      <button class="primary">Continuar</button></form>
    </details></main>`);
  const tryCode = (v) => {
    if (applySetupCode(v)) { start(); return true; }
    toast("Código inválido. Copie de novo na página do QR.", "err"); return false;
  };
  $("#paste").onclick = async () => {
    try { const t = await navigator.clipboard.readText(); $("#code").value = t; tryCode(t); }
    catch { $("#code").focus(); toast("Toque e segure no campo e escolha Colar."); }
  };
  $("#c").onsubmit = (e) => { e.preventDefault(); tryCode($("#code").value); };
  $("#f").onsubmit = (e) => {
    e.preventDefault();
    LS.set("cfg", { apiId: $("#i").value.trim(), apiHash: $("#h").value.trim() });
    start();
  };
}

// ---------- fluxo principal ----------
async function start() {
  const fresh = readSetupFromUrl();
  if (fresh && isIOS() && !standalone()) await installScreen();
  const cfg = LS.get("cfg");
  if (!cfg?.apiId) return setupScreen();
  screen(busy("Conectando ao Telegram…"));
  try {
    if (!tg) {
      // (__tdFakeTg só existe nos testes automáticos)
      tg = globalThis.__tdFakeTg || new Tg({ apiId: cfg.apiId, apiHash: cfg.apiHash, session: LS.get("session") || "" });
      await tg.connect();
    }
    if (!(await tg.authorized())) await login();
    setBusy("Procurando o canal…");
    const ch = await tg.findChannel(cfg);
    LS.set("cfg", { ...cfg, ...ch });
  } catch (e) {
    return errorScreen("Não consegui conectar ao Telegram", friendly(e));
  }
  await unlock();
}

async function login() {
  await tg.login({
    phone: async () => ask("Entrar no Telegram", {
      label: "Telefone da conta secundária", type: "tel", placeholder: "+55 11 91234-5678",
      hint: "Use a <b>mesma conta</b> que o TeleDisco usa no PC. O Telegram vai mandar um código para ela.",
      autocomplete: "tel",
    }).then((p) => p.replace(/[^\d+]/g, "")),
    code: async (viaApp) => ask("Código de login", {
      label: "Código", type: "text", placeholder: "12345", autocomplete: "one-time-code",
      hint: viaApp ? "Chegou uma mensagem no <b>app do Telegram</b> dessa conta (de “Telegram”)." : "Chegou por SMS.",
    }),
    password: async (hint) => ask("Verificação em 2 etapas", {
      label: "Senha de 2 etapas do Telegram", type: "password",
      hint: hint ? `Dica: ${esc(hint)}` : "Essa conta tem senha de 2 etapas.",
    }),
    // true = desiste (erros que não se resolvem tentando de novo)
    error: async (e) => { toast(friendly(e), "err"); return /API_ID|PHONE_NUMBER_BANNED|AUTH_RESTART/.test(String(e?.errorMessage || e?.message)); },
  });
  LS.set("session", tg.session());
}

async function unlock() {
  let keys = LS.get("keys");
  if (keys) keys = { dataKey: unhex(keys.d), nameKey: unhex(keys.n), nameTweak: unhex(keys.t) };
  else if (drive?.keys) keys = drive.keys;   // atualizar sem pedir a senha de novo
  let indexBytes;
  try {
    screen(busy("Baixando a lista de arquivos…"));
    const idx = await tg.latestIndex();
    if (!idx) return errorScreen("Ainda não há índice no canal",
      "Abra o TeleDisco no PC e monte a unidade uma vez: ele envia a lista de arquivos para o canal.");
    indexBytes = idx.data; indexDate = idx.date;
    S.inbox = await tg.inbox();
  } catch (e) { return errorScreen("Não consegui baixar a lista de arquivos", friendly(e)); }

  for (;;) {
    if (!keys) {
      const pw = await askPassword();
      screen(busy("Preparando a chave (alguns segundos)…"));
      keys = await C.deriveKeys(pw.value, (p) => setBusy(`Preparando a chave… ${Math.round(p * 100)}%`));
      const d = new Drive(tg, keys);
      await d.load(indexBytes, S.inbox);
      if (!d.checkPassword()) { keys = null; toast("Senha de criptografia errada.", "err"); continue; }
      if (pw.remember) LS.set("keys", { d: hex(keys.dataKey), n: hex(keys.nameKey), t: hex(keys.nameTweak) });
      drive = d;
    } else {
      drive = new Drive(tg, keys);
      await drive.load(indexBytes, S.inbox);
      if (!drive.checkPassword()) { LS.del("keys"); keys = null; continue; }
    }
    break;
  }
  const back = cwd && drive.byId.get(cwd.id);
  cwd = back || drive.root;
  clearToasts();
  browse();
}

function askPassword() {
  return new Promise((resolve) => {
    screen(`<main class="card">
      <div class="logo"><img src="icon-192.png" alt=""></div>
      <h1>Senha de criptografia</h1>
      <p class="muted">A mesma que você escolheu no TeleDisco do PC. Ela não sai deste aparelho.</p>
      <form id="f"><label>Senha<input id="v" type="password" autocomplete="current-password" required></label>
      <label class="check"><input id="r" type="checkbox" ${isIOS() || standalone() ? "checked" : ""}> Lembrar neste aparelho</label>
      <button class="primary">Abrir</button></form></main>`);
    $("#f").onsubmit = (e) => { e.preventDefault(); resolve({ value: $("#v").value, remember: $("#r").checked }); };
  });
}

function errorScreen(title, msg) {
  screen(`<main class="card"><h1>${esc(title)}</h1><p>${esc(msg)}</p>
    <button class="primary" id="retry">Tentar de novo</button>
    <button class="link danger" id="reset">Começar do zero neste aparelho</button></main>`);
  $("#retry").onclick = () => { tg = null; start(); };
  $("#reset").onclick = resetAll;
}

async function resetAll() {
  if (!confirm("Sair da conta e apagar os dados do TeleDisco deste iPhone? (Os arquivos no Telegram não são afetados.)")) return;
  try { if (tg) { await tg.logout(); await tg.disconnect(); } } catch { /* ok */ }
  for (const k of ["session", "keys", "cfg"]) LS.del(k);
  tg = drive = cwd = null;
  setupScreen();
}

// ---------- navegação ----------
const ICONS = {
  dir: "📁", img: "🖼️", video: "🎬", audio: "🎵", pdf: "📕", text: "📄", zip: "🗜️", doc: "📝", sheet: "📊", file: "📄",
};
const EXT = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", aac: "audio/aac",
  pdf: "application/pdf", txt: "text/plain", md: "text/plain", csv: "text/csv", json: "application/json", html: "text/html",
  zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword", xls: "application/vnd.ms-excel",
};
const ext = (n) => (n.includes(".") ? n.split(".").pop().toLowerCase() : "");
const mime = (n) => EXT[ext(n)] || "application/octet-stream";
function kind(n) {
  if (n.isDir) return "dir";
  const m = mime(n.name);
  if (m.startsWith("image/")) return "img";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("text/") || m === "application/json") return "text";
  if (m.includes("zip")) return "zip";
  if (m.includes("word")) return "doc";
  if (m.includes("sheet") || m.includes("excel")) return "sheet";
  return "file";
}

function browse() {
  const path = drive.pathOf(cwd);
  const items = drive.list(cwd);
  const crumbs = [`<button data-go="1">TeleDisco</button>`]
    .concat(path.map((d) => `<button data-go="${d.id}">${esc(d.name)}</button>`)).join("<span>›</span>");
  const age = indexDate ? `Lista do PC de ${fmtDate(indexDate.getTime() / 1000)}` : "";
  const mv = S.moving;
  screen(`
    <header class="bar">
      ${cwd === drive.root ? `<span class="title">TeleDisco</span>` : `<button class="back" id="up">‹ Voltar</button>`}
      <span class="spacer"></span>
      <button class="icon" id="refresh" title="Atualizar" aria-label="Atualizar">⟳</button>
      <button class="icon" id="menu" title="Opções" aria-label="Opções">⋯</button>
    </header>
    <nav class="crumbs">${crumbs}</nav>
    ${mv ? `<div class="moving">Movendo <b>${esc(mv.name)}</b>. Abra a pasta de destino e toque em <b>Mover para cá</b>.</div>` : ""}
    <ul class="list">${items.map((n) => `
      <li data-id="${n.id}" class="${mv === n ? "dim" : ""}">
        <span class="ic">${ICONS[kind(n)]}</span>
        <span class="nm"><b>${esc(n.name)}</b>
          <small>${n.isDir ? `${drive.list(n).length} ${drive.list(n).length === 1 ? "item" : "itens"}` :
            `${fmtSize(drive.plainSize(n))} · ${fmtDate(n.mtime)}`}${n.pending ? ` · <i class="pend">aguardando o PC</i>` : ""}</small></span>
        ${mv ? (n.isDir ? `<span class="chev">›</span>` : "") : `<button class="more" data-more="${n.id}" aria-label="Ações">⋯</button>`}
      </li>`).join("") || `<li class="empty">Pasta vazia</li>`}
    </ul>
    <p class="foot muted">${esc(age)}</p>
    <div id="uploads"></div>
    <div class="fab">${mv ? `
      <button id="mv-cancel" class="secondary">Cancelar</button>
      <button id="mv-here" class="primary">Mover para cá</button>` : `
      <button id="mk" class="secondary">＋ Pasta</button>
      <button id="up-btn" class="primary">⬆ Enviar</button>`}
    </div>
    <input id="files" type="file" multiple hidden>`);
  renderUploads();
  $("#up")?.addEventListener("click", () => { cwd = drive.byId.get(cwd.parent) || drive.root; browse(); });
  $(".crumbs").onclick = (e) => { const b = e.target.closest("[data-go]"); if (b) { cwd = drive.byId.get(+b.dataset.go); browse(); } };
  $(".list").onclick = (e) => {
    const more = e.target.closest("[data-more]");
    if (more) { e.stopPropagation(); return actions(drive.byId.get(+more.dataset.more)); }
    const li = e.target.closest("li[data-id]"); if (!li) return;
    const n = drive.byId.get(+li.dataset.id);
    if (n.isDir) { if (mv !== n) { cwd = n; browse(); } } else if (!mv) openFile(n);
  };
  $("#refresh").onclick = () => unlock();
  $("#menu").onclick = menu;
  if (mv) {
    $("#mv-cancel").onclick = () => { S.moving = null; browse(); };
    $("#mv-here").onclick = () => run(async () => { await drive.move(mv, cwd); S.moving = null; }, "Movido.");
    return;
  }
  $("#mk").onclick = () => {
    const name = prompt("Nome da nova pasta:");
    if (name) run(async () => { cwd = await drive.newFolder(cwd, name); }, "Pasta criada.");
  };
  $("#up-btn").onclick = () => $("#files").click();
  $("#files").onchange = (e) => { for (const f of e.target.files) enqueueUpload(cwd, f); e.target.value = ""; };
}

/** Roda uma mudança (renomear, mover...), mostra o resultado e redesenha. */
async function run(fn, okMsg) {
  try {
    await fn();
    browse();
    if (okMsg) toast(`${okMsg} Vai para o PC na próxima vez que o TeleDisco abrir lá.`);
  } catch (e) { toast(friendly(e), "err"); }
}

function sheet(title, buttons) {
  const el = document.createElement("div");
  el.className = "sheet";
  el.innerHTML = `<div class="panel">${title ? `<p class="sheet-title">${esc(title)}</p>` : ""}${buttons.map((b, i) =>
    `<button data-i="${i}" class="${b.cls || ""}">${esc(b.label)}</button>`).join("")}
    <button data-i="-1" class="secondary">Fechar</button></div>`;
  document.body.appendChild(el);
  el.onclick = (e) => {
    const i = e.target.dataset.i;
    if (i === undefined && e.target !== el) return;
    el.remove();
    if (i !== undefined && +i >= 0) buttons[+i].fn();
  };
}

function actions(n) {
  const trash = drive.inTrash(n);
  const btns = [];
  if (!n.isDir) btns.push({ label: "Abrir", fn: () => openFile(n) });
  btns.push({ label: "Renomear", fn: () => {
    const name = prompt("Novo nome:", n.name);
    if (name && name !== n.name) run(() => drive.rename(n, name), "Renomeado.");
  } });
  btns.push({ label: trash ? "Restaurar / mover para…" : "Mover para…", fn: () => { S.moving = n; cwd = trash ? drive.root : cwd; browse(); } });
  if (!n.isDir) {
    btns.push({ label: "Substituir por outro arquivo…", fn: () => pickReplace(n) });
    if (kind(n) === "text" && drive.plainSize(n) < 1e6) btns.push({ label: "Editar texto", fn: () => editText(n) });
  }
  if (trash) btns.push({ label: "Apagar de vez", cls: "danger", fn: () => {
    if (confirm(`Apagar "${n.name}" para sempre? Não dá para desfazer.`)) run(() => drive.deleteForever(n), "Apagado de vez.");
  } });
  else btns.push({ label: "Apagar (vai para a Lixeira)", cls: "danger", fn: () => {
    if (confirm(`Mover "${n.name}" para a Lixeira do TeleDisco?`)) run(() => drive.trash(n), "Movido para a Lixeira do TeleDisco.");
  } });
  sheet(n.name, btns);
}

function pickReplace(n) {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.onchange = () => { const f = inp.files[0]; if (f) enqueueUpload(drive.byId.get(n.parent), f, n); };
  inp.click();
}

async function editText(n) {
  let text;
  try {
    screen(busy("Abrindo…"));
    text = await (await drive.readAll(n)).text();
  } catch (e) { toast(friendly(e), "err"); return browse(); }
  screen(`<header class="bar"><button class="back" id="cancel">‹ Cancelar</button><span class="title small">${esc(n.name)}</span>
    <span class="spacer"></span><button class="icon save" id="save">Salvar</button></header>
    <textarea id="ed" class="editor" spellcheck="false"></textarea>`);
  $("#ed").value = text;
  $("#cancel").onclick = () => browse();
  $("#save").onclick = () => {
    const f = new File([$("#ed").value], n.name, { type: "text/plain" });
    enqueueUpload(drive.byId.get(n.parent), f, n);
    browse();
  };
}

function menu() {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  sheet.innerHTML = `<div class="panel">
    <button data-a="lock">Bloquear (pedir a senha de novo)</button>
    <button data-a="link">Abrir em outro computador ou celular</button>
    <button data-a="help">Como funciona</button>
    <button data-a="reset" class="danger">Sair da conta neste aparelho</button>
    <p class="sheet-title">Versão ${VERSION}</p>
    <button data-a="close" class="secondary">Fechar</button></div>`;
  document.body.appendChild(sheet);
  sheet.onclick = async (e) => {
    const a = e.target.dataset.a;
    if (!a && e.target !== sheet) return;
    sheet.remove();
    if (a === "lock") { LS.del("keys"); drive = null; unlock(); }
    if (a === "reset") resetAll();
    if (a === "link") shareLink();
    if (a === "help") alert(
      "• Você vê a lista de arquivos que o PC enviou ao Telegram (atualizada a cada 10 min enquanto o TeleDisco está aberto, e ao fechar).\n\n" +
      "• Arquivos enviados daqui ficam no Telegram na hora e aparecem marcados “aguardando o PC”. Na próxima vez que o TeleDisco abrir no PC, eles entram na unidade.\n\n" +
      "• Tudo é cifrado e decifrado neste aparelho com a sua senha. Mantenha esta tela aberta durante envios e downloads grandes.");
  };
}

function setupLink() {
  const c = LS.get("cfg") || {};
  const json = JSON.stringify({ i: Number(c.apiId) || c.apiId, h: c.apiHash, c: c.channelId || "", a: c.accessHash || "" });
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${location.origin}${location.pathname}#setup=${b64}`;
}

function shareLink() {
  const url = setupLink();
  screen(`<main class="card"><h1>Abrir em outro aparelho</h1>
    <p>Abra este link no navegador do outro computador (Chrome, Edge, Safari…). Lá, entre com o telefone
    da conta secundária e digite a senha de criptografia.</p>
    <p class="muted">O link leva só o acesso ao app do Telegram (api_id/api_hash) e o canal, sem senhas.
    Mesmo assim, mande só para você mesmo (por exemplo, por e-mail para você).</p>
    <label>Link<textarea id="lnk" rows="4" readonly></textarea></label>
    <button class="primary" id="cp">Copiar link</button>
    ${navigator.share ? `<button class="secondary wide" id="sh">Enviar…</button>` : ""}
    <button class="link" id="bk">Voltar</button></main>`);
  $("#lnk").value = url;
  $("#cp").onclick = async () => { try { await navigator.clipboard.writeText(url); toast("Link copiado."); } catch { $("#lnk").select(); } };
  $("#sh")?.addEventListener("click", () => navigator.share({ title: "TeleDisco", url }).catch(() => {}));
  $("#bk").onclick = () => browse();
}

// ---------- abrir / salvar ----------
let wake;
async function keepAwake(on) {
  try {
    if (on && !wake && navigator.wakeLock) wake = await navigator.wakeLock.request("screen");
    if (!on && wake && !S.uploads.some((u) => u.state === "sending") && !S.downloading) { await wake.release(); wake = null; }
  } catch { /* sem suporte */ }
}

async function openFile(n) {
  const size = drive.plainSize(n);
  const ctrl = new AbortController();
  const ov = document.createElement("div");
  ov.className = "viewer";
  ov.innerHTML = `<header class="bar"><button class="back" id="vclose">‹ Voltar</button><span class="title small">${esc(n.name)}</span></header>
    <div class="vbody"><div class="prog"><div class="spinner"></div><p id="vp">Baixando… 0%</p>
    <div class="meter"><i style="width:0"></i></div><p class="muted">${fmtSize(size)}</p></div></div>`;
  document.body.appendChild(ov);
  document.body.classList.add("noscroll");
  let url;
  const close = () => { ctrl.abort(); if (url) URL.revokeObjectURL(url); ov.remove(); document.body.classList.remove("noscroll"); S.downloading = false; keepAwake(false); };
  $("#vclose", ov).onclick = close;
  if (size > 1.5 * 1024 ** 3 && !confirm(`Este arquivo tem ${fmtSize(size)}. Arquivos muito grandes podem não caber na memória do iPhone. Tentar mesmo assim?`)) return close();
  S.downloading = true; keepAwake(true);
  let blob;
  try {
    const parts = await drive.readAll(n, (d, t) => {
      const p = t ? Math.floor((d / t) * 100) : 100;
      const vp = $("#vp", ov); if (vp) vp.textContent = `Baixando… ${p}%`;
      const m = $(".meter i", ov); if (m) m.style.width = p + "%";
    }, ctrl.signal);
    blob = new Blob([parts], { type: mime(n.name) });
  } catch (e) {
    if (e.name === "AbortError") return;
    $(".vbody", ov).innerHTML = `<p class="err">${esc(friendly(e))}</p>`;
    S.downloading = false; keepAwake(false);
    return;
  }
  S.downloading = false; keepAwake(false);
  url = URL.createObjectURL(blob);
  const k = kind(n);
  const preview =
    k === "img" ? `<img src="${url}" alt="">` :
    k === "video" ? `<video src="${url}" controls playsinline autoplay></video>` :
    k === "audio" ? `<audio src="${url}" controls autoplay></audio>` :
    k === "pdf" ? `<iframe src="${url}" title="PDF"></iframe>` :
    k === "text" && blob.size < 2e6 ? `<pre>${esc(await blob.text())}</pre>` :
    `<div class="big-ic">${ICONS[k]}</div><p>${esc(n.name)}<br><span class="muted">${fmtSize(size)}</span></p>`;
  $(".vbody", ov).innerHTML = `<div class="preview">${preview}</div>
    <div class="actions"><button class="primary" id="share">Salvar…</button>
    <a class="secondary btn" href="${url}" target="_blank" rel="noopener" download="${esc(n.name)}">Abrir</a></div>`;
  $("#share", ov).onclick = async () => {
    const file = new File([blob], n.name, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== "AbortError") toast(friendly(e), "err"); }
    } else {
      const a = document.createElement("a"); a.href = url; a.download = n.name; a.click();
    }
  };
}

// ---------- envios ----------
function enqueueUpload(dir, file, target) {
  S.uploads.push({ dir, file, target, state: "waiting", sent: 0, total: C.encryptedSize(file.size), ctrl: new AbortController() });
  renderUploads();
  pumpUploads();
}
let pumping = false;
async function pumpUploads() {
  if (pumping) return;
  pumping = true;
  keepAwake(true);
  try {
    for (let u; (u = S.uploads.find((x) => x.state === "waiting"));) {
      u.state = "sending"; renderUploads();
      try {
        const node = await drive.upload(u.dir, u.file, (s, t) => { u.sent = s; u.total = t; renderUploads(true); }, u.ctrl.signal, u.target);
        u.state = "done"; u.name = node.name;
        if (cwd === u.dir) browse();
      } catch (e) {
        u.state = e.name === "AbortError" ? "canceled" : "error";
        u.error = friendly(e);
      }
      renderUploads();
    }
  } finally {
    pumping = false;
    keepAwake(false);
  }
}
function renderUploads(onlyBars) {
  const box = $("#uploads");
  if (!box) return;
  const list = S.uploads.filter((u) => u.state !== "done" || Date.now() - (u.doneAt ||= Date.now()) < 8000);
  if (onlyBars) {
    for (const [i, u] of list.entries()) {
      const bar = box.querySelector(`[data-u="${i}"] .meter i`);
      if (bar) bar.style.width = `${Math.floor((u.sent / u.total) * 100)}%`;
    }
    return;
  }
  if (!list.length) { box.innerHTML = ""; return; }
  box.innerHTML = `<div class="ups"><b>Envios</b> <small class="muted">mantenha esta tela aberta</small>${list.map((u, i) => `
    <div class="up" data-u="${i}"><span>${esc(u.target ? u.target.name + " (nova versão)" : u.file.name)}</span>
      <small>${{ waiting: "na fila", sending: "enviando…", done: "enviado ✓ (aparece no PC quando ele abrir)", error: "erro: " + esc(u.error), canceled: "cancelado" }[u.state]}</small>
      ${u.state === "sending" ? `<div class="meter"><i style="width:${Math.floor((u.sent / u.total) * 100)}%"></i></div><button class="link" data-cancel="${i}">cancelar</button>` : ""}
    </div>`).join("")}</div>`;
  box.onclick = (e) => { const c = e.target.dataset.cancel; if (c != null) list[+c].ctrl.abort(); };
}

// ---------- atualização automática ----------
// O ícone da Tela de Início pode ficar dias com a versão antiga na memória.
// Ao abrir e ao voltar para o app, confere se há versão nova e recarrega.
const VERSION = typeof __VERSION__ !== "undefined" ? __VERSION__ : "dev";
async function checkUpdate() {
  if (VERSION === "dev" || S.uploads.some((u) => u.state === "sending" || u.state === "waiting") || S.downloading) return;
  try {
    const html = await (await fetch(`./?nocache=${Date.now()}`, { cache: "no-store" })).text();
    const m = html.match(/app\.js\?v=([a-z0-9]+)/);
    if (m && m[1] !== VERSION) {
      const key = "td.reloadedFor";
      if (sessionStorage.getItem(key) === m[1]) return;   // evita laço
      sessionStorage.setItem(key, m[1]);
      location.replace(`${location.pathname}?v=${m[1]}`);   // URL nova: não usa o index.html em cache
    }
  } catch { /* sem rede: segue com a versão atual */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkUpdate(); });
checkUpdate();

// ---------- início ----------
window.addEventListener("beforeunload", (e) => {
  if (S.uploads.some((u) => u.state === "sending" || u.state === "waiting")) { e.preventDefault(); e.returnValue = ""; }
});
if (!navigator.standalone && /iPhone|iPad/.test(navigator.userAgent) && !LS.get("hintShown")) {
  LS.set("hintShown", true);
  setTimeout(() => toast("Dica: toque em Compartilhar → “Adicionar à Tela de Início” para ter o ícone do app."), 1500);
}
start();
