/* Conector do WhatsApp do Consultório Psi
   Roda no computador da psicóloga. Liga o WhatsApp dela (QR Code, igual ao WhatsApp Web) e envia,
   no horário certo, as mensagens que o app do Consultório deixou programadas (lembretes, confirmações,
   retornos, aniversários). Tudo fica neste computador: a sessão do WhatsApp e a fila de mensagens.
   Só aceita pedidos do site do Consultório (confere a origem) e só escuta no próprio computador (127.0.0.1). */
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers, normalizeMessageContent, isJidGroup, downloadMediaMessage, BufferJSON } from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

(async () => {
const VERSAO = '1.3.0';
const PORTA = 47123;
const DEV = process.argv.includes('--dev');
const MAC = process.platform === 'darwin';
const DIR = process.env.CONECTOR_DIR || (MAC ? path.join(os.homedir(), 'Library', 'Application Support', 'ConsultorioPsiConector') : path.join(process.env.LOCALAPPDATA || os.homedir(), 'ConsultorioPsiConector'));
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', 'br.com.consultoriopsi.conector.plist'); // Mac: liga sozinho (o instalar-mac.sh cria)
const AUTH = path.join(DIR, 'sessao');
const FILA = path.join(DIR, 'fila.json');
const LOG = path.join(DIR, 'registro.txt');
const MIDIA = path.join(DIR, 'midia');
const ORIGENS = ['https://consultoriopsi-1gc.pages.dev'];
const LIMITE_DIA = 60;            // no máximo 60 mensagens por dia
const JANELA = [8 * 60, 20 * 60 + 30]; // só envia entre 8h00 e 20h30
const INTERVALO = [25, 60];       // espera de 25 a 60 segundos entre uma mensagem e outra

fs.mkdirSync(DIR, { recursive: true });
const log = (...a) => { const l = `[${new Date().toLocaleString('pt-BR')}] ${a.join(' ')}\n`; try { fs.appendFileSync(LOG, l); if (fs.statSync(LOG).size > 2e6) fs.writeFileSync(LOG, l) } catch (e) {} if (DEV) process.stdout.write(l) };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hojeISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` };

/* ---------- instalação (primeira vez que a pessoa abre o programa baixado) ---------- */
const EXE = process.execPath, EH_PROGRAMA = /\.exe$/i.test(EXE) && !/\\node\.exe$/i.test(EXE);
const INSTALADO = path.join(DIR, 'Conector.exe');
const STARTUP = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Conector Consultorio Psi.vbs');
function vbs(alvo) { return `Set s = CreateObject("WScript.Shell")\r\ns.Run """${alvo}""", 0, False\r\n` }
async function ligadoJa() { try { const r = await fetch(`http://127.0.0.1:${PORTA}/ping`); return r.ok } catch (e) { return false } }
if (process.argv.includes('--desinstalar')) {
  try { fs.unlinkSync(MAC ? PLIST : STARTUP) } catch (e) {}
  console.log('\n  Conector removido da inicializacao do Windows.\n  Para apagar de vez, apague a pasta:\n  ' + DIR + '\n'); await sleep(8000); process.exit(0);
}
if (EH_PROGRAMA && path.resolve(EXE).toLowerCase() !== path.resolve(INSTALADO).toLowerCase()) {
  console.log('\n  ==========================================');
  console.log('   Conector do WhatsApp - Consultorio Psi');
  console.log('  ==========================================\n');
  console.log('  Instalando...');
  try {
    if (await ligadoJa()) { try { await fetch(`http://127.0.0.1:${PORTA}/parar`, { method: 'POST', headers: { 'x-local': '1' } }) } catch (e) {} await sleep(1500) }
    fs.copyFileSync(EXE, INSTALADO);
    fs.writeFileSync(STARTUP, vbs(INSTALADO));
    spawn('wscript.exe', [STARTUP], { detached: true, stdio: 'ignore' }).unref();
    console.log('\n  PRONTO! O Conector esta ligado e vai ligar sozinho');
    console.log('  sempre que o computador for ligado.\n');
    console.log('  Agora volte para o app do Consultorio, na aba Mensagens,');
    console.log('  e leia o QR Code com o WhatsApp do seu celular.\n');
    console.log('  (Esta janela fecha sozinha.)');
  } catch (e) { console.log('\n  Nao foi possivel instalar: ' + e.message + '\n  Feche o Conector antigo e tente de novo.') }
  await sleep(15000); process.exit(0);
}

/* ---------- fila de mensagens (fica neste computador) ---------- */
let F = { itens: {}, enviados: {}, feitos: [], dia: { d: '', n: 0 }, pac: [], chats: {} };
try { F = { ...F, ...JSON.parse(fs.readFileSync(FILA, 'utf8')) } } catch (e) {}
const grava = () => { try { fs.writeFileSync(FILA + '.tmp', JSON.stringify(F)); fs.renameSync(FILA + '.tmp', FILA) } catch (e) { log('erro ao gravar fila', e.message) } };
let gravaT = null; const gravaDepois = () => { clearTimeout(gravaT); gravaT = setTimeout(grava, 1500) };
function limpaVelhos() { const lim = Date.now() - 40 * 864e5; for (const [id, em] of Object.entries(F.enviados)) if (Date.parse(em) < lim) delete F.enviados[id]; F.feitos = F.feitos.slice(-300) }

/* ---------- conversas ----------
   Guarda as conversas individuais (sem grupos) só neste computador, como o WhatsApp do computador faz.
   O app só consegue ver e responder as conversas com números do cadastro de pacientes (o app manda a lista).
   Ao conectar pelo QR Code, o WhatsApp manda as conversas recentes (histórico). */
const LIM_MSGS = 60, LIM_CHATS = 800;
const lidPn = {};
const chave = n => { n = String(n || '').replace(/\D/g, ''); return n.length >= 10 ? n.slice(2, 4) + n.slice(-8) : '' }; // DDD + 8 últimos (resolve o 9º dígito)
const ehPaciente = n => { const k = chave(n.startsWith('55') ? n : '55' + n); return k && F.pac.includes(k) };
function midiaDe(m) { const c = normalizeMessageContent(m.message); if (!c) return null;
  if (c.imageMessage) return ['imagem', c.imageMessage.mimetype || 'image/jpeg']; if (c.stickerMessage) return ['imagem', c.stickerMessage.mimetype || 'image/webp'];
  if (c.audioMessage) return ['audio', c.audioMessage.mimetype || 'audio/ogg']; if (c.videoMessage) return ['video', c.videoMessage.mimetype || 'video/mp4'];
  if (c.documentMessage) return ['documento', c.documentMessage.mimetype || 'application/octet-stream', c.documentMessage.fileName || 'documento']; return null }
function textoDe(m) { const c = normalizeMessageContent(m.message); if (!c) return null;
  if (c.conversation) return c.conversation; if (c.extendedTextMessage?.text) return c.extendedTextMessage.text;
  if (c.imageMessage) return '📷 Foto' + (c.imageMessage.caption ? ': ' + c.imageMessage.caption : ''); if (c.videoMessage) return '🎬 Vídeo' + (c.videoMessage.caption ? ': ' + c.videoMessage.caption : '');
  if (c.audioMessage) return '🎤 Áudio'; if (c.documentMessage) return '📄 Documento' + (c.documentMessage.fileName ? ': ' + c.documentMessage.fileName : ''); if (c.stickerMessage) return 'Figurinha';
  if (c.locationMessage) return '📍 Localização'; if (c.contactMessage) return '👤 Contato'; if (c.buttonsResponseMessage) return c.buttonsResponseMessage.selectedDisplayText || null; if (c.listResponseMessage) return c.listResponseMessage.title || null;
  return null }
async function numeroDe(key) { const j = key.remoteJid || ''; if (!j || isJidGroup(j) || j.endsWith('@broadcast') || j.endsWith('@newsletter')) return null;
  let pn = j.endsWith('@s.whatsapp.net') ? j : (key.remoteJidAlt && key.remoteJidAlt.endsWith('@s.whatsapp.net') ? key.remoteJidAlt : null);
  if (!pn && j.endsWith('@lid')) { pn = lidPn[j] || null; if (!pn) { try { pn = await sock.signalRepository?.lidMapping?.getPNForLID(j) } catch (e) {} } }
  return pn ? pn.split('@')[0].split(':')[0] : null }
function guardaMsg(n, de, txt, em, key, nome, o = {}) { const k = chave(n); if (!k) return; const c = F.chats[k] ??= { ph: n, nome: '', msgs: [], nl: 0, ult: 0 };
  if (key?.id && c.msgs.some(x => x.id === key.id)) return;
  c.ph = n; if (nome && de === 'ele') c.nome = nome;
  const x = { id: key?.id || 'e' + Date.now(), de, txt: String(txt).slice(0, 4000), em, k: key ? { remoteJid: key.remoteJid, id: key.id, fromMe: !!key.fromMe } : null };
  if (o.midia) { x.m = o.midia[0]; x.mt = o.midia[1]; if (o.midia[2]) x.fn = o.midia[2]; if (o.raw) x.raw = JSON.stringify(o.raw, BufferJSON.replacer) }
  c.msgs.push(x);
  if (c.msgs.length > 1 && c.msgs[c.msgs.length - 2].em > em) c.msgs.sort((a, b) => a.em - b.em);
  c.msgs = c.msgs.slice(-LIM_MSGS); c.ult = Math.max(c.ult || 0, em);
  if (!o.historico) { if (de === 'ele') c.nl++; else c.nl = 0 }
  const ks = Object.keys(F.chats); if (ks.length > LIM_CHATS) ks.sort((a, b) => F.chats[a].ult - F.chats[b].ult).slice(0, ks.length - LIM_CHATS).forEach(x => delete F.chats[x]);
  gravaDepois() }
async function registra(m, historico) {
  if (!m.message || m.key?.remoteJid === 'status@broadcast') return; const txt = textoDe(m); if (!txt) return;
  const n = await numeroDe(m.key); if (!n) return;
  const em = (Number(m.messageTimestamp?.low ?? m.messageTimestamp) || Date.now() / 1000) * 1000, md = midiaDe(m);
  guardaMsg(n, m.key.fromMe ? 'eu' : 'ele', txt, em, m.key, m.pushName, { historico, midia: md, raw: md ? { key: m.key, message: m.message } : null }) }
async function recebe({ messages, type }) { for (const m of messages || []) { try { await registra(m, type !== 'notify') } catch (e) { log('erro ao ler mensagem', e.message) } } }
async function historico({ chats, messages, lidPnMappings }) {
  for (const x of lidPnMappings || []) if (x?.lid && x?.pn) lidPn[x.lid] = x.pn.includes('@') ? x.pn : x.pn + '@s.whatsapp.net';
  let n = 0; for (const m of messages || []) { try { await registra(m, true); n++ } catch (e) {} }
  for (const c of chats || []) { try { if (!c.unreadCount || c.unreadCount < 1) continue; const ph = await numeroDe({ remoteJid: c.id }); const ch = ph && F.chats[chave(ph)]; if (ch) ch.nl = Math.min(c.unreadCount, ch.msgs.filter(m => m.de === 'ele').length) } catch (e) {} }
  if (n) log('histórico recebido:', n, 'mensagens'); gravaDepois() }

/* ---------- WhatsApp ---------- */
let sock = null, estado = 'iniciando', qr = null, eu = null, tentativas = 0;
async function ligar() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH);
  let version; try { version = (await fetchLatestBaileysVersion()).version } catch (e) {}
  sock = makeWASocket({ auth: state, version, browser: Browsers.windows('Consultorio Psi'), logger: pino({ level: 'silent' }), markOnlineOnConnect: false, syncFullHistory: true });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', u => recebe(u));
  sock.ev.on('messaging-history.set', h => historico(h).catch(e => log('erro no histórico', e.message)));
  sock.ev.on('connection.update', async u => {
    if (u.qr) { estado = 'qr'; qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 300 }) }
    if (u.connection === 'open') { estado = 'conectado'; qr = null; tentativas = 0; eu = { numero: (sock.user?.id || '').split(':')[0].split('@')[0], nome: sock.user?.name || '' }; log('WhatsApp conectado', eu.numero) }
    if (u.connection === 'close') {
      const cod = u.lastDisconnect?.error?.output?.statusCode;
      if (cod === DisconnectReason.loggedOut) { log('WhatsApp desconectado pelo celular'); estado = 'desconectado'; eu = null; try { fs.rmSync(AUTH, { recursive: true, force: true }) } catch (e) {} }
      else { estado = 'conectando'; log('conexão caiu, código', cod) }
      tentativas++; setTimeout(() => ligar().catch(e => log('erro ao ligar', e.message)), Math.min(60000, 2000 * tentativas));
    }
  });
}

/* ---------- envio, com calma: um por vez, com intervalo e limite por dia ---------- */
let ocupado = false, proximoEm = 0;
const dentroDaJanela = () => { const d = new Date(), m = d.getHours() * 60 + d.getMinutes(); return m >= JANELA[0] && m <= JANELA[1] };
async function envia(ph, txt) {
  const [r] = await sock.onWhatsApp(ph);
  if (!r?.exists) throw Object.assign(new Error('Este número não tem WhatsApp'), { codigo: 'sem_whatsapp' });
  const jid = r.jid;
  try { await sock.sendPresenceUpdate('composing', jid); await sleep(1500 + Math.random() * 2500); await sock.sendPresenceUpdate('paused', jid) } catch (e) {}
  const r2 = await sock.sendMessage(jid, { text: txt });
  if (ehPaciente(ph)) guardaMsg(ph, 'eu', txt, Date.now(), r2?.key, null);
  return jid;
}
async function ciclo() {
  if (ocupado || estado !== 'conectado' || Date.now() < proximoEm || !dentroDaJanela()) return;
  const hoje = hojeISO(); if (F.dia.d !== hoje) F.dia = { d: hoje, n: 0 };
  if (F.dia.n >= LIMITE_DIA) return;
  const agora = Date.now();
  const m = Object.values(F.itens).filter(x => !F.enviados[x.id] && Date.parse(x.quando) <= agora && Date.parse(x.quando) > agora - 3 * 864e5).sort((a, b) => Date.parse(a.quando) - Date.parse(b.quando))[0];
  if (!m) return;
  ocupado = true;
  try { await envia(m.ph, m.txt); F.enviados[m.id] = new Date().toISOString(); F.dia.n++; F.feitos.push({ ...m, ok: true, em: F.enviados[m.id] }); log('enviada', m.tipo, 'para', m.ph.slice(0, 4) + '…' + m.ph.slice(-2)) }
  catch (e) { F.enviados[m.id] = new Date().toISOString(); F.feitos.push({ ...m, ok: false, erro: e.codigo || 'falha', msgErro: e.message, em: F.enviados[m.id] }); log('falhou', m.tipo, e.message) }
  delete F.itens[m.id]; limpaVelhos(); grava();
  proximoEm = Date.now() + (INTERVALO[0] + Math.random() * (INTERVALO[1] - INTERVALO[0])) * 1000;
  ocupado = false;
}
setInterval(() => ciclo().catch(e => { ocupado = false; log('erro no ciclo', e.message) }), 5000);

/* ---------- conversa com o app (só no próprio computador, só do site do Consultório) ---------- */
function origemOk(o) { if (!o) return false; if (ORIGENS.includes(o)) return true; if (DEV && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return true; return false }
function corpo(req) { return new Promise((ok, erro) => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) { erro(new Error('grande demais')); req.destroy() } }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}) } catch (e) { erro(e) } }) }) }
const ph = s => String(s || '').replace(/\D/g, '');
const srv = http.createServer(async (req, res) => {
  const o = req.headers.origin, url = new URL(req.url, 'http://x');
  const cab = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origemOk(o)) Object.assign(cab, { 'Access-Control-Allow-Origin': o, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' });
  const manda = (st, d) => { res.writeHead(st, cab); res.end(JSON.stringify(d)) };
  if (url.pathname === '/ping' && !o) return manda(200, { ok: true, versao: VERSAO });
  if (url.pathname === '/parar' && req.method === 'POST' && !o && req.headers['x-local'] === '1') { manda(200, { ok: true }); setTimeout(() => process.exit(0), 300); return }
  if (!origemOk(o)) return manda(403, { erro: 'origem_nao_permitida' });
  if (req.method === 'OPTIONS') { res.writeHead(204, cab); return res.end() }
  try {
    if (url.pathname === '/status' && req.method === 'GET') {
      const hoje = hojeISO();
      return manda(200, { versao: VERSAO, estado, qr, numero: eu?.numero || null, nome: eu?.nome || null, pendentes: Object.keys(F.itens).length, enviadosHoje: F.dia.d === hoje ? F.dia.n : 0, naoLidas: Object.values(F.chats).reduce((s, c) => s + (c.nl || 0), 0), limiteDia: LIMITE_DIA, janela: '8h às 20h30', feitos: F.feitos.length });
    }
    if (url.pathname === '/agenda' && req.method === 'POST') {
      const b = await corpo(req), l = Array.isArray(b.itens) ? b.itens.slice(0, 500) : [];
      const novos = {};
      for (const x of l) {
        const id = String(x.id || '').slice(0, 120), n = ph(x.ph), txt = String(x.txt || '').slice(0, 2000);
        if (!id || n.length < 10 || n.length > 15 || !txt || isNaN(Date.parse(x.quando)) || F.enviados[id]) continue;
        novos[id] = { id, k: String(x.k || '').slice(0, 80), tipo: String(x.tipo || '').slice(0, 20), pid: String(x.pid || '').slice(0, 60), aid: x.aid ? String(x.aid).slice(0, 60) : null, ph: n, txt, quando: new Date(x.quando).toISOString() };
      }
      if (Array.isArray(b.pacientes)) F.pac = [...new Set(b.pacientes.map(chave).filter(Boolean))].slice(0, 5000);
      F.itens = novos; grava();
      return manda(200, { ok: true, programadas: Object.keys(novos).length });
    }
    if (url.pathname === '/conversas' && req.method === 'GET') {
      return manda(200, { conversas: Object.values(F.chats).filter(c => c.msgs.length && ehPaciente(c.ph)).sort((a, b) => b.ult - a.ult).slice(0, 200).map(c => ({ ph: c.ph, nome: c.nome, nl: c.nl, ult: c.ult, ultima: c.msgs[c.msgs.length - 1] && { de: c.msgs[c.msgs.length - 1].de, txt: c.msgs[c.msgs.length - 1].txt.slice(0, 140) } })) });
    }
    if (url.pathname === '/conversa' && req.method === 'GET') {
      const c = F.chats[chave(url.searchParams.get('ph'))];
      return manda(200, { ph: c?.ph || null, nome: c?.nome || '', msgs: (c?.msgs || []).map(m => ({ id: m.id, de: m.de, txt: m.txt, em: m.em, m: m.m || null, fn: m.fn || null })) });
    }
    if (url.pathname === '/midia' && req.method === 'GET') {
      const n = url.searchParams.get('ph'), id = String(url.searchParams.get('id') || ''), c = F.chats[chave(n)];
      if (!c || !ehPaciente(c.ph)) return manda(403, { erro: 'nao_e_paciente' });
      const m = c.msgs.find(x => x.id === id && x.raw); if (!m) return manda(404, { erro: 'sem_midia' });
      const arq = path.join(MIDIA, id.replace(/[^\w-]/g, '_'));
      let buf = null; try { buf = fs.readFileSync(arq) } catch (e) {}
      if (!buf) { if (estado !== 'conectado') return manda(409, { erro: 'nao_conectado' });
        buf = await downloadMediaMessage(JSON.parse(m.raw, BufferJSON.reviver), 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
        try { fs.mkdirSync(MIDIA, { recursive: true }); fs.writeFileSync(arq, buf) } catch (e) {} }
      res.writeHead(200, { ...cab, 'Content-Type': m.mt || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400' }); return res.end(buf);
    }
    if (url.pathname === '/lidas' && req.method === 'POST') {
      const b = await corpo(req), c = F.chats[chave(b.ph)];
      if (c && c.nl) { const keys = c.msgs.filter(m => m.de === 'ele' && m.k).slice(-c.nl).map(m => m.k); c.nl = 0; grava(); if (estado === 'conectado' && keys.length) { try { await sock.readMessages(keys) } catch (e) {} } }
      return manda(200, { ok: true });
    }
    if (url.pathname === '/responder' && req.method === 'POST') {
      if (estado !== 'conectado') return manda(409, { erro: 'nao_conectado' });
      const b = await corpo(req), n = ph(b.ph), txt = String(b.txt || '').trim().slice(0, 4000);
      if (n.length < 10 || !txt) return manda(400, { erro: 'dados_invalidos' });
      if (!ehPaciente(n)) return manda(403, { erro: 'nao_e_paciente' });
      await envia(n, txt); const c = F.chats[chave(n)]; if (c) c.nl = 0; grava();
      return manda(200, { ok: true });
    }
    if (url.pathname === '/feitos' && req.method === 'GET') return manda(200, { feitos: F.feitos });
    if (url.pathname === '/confirmar' && req.method === 'POST') { const b = await corpo(req), ids = new Set(b.ids || []); F.feitos = F.feitos.filter(x => !ids.has(x.id)); grava(); return manda(200, { ok: true }) }
    if (url.pathname === '/teste' && req.method === 'POST') {
      if (estado !== 'conectado') return manda(409, { erro: 'nao_conectado' });
      const b = await corpo(req), n = ph(b.ph);
      if (n.length < 10) return manda(400, { erro: 'numero_invalido' });
      await envia(n, String(b.txt || 'Teste do Conector do Consultório Psi ✅').slice(0, 500));
      return manda(200, { ok: true });
    }
    if (url.pathname === '/sair' && req.method === 'POST') {
      try { await sock?.logout() } catch (e) {}
      try { fs.rmSync(AUTH, { recursive: true, force: true }) } catch (e) {}
      F.itens = {}; F.chats = {}; grava(); try { fs.rmSync(MIDIA, { recursive: true, force: true }) } catch (e) {} estado = 'desconectado'; eu = null; qr = null;
      setTimeout(() => ligar().catch(e => log('erro ao ligar', e.message)), 1500);
      return manda(200, { ok: true });
    }
    if (url.pathname === '/desinstalar' && req.method === 'POST') {
      try { await sock?.logout() } catch (e) {}
      try { fs.unlinkSync(MAC ? PLIST : STARTUP) } catch (e) {}
      try { fs.rmSync(AUTH, { recursive: true, force: true }); fs.rmSync(FILA, { force: true }); fs.rmSync(MIDIA, { recursive: true, force: true }) } catch (e) {}
      manda(200, { ok: true }); log('conector removido pelo app');
      setTimeout(() => { if (MAC && !process.env.CONECTOR_DIR) { try { fs.rmSync(DIR, { recursive: true, force: true }) } catch (e) {} } process.exit(0) }, 500); return;
    }
    manda(404, { erro: 'nao_encontrado' });
  } catch (e) { log('erro', url.pathname, e.message); manda(500, { erro: 'falha', msg: e.message }) }
});
srv.on('error', e => { if (e.code === 'EADDRINUSE') { log('já existe um Conector ligado'); process.exit(0) } log('erro no servidor', e.message) });
srv.listen(PORTA, '127.0.0.1', () => { log(`Conector ${VERSAO} ligado na porta ${PORTA}`); ligar().catch(e => log('erro ao ligar', e.message)) });
})().catch(e => { console.error(e); process.exit(1) });
