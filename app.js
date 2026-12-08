// app.js — 日记AI游戏 · 独立网页版
// 程序算数，模型只写字。无 build，无后端，纯静态。
import { PRESETS, presetById, SLOT_LABELS} from './engine/presets.js';
import {
initialState, settleTurn, step7Math, advanceToNextEntry, buildPendingNext, applyEndingCreative,
classifyX, manualEligible, fmtDateCN, stripRepeatedLead, SLOT_TIME,
} from './engine/diary-core.js';
import {
buildSystemPrompt, stateBlock, firstTurnBrief, normalTurnBrief, slotLockTurnBrief, endingBrief,
parseModelJson, validateTurnGen, validateEndingGen, offlineDraft,
} from './engine/diary-prompt.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const SAVE_KEY = 'diary_web_sim_save_v1';
const API_KEY = 'diary_web_sim_api_v1';
const ENGINE_URL = './engine/engine-3.2.56.md';

const API_DEFAULTS = { provider: 'custom', baseUrl: '', model: '', apiKey: '', apiStyle: 'chat', temperature: 1.0, topP: null, contextMessages: null, thinking: 'auto', reasoningBudget: null, maxTokens: null, streaming: true };
const ui = {
state: null, mode: 'offline', engineText: '', busy: false,
api: loadApiCfg(), lastTurnGen: null,
userPresets: loadUserPresets(), presetEditing: null, presetConfirmOverwrite: null, presetConfirmDelete: null,
live: null, liveTimer: null,
};
function loadApiCfg() {
  try { const raw = localStorage.getItem(API_KEY); if (raw) { const saved = JSON.parse(raw); const thinking = saved.thinking === 'on' ? 'high' : saved.thinking === 'default' ? 'auto' : saved.thinking; return { ...API_DEFAULTS, ...saved, thinking: ['off', 'auto', 'low', 'medium', 'high', 'custom'].includes(thinking) ? thinking : 'auto' }; } } catch {}
  return { ...API_DEFAULTS };
}
const PRESET_KEY = 'diary_web_sim_presets_v1';
const USER_PRESET_LIMIT = 5;
function loadUserPresets() {
  try { const raw = localStorage.getItem(PRESET_KEY); if (raw) { const d = JSON.parse(raw); if (Array.isArray(d.items)) return d.items.slice(0, USER_PRESET_LIMIT); } } catch {}
  return [];
}
function saveUserPresets(items) { try { localStorage.setItem(PRESET_KEY, JSON.stringify({ items })); } catch {} }
function saveApiCfg() { localStorage.setItem(API_KEY, JSON.stringify(ui.api));}
function persist() {
if (!ui.state) return;
try { localStorage.setItem(SAVE_KEY, JSON.stringify({ v: 1, savedAt: Date.now(), mode: ui.mode, state: ui.state, api: {...ui.api, apiKey: ui.api.apiKey}})); refreshResume();} catch {}
}
function clearSave() { localStorage.removeItem(SAVE_KEY); ui.state = null; refreshResume(); showView('setup');}
function loadSave() {
try { const raw = localStorage.getItem(SAVE_KEY); return raw? JSON.parse(raw): null;} catch { return null;}
}
function refreshResume() {
const data = loadSave(); const banner = $('#resumeBanner');
if (!data?.state) { banner.hidden = true; return;}
const s = data.state;
$('#resumeSummary').textContent = `${s.config.title}｜第${s.entryNo}篇 ${fmtDateCN(s.dateISO, s.weekday)} · 第${s.turn}回合｜Tier ${s.tier}｜反应 ${s.reaction} 抗拒 ${s.resistance} 承受 ${s.endurance}`;
banner.hidden = false;
}

// ---------- API 直连（浏览器 → 模型商，Key 只发给用户选的那个 endpoint） ----------
// ---------- API 直连（浏览器 → 模型商，Key 只发给用户选的那个 endpoint） ----------
// 发法照空间 server/src/external.ts：temperature 恒发；top_p / max_tokens（responses 里叫 max_output_tokens）留空就不发；
// thinking 开关恒发（关 = disabled），低/中/高再发 reasoning_effort，自定档发 reasoning.max_tokens 预算。
function thinkingParams() {
const t = ui.api.thinking;
const budget = (t === 'custom' && ui.api.reasoningBudget != null) ? ui.api.reasoningBudget : null;
return {
param: { type: t === 'off' ? 'disabled' : 'enabled', ...(budget != null ? { budget_tokens: budget } : {}) },
effort: (t === 'low' || t === 'medium' || t === 'high') ? t : null,
budget,
};
}
class ProviderError extends Error {}
class StreamFallback extends Error {}
// Failed to fetch 是浏览器连不上 / 被 CORS 拦，HTTP 状态码根本没回来。
// 用 no-cors 探一下分个类：探得通 = 接口不允许网页直连（换服务商）；探不通 = 网络/DNS 被拦或地址打错。
async function fetchWithDiag(url, init) {
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), 600000);
try { return await fetch(url, { ...init, signal: ctrl.signal }); }
catch (e) {
if (e && e.name === 'AbortError') throw new Error('连不上模型接口：600 秒没回音。接口地址或 Key 可能不对（Agent Plan 的 Key 只认 /api/plan/v3，普通按量 Key 只认 /api/v3），或者网络被拦了。推理模型单次生成可能要几分钟，超时也可能是模型还在想。');
if (!(e instanceof TypeError)) throw e;
let diag;
try {
await fetch(url, { method: 'GET', mode: 'no-cors' });
diag = url.includes('/plan')
? '地址和 Key 得配套：/api/plan/v3 是 Agent Plan 专用的，得配 Agent Plan 的专属 Key（ark- 开头）；普通按量 Key 走 /api/v3。配套错了就 401。'
: '浏览器能连通这个地址，但真正的错误被跨域策略盖住了。先检查地址和 Key 是否配套（Agent Plan 的 Key 只认 /api/plan/v3，普通按量 Key 只认 /api/v3），再确认 Key 有效且有这个模型的权限；AMD 的接口本身不支持网页直连。';
}
catch { diag = '浏览器连不上这个地址：检查 baseUrl 有没有打错，网络能不能打开这个接口。'; }
throw new TypeError(`连不上模型接口（${e.message}）。${diag}`);
}
finally { clearTimeout(timer); }
}
// 响应体也要设上限：fetch 在收到响应头时就返回，身体读多久原来是不设防的——
// 慢模型会让 res.text() 一直挂着，既不报错也不出字。
async function readTextWithTimeout(res) {
let timer;
try {
return await Promise.race([res.text(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('连不上模型接口：600 秒没读完响应。推理模型单次生成可能要几分钟，超时也可能是模型还在想；也可能是这个接口的响应浏览器读不到。')), 600000); })]);
} finally { clearTimeout(timer); }
}
async function postJson(url, body, headers) {
const res = await fetchWithDiag(url, { method: 'POST', headers, body: JSON.stringify(body) });
const text = await readTextWithTimeout(res);
if (!res.ok) {
let detail = text.slice(0, 200);
try { const j = JSON.parse(text); detail = j.error?.message ?? j.message ?? detail; } catch {}
throw new Error(`模型接口 ${res.status}：${detail}`);
}
return JSON.parse(text);
}
async function readSseEvents(res, onEvent) {
const reader = res.body?.getReader();
if (!reader) throw new StreamFallback();
const decoder = new TextDecoder();
let buffer = '';
let event = '';
let data = '';
const flush = () => {
if (!data.trim()) return;
try { onEvent({ event, data }); } catch (e) { if (e instanceof SyntaxError) throw new StreamFallback(); throw e; }
event = ''; data = '';
};
while (true) {
const { done, value } = await reader.read();
if (done) break;
buffer += decoder.decode(value, { stream: true });
let nl = buffer.indexOf('\n');
while (nl !== -1) {
const line = buffer.slice(0, nl).replace(/\r$/, '');
buffer = buffer.slice(nl + 1);
if (!line) flush();
else if (line.startsWith('event:')) event = line.slice(6).trim();
else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trim();
nl = buffer.indexOf('\n');
}
}
flush();
}
async function streamChat(url, body, headers, sink) {
const res = await fetchWithDiag(url, { method: 'POST', headers, body: JSON.stringify(body) });
if (!res.ok) throw new StreamFallback();
let text = '', reasoning = '', finishReason = null;
await readSseEvents(res, ev => {
if (ev.data.trim() === '[DONE]') return;
const data = JSON.parse(ev.data);
const choice = data.choices?.[0];
if (choice?.finish_reason) finishReason = choice.finish_reason;
const delta = choice?.delta ?? {};
if (delta.reasoning_content) { reasoning += delta.reasoning_content; sink?.onReasoning?.(delta.reasoning_content); }
else if (delta.reasoning) { reasoning += delta.reasoning; sink?.onReasoning?.(delta.reasoning); }
if (delta.content) { text += delta.content; sink?.onWriting?.(); }
});
return { text, reasoning, finishReason };
}
async function streamResponses(url, body, headers, sink) {
const res = await fetchWithDiag(url, { method: 'POST', headers, body: JSON.stringify(body) });
if (!res.ok) throw new StreamFallback();
let text = '', reasoning = '', status = null, incompleteReason = null;
await readSseEvents(res, ev => {
if (ev.data.trim() === '[DONE]') return;
const j = JSON.parse(ev.data);
const t = j.type ?? ev.event;
if (t === 'response.reasoning_summary_text.delta' || t === 'response.reasoning_text.delta') {
const d = typeof j.delta === 'string' ? j.delta : '';
reasoning += d; if (d) sink?.onReasoning?.(d);
} else if (t === 'response.output_text.delta') {
const d = typeof j.delta === 'string' ? j.delta : '';
text += d; if (d) sink?.onWriting?.();
} else if (t === 'response.completed' || t === 'response.incomplete' || t === 'response.failed' || t === 'response.error') {
const r = j.response ?? {};
status = r.status ?? null;
incompleteReason = r.incomplete_details?.reason ?? null;
if (status === 'failed' || t === 'response.failed' || t === 'response.error') throw new ProviderError(r.error?.message ?? j.error?.message ?? 'responses 接口返回失败');
}
});
return { text, reasoning, status, incompleteReason };
}
function extractResponsesText(data) {
let text = '';
for (const item of data.output ?? []) for (const c of item.content ?? []) if (c.type === 'output_text') text += c.text || '';
if (!text && typeof data.output_text === 'string') text = data.output_text;
return text;
}
function extractReasoning(data, style) {
if (style === 'responses') {
const parts = [];
for (const item of data.output ?? data.response?.output ?? []) {
if (item.type === 'reasoning') for (const s of item.summary ?? []) parts.push(typeof s === 'string' ? s : s?.text ?? '');
else if (item.type === 'message') for (const c of item.content ?? []) if (c.type === 'output_text' && c.annotations?.length) for (const a of c.annotations) if (a.type === 'reasoning') parts.push(a.text ?? '');
}
return parts.filter(Boolean).join('\n');
}
const m = data.choices?.[0]?.message ?? {};
return typeof m.reasoning_content === 'string' ? m.reasoning_content : typeof m.reasoning === 'string' ? m.reasoning : '';
}
function assertNotTruncated(data, style, rawText) {
if (style === 'responses') {
if (data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens') throw new Error('本次生成被最大 Token 数截断：正文没写完、结算也没出结果。把「最大 Token 数」改大，或者把「思考强度」调低，再试一次。');
if (!rawText.trim()) throw new Error('responses 接口没有返回正文。');
return;
}
const choice = data.choices?.[0];
if (choice?.finish_reason === 'length') throw new Error('本次生成被最大 Token 数截断：正文没写完、结算也没出结果。把「最大 Token 数」改大，或者把「思考强度」调低，再试一次。');
}
async function callModel(brief, kind, onProgress) {
const cfg = ui.api;
if (!cfg.baseUrl || !cfg.model) throw new Error('先在「模型设置」里填 baseUrl 和模型名（Key 在设置里填，只存本地）。');
onProgress?.onReset?.();
const base = cfg.baseUrl.replace(/\/+$/, '');
const system = buildSystemPrompt(ui.engineText, ui.state.config);
const messages = [{ role: 'system', content: system }, { role: 'user', content: brief }];
const { param: thinkingParam, effort, budget } = thinkingParams();
const headers = { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) };
const t0 = Date.now();
const streamWanted = cfg.streaming && onProgress !== undefined;
const chatBody = (stream, useJson, minimal) => minimal ? { model: cfg.model, messages, stream: false } : ({
model: cfg.model, messages, temperature: cfg.temperature ?? 1.0,
...(cfg.topP != null ? { top_p: cfg.topP } : {}),
...(cfg.maxTokens != null ? { max_tokens: cfg.maxTokens } : {}),
thinking: thinkingParam,
...(effort ? { reasoning_effort: effort } : {}),
...(budget != null ? { reasoning: { max_tokens: budget } } : {}),
...(useJson ? { response_format: { type: 'json_object' } } : {}),
stream,
...(stream ? { stream_options: { include_usage: true } } : {}),
});
const responsesBody = (stream, minimal) => minimal ? { model: cfg.model, input: messages } : ({
model: cfg.model, input: messages, temperature: cfg.temperature ?? 1.0,
...(cfg.topP != null ? { top_p: cfg.topP } : {}),
...(cfg.maxTokens != null ? { max_output_tokens: cfg.maxTokens } : {}),
thinking: thinkingParam,
...(effort ? { reasoning: { effort } } : budget != null ? { reasoning: { max_tokens: budget } } : {}),
text: { format: { type: 'json_object' } },
...(stream ? { stream: true } : {}),
});
async function postChat(useJson, minimal) {
try { return await postJson(`${base}/chat/completions`, chatBody(false, useJson, minimal), headers); }
catch (e) { if (useJson && String(e.message).includes('400')) return await postJson(`${base}/chat/completions`, chatBody(false, false, minimal), headers); throw e; }
}
const extractChatText = (data) => { const m = data.choices?.[0]?.message ?? {}; return typeof m.content === 'string' ? m.content : ''; };
// 完整请求体被拒时（Failed to fetch 会把真实原因盖住），用最小请求体重试一次：
// 只发模型 + 消息，不带温度/思考/JSON 格式/Token 上限。重试成功说明是附加字段不被接口接受；
// 重试也失败，说明这个接口的响应浏览器根本读不到。
async function attempt(minimal) {
let rawText = '', reasoning = '', fellBack = false;
const streamWantedHere = streamWanted && !minimal;
if (cfg.apiStyle === 'responses') {
const url = `${base}/responses`;
if (streamWantedHere) {
try {
const s = await streamResponses(url, responsesBody(true, minimal), headers, onProgress);
rawText = s.text; reasoning = s.reasoning;
assertNotTruncated({ status: s.status, incomplete_details: { reason: s.incompleteReason } }, 'responses', rawText);
} catch (e) {
if (e instanceof StreamFallback) {
fellBack = true;
const data = await postJson(url, responsesBody(false, minimal), headers);
rawText = extractResponsesText(data); reasoning = extractReasoning(data, 'responses'); assertNotTruncated(data, 'responses', rawText);
} else throw e;
}
} else {
const data = await postJson(url, responsesBody(false, minimal), headers);
rawText = extractResponsesText(data); reasoning = extractReasoning(data, 'responses'); assertNotTruncated(data, 'responses', rawText);
}
} else {
const url = `${base}/chat/completions`;
if (streamWantedHere) {
try {
const s = await streamChat(url, chatBody(true, true, minimal), headers, onProgress);
rawText = s.text; reasoning = s.reasoning;
assertNotTruncated({ choices: [{ finish_reason: s.finishReason }] }, 'chat', rawText);
} catch (e) {
if (e instanceof StreamFallback) {
fellBack = true;
const data = await postChat(true, minimal);
rawText = extractChatText(data); reasoning = extractReasoning(data, 'chat'); assertNotTruncated(data, 'chat', rawText);
} else throw e;
}
} else {
const data = await postChat(true, minimal);
rawText = extractChatText(data); reasoning = extractReasoning(data, 'chat'); assertNotTruncated(data, 'chat', rawText);
}
}
return { rawText, reasoning, fellBack };
}
let rawText, reasoning, fellBack, minimalFallback = false;
try { ({ rawText, reasoning, fellBack } = await attempt(false)); }
catch (e) {
if (e instanceof TypeError) { onProgress?.onReset?.(); ({ rawText, reasoning, fellBack } = await attempt(true)); minimalFallback = true; }
else throw e;
}
const parsed = parseModelJson(rawText);
const out = kind === 'ending' ? validateEndingGen(parsed) : validateTurnGen(parsed);
out.reasoning = reasoning || '';
out.thinkMs = Date.now() - t0;
out.fellBack = fellBack;
out.minimalFallback = minimalFallback;
return out;
}
async function callModelWithRetry(brief, kind, onProgress) {
try { return await callModel(brief, kind, onProgress); }
catch (e) {
// 校验不通过打回一次：把错误原因告诉模型重生成一次
if (/打回|过短|缺失/.test(e.message)) return await callModel(brief + `\n\n上一轮返回不合规：${e.message}。请严格按 JSON 字段重出一份。`, kind, onProgress);
throw e;
}
}

// ---------- 离线选择文本（程序给，不冒充模型） ----------
function offlineChoices(s) {
const stop = s.reaction >= 70;
return {
choiceA: stop? null: '改掉。把那句划掉。',
choiceB: '写细一点。把刚才那一下写透。',
choiceC: '别收了。顺着写下去。',
choiceStop: stop? '我停不下来': null,
};
}
function esc(t) { return String(t?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');}

// ---------- 渲染 ----------
function showView(v) {
$('#viewSetup').hidden = v!== 'setup';
$('#viewPlay').hidden = v!== 'play';
$('#viewPrompt').hidden = v!== 'prompt';
}
function renderHud() {
const s = ui.state; if (!s) return;
$('#hudMiniTime').textContent = `${fmtDateCN(s.dateISO, s.weekday)} · ${s.coreTimeLabel}`;
$('#hudMiniTurn').textContent = `第${s.entryNo}篇 · 第${s.turn}/13回合`;
$('#hudMiniTier').textContent = `Tier ${s.tier}`;
$('#hudDate').textContent = fmtDateCN(s.dateISO, s.weekday);
$('#hudTurn').textContent = `第${s.entryNo}篇 · 第${s.turn} / 13 回合`;
$('#hudCore').textContent = `${s.coreTimeLabel}（${SLOT_TIME[s.coreTimeLabel] || ''}）`;
$('#hudTier').textContent = `Tier ${s.tier}`;
$('#hudWeather').textContent = s.weather;
const bar = (id, v) => { const el = $(id); el.style.width = `${v}%`; el.textContent = v;};
bar('#barReaction', s.reaction); bar('#barResistance', s.resistance); bar('#barEndurance', s.endurance);
$('#hudDelta').textContent = `本回合 反应${s.dReaction >= 0? '+': ''}${s.dReaction}｜抗拒${s.dResistance >= 0? '+': ''}${s.dResistance}｜承受${s.dEndurance >= 0? '+': ''}${s.dEndurance}`;
const bl = s.backlash.length? s.backlash.map(b => `#${b.id}(R${b.r}${b.frozen? ',冻结': ''},${b.reason})`).join('；'): '无';
$('#hudBacklash').textContent = `延迟反噬（引爆线 R${s.detonationLine}）：${bl}｜待回响：${s.echoPending || '无'}`;
$('#hudImprints').textContent = s.imprints.map((im, i) => im? `${i + 1}.${im.root? '[根]': ''}[${im.dim}]${im.text}`: `${i + 1}.无`).join(' / ');
$('#hudRoot').textContent = s.storyRoot || '（首篇第 1 回合生成）';
$('#hudPull').textContent = s.segmentPull || '待选';
$('#hudHooks').textContent = s.unfulfilled.length? s.unfulfilled.map(u => `来源:${u.source}｜${u.content}｜兑现:${u.payoff}`).join('；'): '无';
$('#hudLedger').textContent = `功能损失：${s.functionalLosses.length? s.functionalLosses.join('；'): '无'}｜已破假底：${s.brokenBottoms.length? s.brokenBottoms.join('、'): '无'}｜阈值：${s.thresholds.join('/') || '无'}｜峰值：${s.peak}`;
$('#engineModeBadge').textContent = ui.mode === 'live'? `API 实跑 · ${ui.api.provider} / ${ui.api.model || '未填模型'}`: '离线模拟器（程序结算）';
}
function renderLog() {
const s = ui.state; const log = $('#storyLog'); log.innerHTML = '';
const turns = s.turns.filter(t => t.entryNo === s.entryNo);
for (const t of turns) {
const div = document.createElement('div'); div.className = 'entry';
div.innerHTML = `<div class="entry-head">当时：[${fmtDateCN(s.dateISO, s.weekday)} ${t.coreTimeLabel || s.coreTimeLabel}（${SLOT_TIME[t.coreTimeLabel || s.coreTimeLabel] || ''}）] | Tier ${s.tier} | 天气：${s.weather} | 实际落笔：次日 00:00–02:00</div>
<div class="prose">${esc(t.mainText)}</div>
<div class="bside">🖍️［场外切片］<br>${esc(t.bSide)}</div>
${t.reasoning ? `<details class="think-card"><summary>💡 深度思考（${(t.thinkMs / 1000).toFixed(1)}s）</summary><div class="think-card-body">${esc(t.reasoning)}</div></details>` : ''}
${t.streamNote ? `<p class="muted stream-note">${esc(t.streamNote)}</p>` : ''}
${t.step7? `<div class="step7">${esc(t.step7)}</div>`: ''}`;
log.appendChild(div);
}
log.scrollTop = log.scrollHeight;
}
function renderChoices() {
const s = ui.state; const box = $('#choiceArea'); box.innerHTML = '';
if (!s || ui.busy) { box.innerHTML = '<p class="muted">生成中…请稍候，关页也不会丢（API 模式下程序已把结算存好，正文回来即补）。</p>'; return;}
if (s.phase === 'awaiting_page_turn') {
box.innerHTML = `<p>本篇已结算。回「翻页」开下一篇，或用「外部：___」微调下篇开局（可顺带指定下篇日期）。</p>
<button class="btn primary" data-act="flip">翻页 →</button>`;
} else if (s.phase === 'slot_selection') {
const p = document.createElement('p'); p.textContent = '选段：未锚定引信已在第 1 回合亮明，选常规舞台才兑现，选豁免段（睡眠/补觉/断片/干净浮木/凌晨）改作暗涌。'; box.appendChild(p);
for (const sl of s.daySlots) {
if (sl.label === '凌晨' && s.dawnSlotEmpty) continue;
const b = document.createElement('button'); b.className = 'btn choice'; b.textContent = `${sl.label} ${sl.time}：${sl.summary}`;
b.onclick = () => lockSlot(sl.label); box.appendChild(b);
}
} else {
const last = s.turns.filter(t => t.entryNo === s.entryNo).slice(-1)[0];
const ch = last?.choices || offlineChoices(s);
const mk = (label, kind) => {
if (!label) return;
const b = document.createElement('button'); b.className = 'btn choice'; b.textContent = label;
b.onclick = () => submitChoice(kind); box.appendChild(b);
};
if (ch.choiceA) mk(`${ch.choiceA}`, 'A');
mk(`${ch.choiceB || '写细一点。'}`, 'B');
mk(`${ch.choiceC || '别收了。'}`, 'C');
if (ch.choiceStop) mk(``, 'STOP');
const row = document.createElement('div'); row.className = 'xrow';
row.innerHTML = `<input id="xInput" type="text" placeholder="X｜低语：任意内心低语；「外部：___」引入外界变量；达标后输入停笔意愿可手动收笔；输入「彻底重开」重置" />
<button class="btn" id="xSend">发送低语 →</button>`;
box.appendChild(row);
row.querySelector('#xSend').onclick = () => { const v = row.querySelector('#xInput').value.trim(); if (v) submitChoice('X', v);};
row.querySelector('#xInput').addEventListener('keydown', e => { if (e.key === 'Enter') { const v = e.target.value.trim(); if (v) submitChoice('X', v);}});
}
box.querySelector('[data-act="flip"]')?.addEventListener('click', flipPage);
}
function renderAll() { renderHud(); renderLog(); renderChoices(); persist();}

// ---------- 实时深度思考面板（照空间 LiveThinkingPanel 的思路，简化版） ----------
function thinkingLevelLabel(mode, budget) {
switch (mode) {
case 'off': return '关闭';
case 'auto': return '自动';
case 'low': return '低';
case 'medium': return '中';
case 'high': return '高';
case 'custom': return budget != null ? `自定（预算 ${budget} tokens）` : '自定（未设预算）';
default: return '自动';
}
}
function renderLiveThink(scroll) {
const l = ui.live; if (!l) return;
$('#liveThinkTitle').textContent = `💡 ${l.phase === 'thinking' ? '深度思考' : '思考结束，正在落笔'}（${l.seconds}s）`;
$('#liveThinkLevel').textContent = `思考等级：${thinkingLevelLabel(ui.api.thinking, ui.api.reasoningBudget)}`;
$('#liveThinkSource').textContent = `${PROVIDER_META[ui.api.provider]?.label || '自定义'}（${ui.api.model || '未填模型'}）· ${ui.api.streaming ? '流式' : '一次返回'}`;
const body = $('#liveThinkBody');
if (l.reasoning) { body.hidden = false; body.textContent = l.reasoning; if (scroll) body.scrollTop = body.scrollHeight; }
else { body.hidden = true; body.textContent = ''; }
const note = $('#liveThinkNote');
if (!ui.api.streaming) { note.hidden = false; note.textContent = '这一回合没开流式，思考过程不会实时回传；写完后如果接口带了思考内容，会留在这一页的「深度思考」里。'; }
else if (l.phase === 'thinking' && !l.reasoning) { note.hidden = false; note.textContent = '模型正在思考——接口回传的思考内容会实时显示在这里。'; }
else if (l.phase === 'writing' && !l.reasoning) { note.hidden = false; note.textContent = '这一段没有回传思考内容（思考关闭，或这个模型不回传思考过程），只能看读秒。'; }
else { note.hidden = true; note.textContent = ''; }
}
function beginLive() {
ui.live = { phase: 'thinking', reasoning: '', seconds: 0, t0: Date.now() };
$('#liveThink').hidden = false;
renderLiveThink();
ui.liveTimer = setInterval(() => { if (!ui.live) return; ui.live.seconds = Math.floor((Date.now() - ui.live.t0) / 1000); const t = $('#liveThinkTitle'); if (t) t.textContent = `💡 ${ui.live.phase === 'thinking' ? '深度思考' : '思考结束，正在落笔'}（${ui.live.seconds}s）`; }, 1000);
return {
onReset: () => { if (!ui.live) return; ui.live.reasoning = ''; ui.live.phase = 'thinking'; renderLiveThink(); },
onReasoning: (d) => { if (!ui.live) return; ui.live.reasoning += d; renderLiveThink(true); },
onWriting: () => { if (!ui.live) return; ui.live.phase = 'writing'; renderLiveThink(); },
};
}
function endLive() {
if (ui.liveTimer) { clearInterval(ui.liveTimer); ui.liveTimer = null; }
ui.live = null;
const el = $('#liveThink'); if (el) el.hidden = true;
}
// 包一层：live 回合走流式 + 实时面板；面板在 finally 里收掉，失败也不残留
async function liveGen(brief, kind) {
const sink = beginLive();
try { return await callModelWithRetry(brief, kind, sink); }
finally { endLive(); }
}
const turnThinkFields = (gen) => ({ reasoning: gen.reasoning || '', thinkMs: gen.thinkMs || 0, ...(gen.fellBack ? { streamNote: '这个接口不支持流式，已自动改用一次返回。' } : {}), ...(gen.minimalFallback ? { streamNote: '完整请求体被接口拒了，已用最小请求（只发模型+消息）重试成功。温度/思考/JSON 格式这些附加字段可能不被这个接口接受。' } : {}) });

// ---------- 流程：程序先结算，模型后写字 ----------
function recentTurns() { return (ui.state.turns || []).filter(t => t.entryNo === ui.state.entryNo).slice(-3);}
function pushTurn(s, turnObj) { s.turns.push(turnObj); s.turn = turnObj.turn;}

async function generateFirstTurn() {
const s = ui.state;
if (ui.mode === 'live') {
const gen = await liveGen(firstTurnBrief(s, []), 'turn');
const mainText = stripRepeatedLead(gen.mainText, '');
if (gen.storyRoot) s.storyRoot = gen.storyRoot;
if (gen.segmentPull) s.segmentPull = gen.segmentPull;
if (gen.firstSentence) s.firstSentence = gen.firstSentence;
if (gen.conflictType) s.conflictPrev = gen.conflictType;
pushTurn(s, { entryNo: s.entryNo, turn: 1, mainText, bSide: gen.bSide, coreTimeLabel: s.coreTimeLabel, ...turnThinkFields(gen), choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
} else {
const draft = offlineDraft({...s, turn: 0}, { deltaReaction: 0, deltaResistance: 0, deltaEndurance: 0, detonated: [], aOutcome: null}, '开篇');
pushTurn(s, { entryNo: s.entryNo, turn: 1, mainText: draft, bSide: '场外切片需接 API 后由模型写；程序只记：她坐在桌前，手指停在屏幕上。', coreTimeLabel: s.coreTimeLabel, choices: offlineChoices(s)});
}
s.turn = 1; renderAll();
}
async function submitChoice(kind, xText) {
if (ui.busy ||!ui.state) return;
const s = ui.state;
if (xText?.trim() === '彻底重开') {
if (!confirm('彻底重开将重置回首篇 / Tier 0，清空烙印与反噬。确定？')) return;
ui.state = initialState(s.config); ui.state.turns = [];
await generateFirstTurn(); return;
}
ui.busy = true; renderChoices();
try {
const input = kind === 'X'? { kind: 'X', xText}: { kind};
const label = kind === 'X'? (xText || ''): kind;
const { state: ns, info} = settleTurn(s, input);
// turn 号由程序定：结算的是 s.turn+1 回合
ns.turn = s.turn + 1;
ui.state = ns;
// 场外中断 / 手动 / 致死 / 到点：直接走结局
if (info.ending) { await doEnding(ns, info, label); return;}
// 常规回合：模型写字（live）或离线草稿
if (ui.mode === 'live') {
const brief = normalTurnBrief(ns, info, kind === 'X'? 'X': kind, xText || '', recentTurns(), ns.echoPending);
const gen = await liveGen(brief, 'turn');
const prev = recentTurns().slice(-1)[0];
const mainText = stripRepeatedLead(gen.mainText, prev? prev.mainText: '');
if (gen.storyRoot &&!ns.storyRoot) ns.storyRoot = gen.storyRoot;
if (gen.segmentPull &&!ns.segmentPull) ns.segmentPull = gen.segmentPull;
if (gen.firstSentence &&!ns.firstSentence) ns.firstSentence = gen.firstSentence;
if (gen.distortionNote) ns.unfulfilled = [...ns.unfulfilled, { source: '蝴蝶变形', content: gen.distortionNote, payoff: '下篇'}].slice(-5);
if (gen.echoText) ns.echoPending = gen.echoText;
if (gen.slotConflictNote) ns.unfulfilled = [...ns.unfulfilled, { source: '选段冲突', content: gen.slotConflictNote, payoff: '下篇'}].slice(-5);
if (gen.conflictType) ns.conflictPrev = gen.conflictType;
pushTurn(ns, { entryNo: ns.entryNo, turn: ns.turn, mainText, bSide: gen.bSide, coreTimeLabel: ns.coreTimeLabel, ...turnThinkFields(gen), choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
} else {
const draft = offlineDraft(ns, info, label);
pushTurn(ns, { entryNo: ns.entryNo, turn: ns.turn, mainText: draft, bSide: '场外切片需接 API 后由模型写。', coreTimeLabel: ns.coreTimeLabel, choices: offlineChoices(ns)});
}
ui.state = ns;
} catch (e) {
alert(`这回合没写出来，数值已结算并存好，正文没丢状态：${e.message}`);
// 数值已结算但正文失败：把状态回滚到结算前，避免账和文对不上
ui.state = s;
} finally { ui.busy = false; renderAll();}
}
async function doEnding(s, info, label) {
const math0 = step7Math(s, info.ending.category, { interrupted: info.interrupted});
let endingGen = null;
if (ui.mode === 'live') {
const brief = endingBrief(s, info, math0, info.ending.label, recentTurns());
endingGen = await liveGen(brief, 'ending');
} else {
// 离线结局：程序给骨架，创意文本留空待模型补，Step 7 数字照常算
endingGen = {
mainText: `程序已按 Step 7 结算：Tier ${math0.tierFrom} → ${math0.tierTo}，下篇基线反应 ${math0.nextBaseline.reaction}｜抗拒 ${math0.nextBaseline.resistance}｜承受 ${math0.nextBaseline.endurance}，跨度 +${math0.spanDays} 天 → ${math0.nextDateISO}。正文需接 API 后由模型补写。`,
bSide: '结局场外切片需接 API 后由模型写。', imprints: s.imprints, lastMemory: s.lastMemory || '无',
functionalLoss: null, functionalLossNote: null, falseBottom: null, falseBottomNote: null,
endingActionSlot: '00:00–02:00', dawnSlept: true, spanDays: math0.spanDays,
unanchoredFuse: '（离线未生成引信，接 API 后补）', dawnSlotEmpty: false,
seedSlots: SLOT_LABELS.map(sl => ({ label: sl.label, time: sl.time, summary: '（离线未生成种子，接 API 后补）', isSleep: sl.label === '清晨'})),
nextWeather: s.weather, nextScaleNote: s.scaleNote, unfulfilled: s.unfulfilled,
};
}
// 程序复算：spanDays 以程序为准（理智/本能 +2-7，紧迫 +1），模型只抄数
const math = step7Math(s, info.ending.category, { interrupted: info.interrupted, dawnMissed: endingGen.dawnSlept === false, spanDays: endingGen.spanDays});
const pending = buildPendingNext(s, math, endingGen);
let ns = applyEndingCreative(s, pending);
ns.lastEndingCategory = info.ending.category;
ns.phase = 'awaiting_page_turn';
const step7Text = [
`🔄`,
`：${fmtDateCN(s.dateISO, s.weekday)} · ${info.ending.label}`,
`：Tier ${math.tierFrom} → ${math.tierTo}${endingGen.functionalLoss? `（本层功能损失：${endingGen.functionalLoss}）`: '（无跃迁）'}${endingGen.falseBottom? `（本层踩穿的假底：${endingGen.falseBottom}）`: ''}`,
`：反应 ${math.nextBaseline.reaction}｜抗拒 ${math.nextBaseline.resistance}｜承受 ${math.nextBaseline.endurance}`,
`：${math.pendingRecovery? `承受 +${math.pendingRecovery}，下篇第 1 回合开始前入账`: '无'}`,
`：${math.inheritedText}`,
`：距上篇 +${math.spanDays} 天（${s.dateISO}+${math.spanDays}天 → ${math.nextDateISO} ${math.nextWeekday}）`,
`：引信：${pending.unanchoredFuse}`,
`：${pending._unfulfilled.map(u => `${u.source}:${u.content}`).join('；') || '无'}`,
].join('\n');
pushTurn(ns, { entryNo: ns.entryNo, turn: ns.turn, mainText: endingGen.mainText, bSide: endingGen.bSide, coreTimeLabel: ns.coreTimeLabel, choices: null, ...(ui.mode === 'live' ? turnThinkFields(endingGen) : {}), step7: step7Text});
ui.state = ns; ui.busy = false; renderAll();
}
async function lockSlot(label) {
if (ui.busy ||!ui.state) return;
const s = ui.state;
const slot = s.daySlots.find(x => x.label === label); if (!slot) return;
const isRegular =!slot.isSleep && ['上午', '中午', '下午', '晚上'].includes(label);
s.coreTimeLabel = label; s.coreEvent = slot.summary; s.phase = 'playing';
if (isRegular && s.fuseContent) { s.fuseContent = null; /* 引信落入本段，兑现 */}
ui.busy = true; renderChoices();
try {
if (ui.mode === 'live') {
const gen = await liveGen(slotLockTurnBrief(s, slot, recentTurns()), 'turn');
if (gen.segmentPull) s.segmentPull = gen.segmentPull;
if (gen.firstSentence) s.firstSentence = gen.firstSentence;
if (gen.conflictType) s.conflictPrev = gen.conflictType;
pushTurn(s, { entryNo: s.entryNo, turn: 2, mainText: gen.mainText, bSide: gen.bSide, coreTimeLabel: label, ...turnThinkFields(gen), choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
} else {
const draft = offlineDraft({...s, turn: 1}, { deltaReaction: 0, deltaResistance: 0, deltaEndurance: 0, detonated: [], aOutcome: null}, `选段：${label}`);
pushTurn(s, { entryNo: s.entryNo, turn: 2, mainText: draft, bSide: '场外切片需接 API 后由模型写。', coreTimeLabel: label, choices: offlineChoices(s)});
}
s.turn = 2;
} catch (e) { alert(`选段正文没写出来：${e.message}（时段已锁定，数值未动）`);}
finally { ui.busy = false; renderAll();}
}
function flipPage() {
const s = ui.state; if (!s?.pendingNext) return;
const ns = advanceToNextEntry(s, s.pendingNext);
// Turn 1 选段回合：程序按种子拼底色，不调模型
const fuse = ns.unanchoredFuse? `未锚定引信：${ns.unanchoredFuse}（不预先写死在某一个钟点里）\n`: '';
const slotsText = ns.daySlots.map(sl => `${sl.label} ${sl.time}：${sl.summary}${sl.isSleep? '（睡眠/补觉段）': ''}`).join('\n');
ns.turns.push({ entryNo: ns.entryNo, turn: 1, mainText: `${fuse}本篇六段底色（若无干预的默认走向）：\n${slotsText}\n\n选一段作为今夜的当时核心时段。`, bSide: '正文选段后由模型写。', coreTimeLabel: '待选', choices: null});
ns.turn = 1; ui.state = ns; renderAll();
}

// ---------- 开局 / 模式 ----------
function readConfigFromForm() {
const v = id => document.getElementById(id).value.trim();
return {
title: v('cfgTitle') || '日记', name: v('cfgName') || '主角', birthDate: v('cfgBirth') || '',
identityStage: v('cfgStage') || '', firstDate: v('cfgDate') || '', firstWeekday: v('cfgWeekday') || '周四',
firstWeather: v('cfgWeather') || '', firstCoreTime: v('cfgCoreTime') || '',
firstCoreEvent: v('cfgCoreEvent') || '', genre: v('cfgGenre') || '', medium: v('cfgMedium') || '',
traces: v('cfgTraces') || '', forbidden: v('cfgForbidden') || '', protagonist: v('cfgProtagonist') || '',
style: v('cfgStyle') || '', firstScenario: v('cfgScenario') || '', evolutionTrack: v('cfgTrack') || '',
coreParadox: v('cfgParadox') || '', tone: v('cfgTone') || '',
};
}
function fillForm(cfg) {
const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || '';};
set('cfgTitle', cfg.title); set('cfgName', cfg.name); set('cfgBirth', cfg.birthDate); set('cfgStage', cfg.identityStage);
set('cfgDate', cfg.firstDate); set('cfgWeekday', cfg.firstWeekday); set('cfgWeather', cfg.firstWeather);
set('cfgCoreTime', cfg.firstCoreTime); set('cfgCoreEvent', cfg.firstCoreEvent); set('cfgGenre', cfg.genre);
set('cfgMedium', cfg.medium); set('cfgTraces', cfg.traces); set('cfgForbidden', cfg.forbidden);
set('cfgProtagonist', cfg.protagonist); set('cfgStyle', cfg.style); set('cfgScenario', cfg.firstScenario);
set('cfgTrack', cfg.evolutionTrack); set('cfgParadox', cfg.coreParadox); set('cfgTone', cfg.tone);
}
async function startGame(mode) {
if (ui.busy) return;
ui.mode = mode;
if (mode === 'live' && (!ui.api.baseUrl ||!ui.api.model)) { alert('先在「模型设置」里填 baseUrl、模型名和 Key（只存本地）。也可以先点「离线模拟器直接开玩」。'); openApiModal(); return;}
const config = readConfigFromForm();
if (!config.firstDate) { alert('先填首篇日期（YYYY-MM-DD），再开玩。或者点一张预设卡套用。'); return; }
if (!ui.engineText) { try { ui.engineText = await (await fetch(ENGINE_URL)).text();} catch { alert('读不到 engine/engine-3.2.56.md，请用 http.server 打开，不要直接 file:// 打开（fetch 会被浏览器拦）。'); return;}}
ui.state = initialState(config); ui.state.turns = [];
showView('play'); ui.busy = true; renderAll();
try { await generateFirstTurn();} catch (e) { alert(`开篇没写出来：${e.message}`);}
finally { ui.busy = false; renderAll();}
}
function openPromptView() {
const config = readConfigFromForm();
const text = ui.engineText? buildSystemPrompt(ui.engineText, config): '（先点一次「离线开玩」或刷新页面，引擎文本才会加载；也可以直接用 engine/engine-3.2.56.md 全文 + 下面的卡带拼。）\n\n\n' + JSON.stringify(config, null, 2);
$('#dmPromptPreview').textContent = text; showView('prompt');
}
function exportDiaryMd() {
if (!ui.state) return;
const s = ui.state;
let out = `# ${s.config.title}\n\n`;
for (const t of s.turns) out += `## 第${t.entryNo}篇 第${t.turn}回合\n\n${t.mainText}\n\n🖍️［场外切片］\n\n${t.bSide}\n\n${t.reasoning ? `💡 深度思考（${(t.thinkMs / 1000).toFixed(1)}s）\n\n${t.reasoning}\n\n` : ''}${t.step7? t.step7 + '\n\n': ''}`;
download(`${s.config.title}-diary.md`, out, 'text/markdown');
}
function download(name, text, type) {
const a = document.createElement('a');
a.href = URL.createObjectURL(new Blob([text], { type})); a.download = name; a.click();
setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function exportSave() { if (ui.state) download('diary-save.json', JSON.stringify({ v: 1, mode: ui.mode, state: ui.state}, null, 2), 'application/json');}

// ---------- API 设置（开局页 inline 卡片，照空间 ApiSettingsPanel） ----------
// 服务商单选卡 + 思考滑杆是页面上的控件；隐藏的 select（#apiProvider /
// #apiThinking）只负责和旧的读写口径保持一致，值由下面的同步函数维护。
const PROVIDER_META = {
deepseek: { label: 'DeepSeek', keyHint: '在 platform.deepseek.com 的 API keys 里创建，粘进来。', baseHint: '默认 https://api.deepseek.com，一般不用改；走中转就填中转地址（不要带 /chat/completions）。', modelHint: '默认 deepseek-chat；想要推理模型就填 deepseek-reasoner。', tempHint: '越高越放得开，0–2。DeepSeek 官方给创作类推荐 1.3。', styleRow: false },
volcengine: { label: '火山引擎方舟', keyHint: '在火山引擎方舟控制台的 API Key 管理里创建，粘进来。', baseHint: '默认 https://ark.cn-beijing.volces.com/api/v3，一般不用改。', modelHint: '填方舟控制台里建的接入点 ID（ep- 开头），或你账号可直接调用的模型 ID。', tempHint: '越高越放得开，0–2。', styleRow: true },
custom: { label: '自定义', keyHint: '粘贴你的 API Key，只存本地浏览器。', baseHint: 'OpenAI 兼容接口地址（不要带 /chat/completions）。', modelHint: '接口那边的模型名，照对方文档填。', tempHint: '越高越放得开，0–2。', styleRow: true },
};
const THINK_ORDER = ['off', 'auto', 'low', 'medium', 'high', 'custom'];
const THINK_META = {
off: { title: '关闭', desc: '关闭推理，直接回答——最快，也最省 token。' },
auto: { title: '自动', desc: '开启推理，但不指定档位——想多久由模型自己决定。' },
low: { title: '低', desc: '浅想一下就落笔，快，质量略让一步。' },
medium: { title: '中', desc: '认真想一轮再落笔，速度和质量取个平衡。' },
high: { title: '高', desc: '想得最深再落笔，最慢，也最费 token。' },
custom: { title: '自定', desc: '按你填的推理预算封顶：思考量超过预算就停。' },
};
const numOrNull = (v, min, max, int = false) => { const t = String(v ?? '').trim(); if (!t) return null; const n = Number(t); if (!Number.isFinite(n) || n < min || n > max) return null; return int ? Math.trunc(n) : n; };
const tempOr = (v, fb) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 2 ? n : fb; };
function providerValue() { const r = document.querySelector('input[name="api-provider"]:checked'); return r? r.value: $('#apiProvider').value;}
function applyProviderUI(provider) {
const meta = PROVIDER_META[provider] || PROVIDER_META.custom;
$$('input[name="api-provider"]').forEach(r => { r.checked = r.value === provider;});
$('#apiProvider').value = provider;
$('#apiKeyHint').textContent = ui.api.apiKey? '已经存了一个 key。留空就是不换；粘新 key 进来就是覆盖。': meta.keyHint;
$('#apiBaseHint').textContent = meta.baseHint;
$('#apiModelHint').textContent = meta.modelHint;
$('#apiTempHint').textContent = meta.tempHint;
$('#apiStyleRow').hidden = !meta.styleRow;
}
function syncThinkUI() {
const v = THINK_ORDER.includes($('#apiThinking').value)? $('#apiThinking').value: 'off';
$('#apiThinking').value = v;
const idx = THINK_ORDER.indexOf(v);
$('#apiThinkKnob').style.left = `${(idx / (THINK_ORDER.length - 1)) * 100}%`;
$('#apiThinkTitle').textContent = THINK_META[v].title;
$('#apiThinkDesc').textContent = THINK_META[v].desc;
$$('[data-think]').forEach(b => b.classList.toggle('active', b.dataset.think === v));
$$('.think-labels span').forEach((s, i) => s.classList.toggle('active', i === idx));
$('#apiBudgetRow').hidden = v !== 'custom';
$('#apiBudgetHint').hidden = !(v === 'custom' && !String($('#apiReasoningBudget').value ?? '').trim());
}
function showApiNote(text) { const n = $('#apiNote'); n.textContent = text; n.hidden = false;}
function openApiModal() { $('#apiCardBody').hidden = false; $('#apiModal').scrollIntoView({ behavior: 'smooth', block: 'start'});}
function closeApiModal() { $('#apiCardBody').hidden = true;}
function syncApiForm() {
$('#apiBase').value = ui.api.baseUrl; $('#apiModel').value = ui.api.model; $('#apiKey').value = '';
$('#apiStyle').value = ui.api.apiStyle; $('#apiTemp').value = ui.api.temperature; $('#apiThinking').value = ui.api.thinking;
$('#apiTopP').value = ui.api.topP != null ? ui.api.topP : '';
$('#apiContext').value = ui.api.contextMessages != null ? ui.api.contextMessages : '';
$('#apiReasoningBudget').value = ui.api.reasoningBudget != null ? ui.api.reasoningBudget : '';
$('#apiMaxTokens').value = ui.api.maxTokens != null ? ui.api.maxTokens : '';
const sw = $('#apiStreaming'); sw.setAttribute('aria-checked', String(ui.api.streaming !== false)); $('#apiStreamingLabel').textContent = ui.api.streaming !== false ? '开' : '关';
applyProviderUI(ui.api.provider); syncThinkUI();
const meta = PROVIDER_META[ui.api.provider] || PROVIDER_META.custom;
$('#apiCurrentLabel').textContent = `${meta.label}（${ui.api.model || '未填模型'}）`;
$('#apiKeyState').textContent = ui.api.apiKey? '已填 Key（只存本地浏览器，不会上传到任何地方）': '未填 Key';
$('#clearApiKeyBtn').hidden = !ui.api.apiKey;
}
function saveApiForm() {
ui.api.provider = providerValue();
ui.api.baseUrl = $('#apiBase').value.trim(); ui.api.model = $('#apiModel').value.trim();
const k = $('#apiKey').value.trim(); if (k) ui.api.apiKey = k; // 留空 = 不换 key，和空间一致；清 key 走下面的清除按钮
ui.api.apiStyle = ui.api.provider === 'deepseek'? 'chat': $('#apiStyle').value;
ui.api.temperature = tempOr($('#apiTemp').value, ui.api.provider === 'deepseek'? 1.3: 1.0);
ui.api.topP = numOrNull($('#apiTopP').value, 0, 1);
ui.api.contextMessages = numOrNull($('#apiContext').value, 0, 100, true);
ui.api.thinking = $('#apiThinking').value;
ui.api.reasoningBudget = numOrNull($('#apiReasoningBudget').value, 1, 200000, true);
ui.api.maxTokens = numOrNull($('#apiMaxTokens').value, 1, 200000, true);
ui.api.streaming = $('#apiStreaming').getAttribute('aria-checked') === 'true';
saveApiCfg(); syncApiForm(); renderHud();
showApiNote('已保存。之后新写的每一页都由所选来源来写；已经写好的回合不变。');
}
function clearApiKey() {
ui.api.apiKey = ''; saveApiCfg(); syncApiForm(); showApiNote('已清除存着的 key。');
}
function applyAmdPreset() {
ui.api.provider = 'custom'; ui.api.baseUrl = 'https://developer.amd.com.cn/radeon/api/v1';
ui.api.model = 'Qwen/Qwen3-235B-A22B-Instruct-2507'; ui.api.apiStyle = 'chat'; ui.api.thinking = 'off';
syncApiForm(); showApiNote('已填 AMD Token Factory 示例：Base URL 与模型名按官方写法填好，Key 请你自己贴。注意模型名要一字不差，以 AMD 官方列表为准。');
}

// ---------- 预设：5 个用户槽位，存在浏览器 localStorage（照空间的存法） ----------
// 存之前按空间的规则校验：18 项必填（首篇星期除外，界面上总有值）、首篇核心时段不能是凌晨、核心事件 ≤80 字。
function readRawConfig() {
const v = id => document.getElementById(id).value.trim();
return {
title: v('cfgTitle'), name: v('cfgName'), birthDate: v('cfgBirth'), identityStage: v('cfgStage'),
firstDate: v('cfgDate').replace(/\//g, '-').trim(), firstWeekday: v('cfgWeekday'), firstWeather: v('cfgWeather'),
firstCoreTime: v('cfgCoreTime'), firstCoreEvent: v('cfgCoreEvent'), genre: v('cfgGenre'), medium: v('cfgMedium'),
traces: v('cfgTraces'), forbidden: v('cfgForbidden'), protagonist: v('cfgProtagonist'), style: v('cfgStyle'),
firstScenario: v('cfgScenario'), evolutionTrack: v('cfgTrack'), coreParadox: v('cfgParadox'), tone: v('cfgTone'),
};
}
const PRESET_REQUIRED = [['title', '游戏标题'], ['name', '主角姓名'], ['birthDate', '主角生日'], ['identityStage', '身份阶段'], ['firstDate', '首篇日期'], ['firstWeather', '首篇天气'], ['firstCoreTime', '首篇核心时段'], ['firstCoreEvent', '首篇核心事件'], ['genre', '题材'], ['medium', '叙事介质'], ['traces', '介质痕迹'], ['forbidden', '禁用清单'], ['protagonist', '【我】主角设定'], ['style', '文风设定'], ['firstScenario', '首篇初始处境'], ['evolutionTrack', '涌现演进轨道'], ['coreParadox', '核心悖论'], ['tone', '尺度基调']];
function validatePresetConfig(cfg) {
const missing = PRESET_REQUIRED.filter(([k]) => !String(cfg[k] ?? '').trim()).map(([, label]) => label);
if (missing.length) return `还有没填的：${missing.join('、')}。`;
if (String(cfg.firstCoreTime).includes('凌晨')) return '首篇核心时段不能落在凌晨 00:00–02:00（首篇没有上一篇落笔时段可回顾），请从清晨到晚上之间选。';
if (String(cfg.firstCoreEvent).length > 80) return '首篇核心事件不能超过 80 字。';
return null;
}
const PRESET_FIELDS = ['title', 'name', 'birthDate', 'identityStage', 'firstDate', 'firstWeekday', 'firstWeather', 'firstCoreTime', 'firstCoreEvent', 'genre', 'medium', 'traces', 'forbidden', 'protagonist', 'style', 'firstScenario', 'evolutionTrack', 'coreParadox', 'tone'];
function sameConfig(a, b) { if (!a || !b) return false; return PRESET_FIELDS.every(k => String(a[k] ?? '') === String(b[k] ?? '')); }
function showPresetError(text) { const e = $('#presetSaveError'); e.textContent = text; e.hidden = false; const n = $('#presetSaveNotice'); n.hidden = true; }
function showPresetNotice(text) { const n = $('#presetSaveNotice'); n.textContent = text; n.hidden = false; const e = $('#presetSaveError'); e.hidden = true; }
function renderPresetGrid() {
const grid = $('#presetGrid'); grid.innerHTML = '';
$('#presetCount').textContent = `${PRESETS.length + ui.userPresets.length} 张卡 · 我的槽位 ${ui.userPresets.length}/5`;
const current = readConfigFromForm();
const mkCard = (title, meta, badge, actions) => {
const card = document.createElement('article'); card.className = 'preset-card' + (badge === '已套用' ? ' active' : '');
const top = document.createElement('div'); top.className = 'preset-top';
const t = document.createElement('span'); t.className = 'preset-title font-diary'; t.textContent = title; top.appendChild(t);
if (badge) { const b = document.createElement('span'); b.className = 'preset-badge'; b.textContent = badge; top.appendChild(b); }
card.appendChild(top);
const m = document.createElement('p'); m.className = 'preset-meta'; m.textContent = meta; card.appendChild(m);
const row = document.createElement('div'); row.className = 'preset-actions';
for (const a of actions) { const btn = document.createElement('button'); btn.type = 'button'; btn.className = a.cls; btn.textContent = a.label; btn.onclick = a.onClick; row.appendChild(btn); }
card.appendChild(row);
return card;
};
grid.appendChild(mkCard('空白卡带 · 自己填', '空白模板 · 表单自己填', sameConfig(current, PRESETS[0]) ? '已套用' : '', [
{ cls: 'preset-apply', label: '▶ 套用', onClick: () => { fillForm(PRESETS[0]); ui.presetEditing = null; renderPresets(); } },
]));
for (const p of PRESETS.slice(1)) {
grid.appendChild(mkCard(p.label || p.name, `${p.name} · ${p.firstDate || '未填日期'} · 已去成人内容`, sameConfig(current, p) ? '已套用' : '测试用', [
{ cls: 'preset-apply', label: '▶ 套用', onClick: () => { fillForm(p); ui.presetEditing = null; renderPresets(); } },
]));
}
for (const p of ui.userPresets) {
const active = sameConfig(current, p.config);
const isDel = ui.presetConfirmDelete === p.id;
const actions = isDel ? [
{ cls: 'preset-apply', label: '删掉这张卡？', onClick: () => deleteUserPreset(p.id) },
{ cls: 'preset-apply', label: '取消', onClick: () => { ui.presetConfirmDelete = null; renderPresets(); } },
] : [
{ cls: 'preset-apply', label: '▶ 套用', onClick: () => applyPresetToForm(p) },
{ cls: 'preset-apply', label: '✎ 编辑', onClick: () => editUserPreset(p) },
{ cls: 'preset-apply', label: '🗑 删除', onClick: () => { ui.presetConfirmDelete = p.id; renderPresets(); } },
];
grid.appendChild(mkCard(p.name, `${p.config.name} · ${p.config.firstDate || '未填日期'}`, active ? '已套用' : '', actions));
}
for (let i = ui.userPresets.length + 1; i <= USER_PRESET_LIMIT; i++) {
const b = document.createElement('button'); b.type = 'button'; b.className = 'preset-card preset-empty';
b.innerHTML = `<div class="preset-top"><span class="preset-title font-diary">空槽位 ${i}</span></div><p class="preset-meta">填好表单后存进来</p>`;
b.onclick = () => $('#savePresetPanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
grid.appendChild(b);
}
}
function renderPresetSlots() {
const box = $('#presetSlots'); box.innerHTML = '';
$('#presetFullNote').hidden = ui.userPresets.length < USER_PRESET_LIMIT;
$('#presetName').placeholder = readConfigFromForm().title || '给这张卡起个名';
for (let i = 0; i < USER_PRESET_LIMIT; i++) {
const slot = ui.userPresets[i];
const b = document.createElement('button'); b.type = 'button';
if (!slot) {
b.className = 'slot-btn slot-empty';
b.innerHTML = `<span class="slot-title">槽位 ${i + 1} · 空</span><span class="slot-sub">点这里存入</span>`;
b.onclick = () => saveToPreset(null);
} else {
const confirming = ui.presetConfirmOverwrite === slot.id;
b.className = 'slot-btn' + (confirming ? ' slot-confirming' : '');
b.innerHTML = `<span class="slot-title">槽位 ${i + 1} · ${slot.name}</span><span class="slot-sub">${confirming ? '再点一次确认覆盖' : '点两次覆盖它'}</span>`;
b.onclick = () => {
if (confirming) saveToPreset(slot);
else { applyPresetToForm(slot, true); ui.presetConfirmOverwrite = slot.id; showPresetNotice(`已套用「${slot.name}」，再点一次覆盖`); renderPresets(); }
};
}
box.appendChild(b);
}
}
function refreshPresetSelect() {
const sel = $('#presetSelect'); const prev = sel.value;
sel.innerHTML = PRESETS.map(p => `<option value="${p.id}">${p.label || p.name}</option>`).join('') + ui.userPresets.map(p => `<option value="user:${p.id}">${p.name}</option>`).join('');
sel.value = [...sel.options].some(o => o.value === prev) ? prev : PRESETS[0].id;
}
function renderPresets() { renderPresetGrid(); renderPresetSlots(); refreshPresetSelect(); }
function applyPresetToForm(p, silent) {
fillForm(p.config); ui.presetEditing = null;
if (!silent) showPresetNotice(`已套用预设「${p.name}」。`);
renderPresets();
}
function saveToPreset(target) {
const built = readRawConfig();
const err = validatePresetConfig(built);
if (err) { showPresetError(`表单里还有没填的项，补齐了再存（下方有具体提示）。${err}`); return; }
const name = ($('#presetName').value.trim() || target?.name || built.title).slice(0, 40);
if (!name) { showPresetError('给这个预设起个名字。'); return; }
const items = loadUserPresets();
if (!target) {
if (items.length >= USER_PRESET_LIMIT) { showPresetError(`预设槽位满了（最多 ${USER_PRESET_LIMIT} 个），先删掉一个再存。`); return; }
const id = `up-${Date.now().toString(36)}-${items.length}`;
items.push({ id, name, config: built });
} else {
const idx = items.findIndex(x => x.id === target.id);
if (idx < 0) { showPresetError('这个预设已经不在了，可能刚被删掉——刷新一下再试。'); return; }
items[idx] = { id: target.id, name, config: built };
}
saveUserPresets(items); ui.userPresets = items;
ui.presetEditing = null; ui.presetConfirmOverwrite = null;
showPresetNotice(`已存为预设「${name}」。`);
renderPresets();
}
function editUserPreset(p) {
fillForm(p.config);
ui.presetEditing = { id: p.id, name: p.name };
$('#presetName').value = p.name;
$('#presetEditText').textContent = `正在编辑预设「${p.name}」——表单里就是它的内容，改完保存修改即可。`;
$('#presetEditBar').hidden = false;
$('#cfgTitle').scrollIntoView({ behavior: 'smooth', block: 'center' });
renderPresets();
}
function deleteUserPreset(id) {
const items = loadUserPresets().filter(x => x.id !== id);
saveUserPresets(items); ui.userPresets = items;
if (ui.presetEditing?.id === id) { ui.presetEditing = null; $('#presetEditBar').hidden = true; }
ui.presetConfirmDelete = null; ui.presetConfirmOverwrite = null;
showPresetNotice('预设已删除。');
renderPresets();
}
function clearAllPresets() {
if (!confirm('确定要清空全部预设吗？')) return;
saveUserPresets([]); ui.userPresets = [];
ui.presetEditing = null; ui.presetConfirmDelete = null; ui.presetConfirmOverwrite = null;
$('#presetEditBar').hidden = true;
showPresetNotice('预设已全部清空。');
renderPresets();
}

// ---------- 启动 ----------
function initSetup() {
const sel = $('#presetSelect');
sel.addEventListener('change', () => {
const v = sel.value;
if (v.startsWith('user:')) { const p = ui.userPresets.find(x => x.id === v.slice(5)); if (p) applyPresetToForm(p); }
else fillForm(presetById(v));
});
$('#presetSaveEditBtn').onclick = () => { const p = ui.userPresets.find(x => x.id === ui.presetEditing?.id); if (p) saveToPreset(p); };
$('#presetCancelEditBtn').onclick = () => { ui.presetEditing = null; $('#presetEditBar').hidden = true; renderPresets(); };
$('#presetClearAllBtn').onclick = clearAllPresets;
$('#presetName').addEventListener('input', () => { $('#presetSaveError').hidden = true; $('#presetSaveNotice').hidden = true; });
$('#startOfflineBtn').onclick = () => startGame('offline');
$('#startApiBtn').onclick = () => startGame('live');
$('#goPromptBtn').onclick = async () => { if (!ui.engineText) { try { ui.engineText = await (await fetch(ENGINE_URL)).text();} catch {}} openPromptView();};
$('#openApiBtn').onclick = openApiModal;
$('#openMcpBtn').onclick = () => { $('#mcpBox').hidden =!$('#mcpBox').hidden;};
$('#resumeGameBtn').onclick = () => { const d = loadSave(); if (!d) return; ui.state = d.state; ui.mode = d.mode || 'offline'; showView('play'); renderAll();};
$('#clearSaveBtn').onclick = () => { if (confirm('清空本地存档？')) clearSave();};
$('#backToSetupBtn').onclick = () => showView('setup');
$('#exportDiaryBtn').onclick = exportDiaryMd;
$('#exportSaveBtn').onclick = exportSave;
$('#exportPromptBtn').onclick = () => { const c = readConfigFromForm(); download('diary-engine-3.2.56-prompt.txt', ui.engineText? buildSystemPrompt(ui.engineText, c): '（引擎文本未加载）', 'text/plain');};
$('#importSaveBtn').onclick = () => $('#importFile').click();
$('#importFile').addEventListener('change', async e => {
const f = e.target.files[0]; if (!f) return;
try { const data = JSON.parse(await f.text()); ui.state = data.state; ui.mode = data.mode || 'offline'; showView('play'); renderAll();}
catch { alert('存档文件解析失败。');}
});
$('#closeApiBtn').onclick = closeApiModal;
$('#saveApiBtn').onclick = saveApiForm;
$('#amdPresetBtn').onclick = applyAmdPreset;
$('#clearApiKeyBtn').onclick = clearApiKey;
$$('input[name="api-provider"]').forEach(r => r.addEventListener('change', () => { applyProviderUI(r.value); $('#apiNote').hidden = true; }));
$$('[data-think]').forEach(b => b.addEventListener('click', () => { $('#apiThinking').value = b.dataset.think; syncThinkUI(); }));
$('#apiReasoningBudget').addEventListener('input', syncThinkUI);
$('#apiStreaming').addEventListener('click', () => { const sw = $('#apiStreaming'); const on = sw.getAttribute('aria-checked') !== 'true'; sw.setAttribute('aria-checked', String(on)); $('#apiStreamingLabel').textContent = on ? '开' : '关'; });
$('#copyPromptBtn').onclick = async () => { try { await navigator.clipboard.writeText($('#dmPromptPreview').textContent); alert('已复制。');} catch { alert('复制失败，请手动全选复制。');}};
$('#backFromPromptBtn').onclick = () => showView('setup');
$('#toggleHudBtn').onclick = () => { const d = $('#hudDrawer'); d.hidden =!d.hidden;};
renderPresets();
syncApiForm(); refreshResume();
}
document.addEventListener('DOMContentLoaded', async () => {
try { ui.engineText = await (await fetch(ENGINE_URL)).text();} catch { /* file:// 打开时 fetch 会失败，开局时再提示 */}
initSetup();
});
