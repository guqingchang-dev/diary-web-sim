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

const ui = {
state: null, mode: 'offline', engineText: '', busy: false,
api: loadApiCfg(), lastTurnGen: null,
};
function loadApiCfg() {
try { const raw = localStorage.getItem(API_KEY); if (raw) return JSON.parse(raw);} catch {}
return { provider: 'custom', baseUrl: '', model: '', apiKey: '', apiStyle: 'chat', temperature: 1.0, thinking: 'off', maxTokens: 4000, streaming: false};
}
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
function thinkingEffort() {
const t = ui.api.thinking;
if (t === 'off') return 'none';
if (t === 'low' || t === 'medium' || t === 'high') return t;
return null; // auto / custom：不发 effort，让模型自己定
}
async function callModel(brief, kind) {
const cfg = ui.api;
if (!cfg.baseUrl ||!cfg.model) throw new Error('先在「模型设置」里填 baseUrl 和模型名（Key 在设置里填，只存本地）。');
const base = cfg.baseUrl.replace(/\/+$/, '');
const system = buildSystemPrompt(ui.engineText, ui.state.config);
const messages = [{ role: 'system', content: system}, { role: 'user', content: brief}];
const effort = thinkingEffort();
async function postChat(useJson) {
const body = { model: cfg.model, messages, temperature: cfg.temperature?? 1.0, stream: false};
if (useJson) body.response_format = { type: 'json_object'};
if (effort) body.reasoning_effort = effort;
if (cfg.maxTokens) body.max_tokens = cfg.maxTokens;
const res = await fetch(`${base}/chat/completions`, {
method: 'POST', headers: { 'Content-Type': 'application/json',...(cfg.apiKey? { Authorization: `Bearer ${cfg.apiKey}`}: {})},
body: JSON.stringify(body),
});
if (!res.ok) throw new Error(`模型接口 ${res.status}：${(await res.text()).slice(0, 200)}`);
return res.json();
}
async function postResponses() {
const body = { model: cfg.model, input: `${system}\n\n${brief}`, temperature: cfg.temperature?? 1.0, stream: false};
if (effort && effort!== 'none') body.reasoning = { effort};
const res = await fetch(`${base}/responses`, {
method: 'POST', headers: { 'Content-Type': 'application/json',...(cfg.apiKey? { Authorization: `Bearer ${cfg.apiKey}`}: {})},
body: JSON.stringify(body),
});
if (!res.ok) throw new Error(`模型接口 ${res.status}：${(await res.text()).slice(0, 200)}`);
const data = await res.json();
let text = '';
for (const item of data.output || []) for (const c of item.content || []) if (c.type === 'output_text') text += c.text || '';
if (!text && typeof data.output_text === 'string') text = data.output_text;
return { text};
}
let rawText = '';
if (cfg.apiStyle === 'responses') {
const r = await postResponses(); rawText = r.text || '';
} else {
let data;
try { data = await postChat(true);}
catch (e) { if (String(e.message).includes('400')) data = await postChat(false); else throw e;}
const msg = data.choices?.[0]?.message || {};
rawText = (msg.content || '') + (msg.reasoning_content? `\n<!--reasoning:${String(msg.reasoning_content).slice(0, 200)}-->`: '');
rawText = rawText.replace(/\n<!--reasoning:[\s\S]*?-->/, '');
}
const parsed = parseModelJson(rawText);
return kind === 'ending'? validateEndingGen(parsed): validateTurnGen(parsed);
}
async function callModelWithRetry(brief, kind) {
try { return await callModel(brief, kind);}
catch (e) {
// 校验不通过打回一次：把错误原因告诉模型重生成一次
if (/打回|过短|缺失/.test(e.message)) return await callModel(brief + `\n\n上一轮返回不合规：${e.message}。请严格按 JSON 字段重出一份。`, kind);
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

// ---------- 流程：程序先结算，模型后写字 ----------
function recentTurns() { return (ui.state.turns || []).filter(t => t.entryNo === ui.state.entryNo).slice(-3);}
function pushTurn(s, turnObj) { s.turns.push(turnObj); s.turn = turnObj.turn;}

async function generateFirstTurn() {
const s = ui.state;
if (ui.mode === 'live') {
const gen = await callModelWithRetry(firstTurnBrief(s, []), 'turn');
const mainText = stripRepeatedLead(gen.mainText, '');
if (gen.storyRoot) s.storyRoot = gen.storyRoot;
if (gen.segmentPull) s.segmentPull = gen.segmentPull;
if (gen.firstSentence) s.firstSentence = gen.firstSentence;
if (gen.conflictType) s.conflictPrev = gen.conflictType;
pushTurn(s, { entryNo: s.entryNo, turn: 1, mainText, bSide: gen.bSide, coreTimeLabel: s.coreTimeLabel, choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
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
const gen = await callModelWithRetry(brief, 'turn');
const prev = recentTurns().slice(-1)[0];
const mainText = stripRepeatedLead(gen.mainText, prev? prev.mainText: '');
if (gen.storyRoot &&!ns.storyRoot) ns.storyRoot = gen.storyRoot;
if (gen.segmentPull &&!ns.segmentPull) ns.segmentPull = gen.segmentPull;
if (gen.firstSentence &&!ns.firstSentence) ns.firstSentence = gen.firstSentence;
if (gen.distortionNote) ns.unfulfilled = [...ns.unfulfilled, { source: '蝴蝶变形', content: gen.distortionNote, payoff: '下篇'}].slice(-5);
if (gen.echoText) ns.echoPending = gen.echoText;
if (gen.slotConflictNote) ns.unfulfilled = [...ns.unfulfilled, { source: '选段冲突', content: gen.slotConflictNote, payoff: '下篇'}].slice(-5);
if (gen.conflictType) ns.conflictPrev = gen.conflictType;
pushTurn(ns, { entryNo: ns.entryNo, turn: ns.turn, mainText, bSide: gen.bSide, coreTimeLabel: ns.coreTimeLabel, choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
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
endingGen = await callModelWithRetry(brief, 'ending');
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
pushTurn(ns, { entryNo: ns.entryNo, turn: ns.turn, mainText: endingGen.mainText, bSide: endingGen.bSide, coreTimeLabel: ns.coreTimeLabel, choices: null, step7: step7Text});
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
const gen = await callModelWithRetry(slotLockTurnBrief(s, slot, recentTurns()), 'turn');
if (gen.segmentPull) s.segmentPull = gen.segmentPull;
if (gen.firstSentence) s.firstSentence = gen.firstSentence;
if (gen.conflictType) s.conflictPrev = gen.conflictType;
pushTurn(s, { entryNo: s.entryNo, turn: 2, mainText: gen.mainText, bSide: gen.bSide, coreTimeLabel: label, choices: { choiceA: gen.choiceA, choiceB: gen.choiceB, choiceC: gen.choiceC, choiceStop: gen.choiceStop}});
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
if (!config.firstDate) { alert('先填首篇日期（YYYY-MM-DD），再开玩。预设是空的，卡带得你自己填。'); return; }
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
for (const t of s.turns) out += `## 第${t.entryNo}篇 第${t.turn}回合\n\n${t.mainText}\n\n🖍️［场外切片］\n\n${t.bSide}\n\n${t.step7? t.step7 + '\n\n': ''}`;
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
const THINK_ORDER = ['off', 'auto', 'low', 'medium', 'high'];
const THINK_META = {
off: { title: '关闭', desc: '关闭推理，直接回答——最快，也最省 token。' },
auto: { title: '自动', desc: '开启推理，但不指定档位——想多久由模型自己决定。' },
low: { title: '低', desc: '浅想一下就落笔，快，质量略让一步。' },
medium: { title: '中', desc: '认真想一轮再落笔，速度和质量取个平衡。' },
high: { title: '高', desc: '想得最深再落笔，最慢，也最费 token。' },
};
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
}
function showApiNote(text) { const n = $('#apiNote'); n.textContent = text; n.hidden = false;}
function openApiModal() { $('#apiCardBody').hidden = false; $('#apiModal').scrollIntoView({ behavior: 'smooth', block: 'start'});}
function closeApiModal() { $('#apiCardBody').hidden = true;}
function syncApiForm() {
$('#apiBase').value = ui.api.baseUrl; $('#apiModel').value = ui.api.model; $('#apiKey').value = '';
$('#apiStyle').value = ui.api.apiStyle; $('#apiTemp').value = ui.api.temperature; $('#apiThinking').value = ui.api.thinking;
$('#apiMaxTokens').value = ui.api.maxTokens || '';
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
ui.api.temperature = parseFloat($('#apiTemp').value) || 1.0;
ui.api.thinking = $('#apiThinking').value; ui.api.maxTokens = parseInt($('#apiMaxTokens').value, 10) || null;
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

// ---------- 启动 ----------
function initSetup() {
const sel = $('#presetSelect');
sel.innerHTML = PRESETS.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
sel.value = PRESETS[0].id; fillForm(presetById(sel.value));
sel.addEventListener('change', () => fillForm(presetById(sel.value)));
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
$('#copyPromptBtn').onclick = async () => { try { await navigator.clipboard.writeText($('#dmPromptPreview').textContent); alert('已复制。');} catch { alert('复制失败，请手动全选复制。');}};
$('#backFromPromptBtn').onclick = () => showView('setup');
$('#toggleHudBtn').onclick = () => { const d = $('#hudDrawer'); d.hidden =!d.hidden;};
syncApiForm(); refreshResume();
}
document.addEventListener('DOMContentLoaded', async () => {
try { ui.engineText = await (await fetch(ENGINE_URL)).text();} catch { /* file:// 打开时 fetch 会失败，开局时再提示 */}
initSetup();
});
