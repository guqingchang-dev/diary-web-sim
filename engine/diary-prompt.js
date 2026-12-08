// diary-prompt.js — 模型只出正文：程序先算好数字拼简报，模型只写字。
// 系统提示词 = 3.2.56 原文（engine-3.2.56.md，运行时 fetch）+ 卡带。
// 模型返回必须是 JSON（turnGen / endingGen），程序校验长度与格式。
import { fmtDateCN, excerptAtBoundary, SLOT_TIME} from './diary-core.js';

export function buildSystemPrompt(engineText, config) {
const cartridge = [
'', `${config.title}`, `${config.protagonist}`,
`${config.medium}`, `${config.traces}`, `${config.forbidden}`,
`${config.genre}`, `${config.style}`, `${config.style}`,
`${config.firstScenario}`, `${config.evolutionTrack}`,
`${config.coreParadox}`, `${config.tone}`,
`${config.birthDate}｜${config.firstDate} ${config.firstWeekday}·${config.firstWeather}｜${config.firstCoreTime}｜${config.firstCoreEvent}`,
].join('\n');
return `${engineText}\n\n${cartridge}\n\n你只负责写字。所有数值、阈值、Tier、时间都已由程序结算完毕并写在任务简报里，你只负责把结算事实写成血肉。绝对禁止在正文、场外切片、选项里写出任何具体数值，也禁止自行改动简报给定的事实。每次只返回一个 JSON 对象，不要输出 JSON 之外的任何文字。`;
}

export function stateBlock(s) {
const backlash = s.backlash.length === 0? '无': s.backlash.map(b => `#${b.id}(R${b.r}${b.frozen? ',冻结': ''},${b.reason})`).join('；');
const imprints = s.imprints.map((im, i) => im? `${i + 1}.${im.root? '[根]': ''}[${im.dim}]${im.text}`: `${i + 1}.无`).join(' / ');
const unfulfilled = s.unfulfilled.length === 0? '无': s.unfulfilled.map(u => `来源:${u.source}｜内容:${u.content}｜兑现:${u.payoff}`).join('；');
return [
`篇目：第${s.entryNo}篇｜日期：${fmtDateCN(s.dateISO, s.weekday)}｜天气：${s.weather}`,
`落笔进度：第 ${s.turn} 回合已写完 / 共 13 回合（落笔时段固定 00:00–02:00，不走时钟；第 13 回合到点收笔）｜Tier ${s.tier}`,
`当时核心时段：${s.coreTimeLabel}｜今夜要写的当时事件：${s.coreEvent}`,
`三轴（仅供你把握分寸，禁止写进正文）：反应 ${s.reaction}（基线 ${s.baseline.reaction} / 峰值 ${s.peak} / 阈值 ${s.thresholds.join('/') || '无'}）｜抗拒 ${s.resistance}｜承受 ${s.endurance}`,
`延迟反噬（引爆线 R${s.detonationLine}）：${backlash}｜待回响：${s.echoPending?? '无'}`,
`灵魂烙印：${imprints}（非空时，每回合必须让至少1条烙印在正文或场外切片里实际影响行为、书写或体感）`,
`上篇记忆：${s.lastMemory}`,
`故事之根：${s.storyRoot || '（尚未生成：首篇第 1 回合生成，此后每篇原样复读、不得改、不得省）'}`,
`本段牵引：${s.segmentPull?? '待选（选段锁定后生成，全篇固定）'}`,
...(s.unanchoredFuse? [`未锚定引信：${s.unanchoredFuse}（上篇埋的最紧的那颗雷，本篇随时会炸；不预先写死在某一个钟点里）`]: []),
`未兑现的套：${unfulfilled}`,
`首句锚点：${s.firstSentence?? '待写'}（只是本篇的回响坐标：仅结局的最后一句可以改写回响它，普通回合禁止拿它或任何已写句子重新开头）`,
...(s.daySlots.length? [`本篇当日六段底色：${s.daySlots.map(sl => `${sl.label} ${sl.time}：${sl.summary}`).join('；')}`]: []),
`状态刻度：${s.scaleNote}｜功能损失：${s.functionalLosses.length? s.functionalLosses.join('；'): '无'}｜已破假底：${s.brokenBottoms.length? s.brokenBottoms.join('、'): '无'}`,
`待兑现恢复：${s.pendingRecovery > 0? `承受 +${s.pendingRecovery}（尚未计入上面的承受值；下篇第 1 回合开始前一次性计入）`: '无'}`,
`上一回合冲突类型：${s.conflictPrev}（本回合必须换一种）`,
].join('\n');
}
function historyBlock(recent) {
if (!recent.length) return '（本篇尚无已写正文）';
const excerpts = recent.map(t => excerptAtBoundary(t.mainText, 450)).join('\n');
const last = recent[recent.length - 1];
const tail = last? last.mainText.split(/\n+/).filter(p => p.trim()).pop(): '';
return ['', excerpts, '', '', tail || ''].join('\n');
}
const TURN_JSON_HINT = '只返回一个 JSON 对象，字段：{"mainText":"800-1600字正文","bSide":"180-360字场外切片","choiceA":"A选项或null","choiceB":"B选项","choiceC":"C选项","choiceStop":"我停不下来或null","conflictType":"三拍完整/生理打断/删改收尾/心理卡壳","firstSentence":"首句原文或null","distortionNote":"蝴蝶变形一句或null","echoText":"门外回响一句或null","slotConflictNote":"选段冲突一句或null","storyRoot":"故事之根或null","segmentPull":"本段牵引或null"}';
const ENDING_JSON_HINT = '只返回一个 JSON 对象，字段：{"mainText":"日终结局正文","bSide":"350-650字场外切片","imprints":[{"dim":"身体/习惯/认知/环境","text":"≤40字","root":true/false},null,null],"lastMemory":"≤30字","functionalLoss":"本层功能损失或null","functionalLossNote":"≤10字简记或null","falseBottom":"本层踩穿的假底或null","falseBottomNote":"≤6字简记或null","endingActionSlot":"00:00–02:00或02:00–08:00","dawnSlept":true/false,"spanDays":1-30的整数,"unanchoredFuse":"下篇未锚定引信一句","dawnSlotEmpty":true/false,"seedSlots":[{"label":"凌晨","time":"00:00–02:00","summary":"…","isSleep":false}共6段],"nextWeather":"天气","nextScaleNote":"下篇刻度一句","unfulfilled":[{"source":"…","content":"…","payoff":"…"}最多3条]}';

export function firstTurnBrief(s, recent = []) {
return [s.config.firstScenario, '', stateBlock(s), '', '这是第1篇第1回合（本篇共13回合）。她今晚第一次坐下来回忆白天到深夜的遭遇。从第一个回忆碎片起笔，正文第一句就是本夜的首句锚点——把这第一句原文填进 firstSentence。按当前数值给出分歧点：反应<70 时给 A/B/C 三个选项（choiceStop 为 null）。storyRoot 本回合生成，segmentPull 本回合生成。', TURN_JSON_HINT, '', historyBlock(recent)].join('\n');
}
export function normalTurnBrief(s, info, playerLabel, playerText, recent, echoToUse) {
const facts = [
`玩家低语（潜意识）：${playerLabel}${playerText? `——“${playerText}”`: ''}`,
`这是本篇第 ${s.turn + 1} 回合（共 13 回合）。`,
`本回合数值变化（禁止写进正文，用身体与心理反应体现）：反应 ${info.deltaReaction >= 0? '+': ''}${info.deltaReaction}｜抗拒 ${info.deltaResistance >= 0? '+': ''}${info.deltaResistance}｜承受 ${info.deltaEndurance >= 0? '+': ''}${info.deltaEndurance}。结算后：反应 ${s.reaction}｜抗拒 ${s.resistance}｜承受 ${s.endurance}。`,
];
if (info.aOutcome === 'success') facts.push('理智这一次勉强成立：正文要写出压制/删改/回避当场起作用的痕迹，以及它在心里留下的拉扯代价' + (info.frozeOne? '；有1条潜伏的延迟反噬被暂时冻住（不要在正文里点名系统词）。': '。'));
if (info.aOutcome === 'failure') facts.push('理智压制失败：正文必须写出“想停/想删却失败、被身体或惯性接管”的全过程，并已埋下1条新的延迟反噬（不要点名系统词）。');
if (info.xCategory) facts.push(`这次低语的性质：${info.xCategory}。`);
if (info.detonated.length) facts.push(`本回合有 ${info.detonated.length} 条延迟反噬引爆。正文里必须出现一行加粗的，并对今晚已经写过的回忆细节做一次具体变形——四选一：细节对不上 / 顺序颠倒 / 多出一样东西 / 少了一样东西；把变形后的内容一句话填进 distortionNote；若涉及声音、人影或能带出门外的物件，再把那句同时填进 echoText，否则 echoText 为 null。`);
else facts.push('distortionNote 与 echoText 本回合为 null。');
if (echoToUse) facts.push(`上一回合蝴蝶变形留下的细节是：“${echoToUse}”。本回合场外切片或正文落笔层里，门外/窗外必须出现与它对应的动静（现实题材下写成幻听、疑心或听岔，不得推翻客观事实）。`);
facts.push(s.reaction >= 70? '当前反应≥70：分歧点不给 A（choiceA 为 null），必须给「我停不下来」（choiceStop 就写“我停不下来”），另给 B、C。': '当前反应<70：分歧点给 A/B/C，choiceStop 为 null。');
facts.push('firstSentence：若本篇首句锚点仍为“待写”，把本回合正文第一句原文填入；否则为 null。storyRoot 与 segmentPull 本回合都填 null。slotConflictNote：本回合实际写出的内容若与六段底色中其他时段因果冲突，按规则填一句话，否则为 null。');
return [stateBlock(s), '',...facts, '', TURN_JSON_HINT, '', historyBlock(recent), '', '续写本回合正文（800–1600字）与场外切片（180–360字），并给出下一回合的分歧点选项文本。正文必须从上一回合结尾之后接着往下写，第一个字就落在一个完整的新句子上。conflictType 填本回合实际使用的冲突类型，必须与上一回合不同。'].join('\n');
}
export function slotLockTurnBrief(s, slot, recent) {
const isRegular =!slot.isSleep && ['上午', '中午', '下午', '晚上'].includes(slot.label);
return [stateBlock(s), '', `玩家选了作为今夜的当时核心时段：${slot.summary}。本篇第 2 回合（共 13 回合），本回合不做数值结算（三轴保持不变）。`,
s.unanchoredFuse? (isRegular? `两拍切法·客观层坍缩定稿：未锚定引信（「${s.unanchoredFuse}」）就此落入本段，引信在本段正式兑现。`: `两拍切法·引信不落入本段：选中的是豁免段，未锚定引信不落入本段，改作当日暗涌底色或延续至下篇再爆。`): '',
slot.isSleep? '选中的是睡眠段：本回合展开的是梦，不是清醒事件——按做梦规则取材与收束，醒来的身体反应落进落笔层。': '',
'本回合生成填进 segmentPull：起点→关键一拍→落点，紧扣往下推进。storyRoot 本回合填 null。', TURN_JSON_HINT, '', historyBlock(recent)].filter(Boolean).join('\n');
}
export function endingBrief(s, info, math, endingLabel, recent) {
const facts = [
`本夜结局：${endingLabel}。这是本篇最后一个回合（第 ${s.turn} 回合 / 共 13 回合）。`,
`结局前三轴：反应 ${s.reaction}｜抗拒 ${s.resistance}｜承受 ${s.endurance}。Tier ${math.tierFrom} → ${math.tierTo}。`,
'A 面（正文）守介质限制：承接本回合最终输入收束日记，只写介质上留下的记录本身，写到最后一句记录原文（必须回响本篇首句锚点——改写、反写、否定它，不得原样照抄）加上介质留痕/撕裂处就戛然而止，允许短促破碎，不受 800 字下限约束。严禁在 A 面写落笔之后的身体失控与离桌退路动作，那些全部由 B 面演出。',
'B 面（350–650 字）完整演出落笔瞬间的身体失控与离桌执行退路动作，破坏程度必须与结局等级相称，不得抬高低级结局的破坏程度。',
`系统已算定：下篇基线 反应 ${math.nextBaseline.reaction}｜抗拒 ${math.nextBaseline.resistance}｜承受 ${math.nextBaseline.endurance}；时间跨度 +${math.spanDays} 天。spanDays 照填 ${math.spanDays}（紧迫续接由系统定死为 +1，理智/本能落笔由程序在 +2-7 里定，模型只抄这个数，不得改）。`,
`首句锚点（结局末句必须回响它）：${s.firstSentence?? '（本篇未记录到首句，用本篇正文第一句的意思回响）'}`,
];
return [stateBlock(s), '',...facts, '', ENDING_JSON_HINT, '', historyBlock(recent)].join('\n');
}

// ---- 解析与校验：模型回来的 JSON，程序把关 ----
export function parseModelJson(text) {
if (!text) throw new Error('模型返回为空');
let t = String(text).trim();
const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
if (fenced) t = fenced[1].trim();
const start = t.indexOf('{'), end = t.lastIndexOf('}');
if (start === -1 || end === -1 || end <= start) throw new Error('模型没有返回 JSON 对象');
return JSON.parse(t.slice(start, end + 1));
}
const cap = (v, n) => { const s = String(v?? '').trim(); return s.length > n? s.slice(0, n): s;};
export function validateTurnGen(g) {
if (!g || typeof g.mainText!== 'string' || g.mainText.length < 50) throw new Error('回合正文过短或缺失，程序打回');
if (typeof g.bSide!== 'string' || g.bSide.length < 20) throw new Error('场外切片过短或缺失，程序打回');
return {
mainText: g.mainText, bSide: g.bSide,
choiceA: g.choiceA?? null, choiceB: String(g.choiceB?? ''), choiceC: String(g.choiceC?? ''),
choiceStop: g.choiceStop?? null, conflictType: String(g.conflictType || '心理卡壳'),
firstSentence: g.firstSentence?? null, distortionNote: g.distortionNote?? null,
echoText: g.echoText?? null, slotConflictNote: g.slotConflictNote?? null,
storyRoot: g.storyRoot?? null, segmentPull: g.segmentPull?? null,
};
}
export function validateEndingGen(g) {
if (!g || typeof g.mainText!== 'string' ||!g.mainText.length) throw new Error('结局正文缺失，程序打回');
if (typeof g.bSide!== 'string' || g.bSide.length < 20) throw new Error('结局场外切片过短，程序打回');
return {
mainText: g.mainText, bSide: g.bSide,
imprints: (g.imprints || []).slice(0, 3).map(im => im? { dim: im.dim, text: cap(im.text, 40), root:!!im.root}: null),
lastMemory: cap(g.lastMemory, 30),
functionalLoss: g.functionalLoss?? null, functionalLossNote: g.functionalLossNote? cap(g.functionalLossNote, 10): null,
falseBottom: g.falseBottom?? null, falseBottomNote: g.falseBottomNote? cap(g.falseBottomNote, 6): null,
endingActionSlot: String(g.endingActionSlot || '00:00–02:00'),
dawnSlept: g.dawnSlept!== false,
spanDays: Math.max(1, Math.min(30, parseInt(g.spanDays, 10) || 1)),
unanchoredFuse: cap(g.unanchoredFuse, 200),
dawnSlotEmpty:!!g.dawnSlotEmpty,
seedSlots: (g.seedSlots || []).slice(0, 6).map(sl => ({ label: String(sl.label || ''), time: String(sl.time || ''), summary: String(sl.summary || ''), isSleep:!!sl.isSleep})),
nextWeather: String(g.nextWeather || '阴'),
nextScaleNote: String(g.nextScaleNote || ''),
unfulfilled: (g.unfulfilled || []).slice(0, 3).map(u => ({ source: String(u.source || ''), content: String(u.content || ''), payoff: String(u.payoff || '下篇')})),
};
}
// 离线草稿：程序按牵引 + 结算拼的短文，明确标注，不冒充模型正文
export function offlineDraft(state, info, playerLabel) {
const lines = [
``,
`第 ${state.entryNo} 篇第 ${state.turn + 1} 回合。${state.coreTimeLabel}，${state.coreEvent}。`,
`本回合你选了「${playerLabel}」。程序结算：反应 ${info.deltaReaction >= 0? '+': ''}${info.deltaReaction}｜抗拒 ${info.deltaResistance >= 0? '+': ''}${info.deltaResistance}｜承受 ${info.deltaEndurance >= 0? '+': ''}${info.deltaEndurance}，现为反应 ${state.reaction}｜抗拒 ${state.resistance}｜承受 ${state.endurance}，Tier ${state.tier}。`,
state.segmentPull? `本段牵引：${state.segmentPull}`: '',
info.detonated.length? `本回合 ${info.detonated.length} 条延迟反噬引爆：${info.detonated.map(d => d.reason).join('；')}。`: '',
info.aOutcome === 'failure'? '理智压制失败了，想停却没停住，又埋下一条反噬。': '',
`接上 API 后，同一存档可以继续用模型重写正文；数值、台账、日期照常推进，不受影响。`,
];
return lines.filter(Boolean).join('\n');
}
export { SLOT_TIME};
