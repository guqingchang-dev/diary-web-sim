// diary-core.js — 程序结算核心，3.2.56 忠实移植自空间 server/src/engine.ts
// 原则：所有数字都在这里算，模型只写字，模型永远不改数字。
// 初始 35/35/85 Tier 0；阈值=基线+15/+30/+45（>95不生效）；
// 引爆线 Tier 0-1 且基线<50 为 R3，否则 R2；Step 0 承受单回合扣血封顶 20。
import { WEEKDAYS } from './presets.js';

export const SLOT_LABELS = [
  { label: '凌晨', time: '00:00–02:00' },
  { label: '清晨', time: '02:00–08:00' },
  { label: '上午', time: '08:00–12:00' },
  { label: '中午', time: '12:00–14:00' },
  { label: '下午', time: '14:00–18:00' },
  { label: '晚上', time: '18:00–24:00' },
];
export const SLOT_TIME = Object.fromEntries(SLOT_LABELS.map(s => [s.label, s.time]));

export function clamp(v) { return Math.max(0, Math.min(100, Math.round(v))); }
function normISO(iso) { return String(iso || '').trim().replace(/\//g, '-'); }
export function fmtDateCN(dateISO, weekday) {
  const [y = 2024, m = 1, d = 1] = normISO(dateISO).split('-').map(Number);
  return `${y}年${m}月${d}日·${weekday}`;
}
function isoToDays(iso) {
  const [y = 2024, m = 1, d = 1] = normISO(iso).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
function daysToISO(days) {
  const dt = new Date(days * 86400000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}
export function addDays(iso, span) { return daysToISO(isoToDays(iso) + span); }
export function diffDays(fromISO, toISO) { return isoToDays(toISO) - isoToDays(fromISO); }
export function weekdayFor(iso, anchorISO, anchorWeekdayIdx) {
  const diff = diffDays(anchorISO, iso);
  const idx = (((anchorWeekdayIdx + diff) % 7) + 7) % 7;
  return WEEKDAYS[idx] ?? '周六';
}
export function ageOn(iso, birthISO) {
  const [y = 2024, m = 1, d = 1] = normISO(iso).split('-').map(Number);
  const [by = 1995, bm = 1, bd = 1] = normISO(birthISO || '1995-01-01').split('-').map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}
export function computeThresholds(baselineReaction) {
  return [15, 30, 45].map(d => baselineReaction + d).filter(t => t <= 95);
}
export function computeDetonationLine(tier, baselineReaction) {
  return tier >= 2 || baselineReaction >= 50 ? 2 : 3;
}

export function initialState(config) {
  const baseline = { reaction: 35, resistance: 35, endurance: 85 };
  const anchorWeekdayIdx = Math.max(0, WEEKDAYS.indexOf(config.firstWeekday));
  return {
    version: 1, config, anchorISO: config.firstDate, anchorWeekdayIdx,
    phase: 'playing', entryNo: 1, dateISO: config.firstDate, weekday: config.firstWeekday,
    weather: config.firstWeather, tier: 0,
    reaction: 35, resistance: 35, endurance: 85,
    dReaction: 0, dResistance: 0, dEndurance: 0, baseline,
    peak: 35, thresholds: computeThresholds(35), crossed: [],
    detonationLine: computeDetonationLine(0, 35),
    turn: 0, daySlots: [], brokenBottoms: [], functionalLosses: [],
    pendingRecovery: 0, catchUpSlotLabel: null,
    backlash: [], backlashSeq: 0, echoPending: null,
    imprints: [null, null, null], lastMemory: '无', unfulfilled: [],
    storyRoot: '', segmentPull: null, unanchoredFuse: null, fuseContent: null,
    dawnSlotEmpty: false, firstSentence: null,
    coreTimeLabel: config.firstCoreTime, coreEvent: config.firstCoreEvent,
    scaleNote: `${ageOn(config.firstDate, config.birthDate)}岁｜${config.identityStage}｜常态`,
    conflictPrev: '无', lastEndingCategory: null, pendingNext: null,
    turns: [],
  };
}

// ---- X 分类（照空间 engine.ts） ----
const MANUAL_RE = /不写了|不想写了|结束记录|今天就到这|到此为止|停笔|收笔|合上日记/;
const INTERRUPT_RE = /有人进来|推门|敲门.*进|进来了|电话|来电|停电|断电|发来消息|消息.*响|门铃/;
const SOUND_RE = /脚步声|敲门声|敲了.*门|窗外异响|窗外.*(声响|动静)|异响|声响|响声|动静|风声|雨声|雷声|车声|水声|铃声|鸟叫|咯吱|沙沙|嗡嗡|震动声/;
const RATIONAL_RE = /删|划掉|涂掉|撕|改掉|别写|停下|住手|否认|不是这样|没发生|忘掉|压下去|忍住|克制|锁起来|关掉|退出|离开|躲开|躲/;
const DESCENT_RE = /承认|别装了|就是想|想要|沉沦|堕落|错下去|不回头|交出去|告诉|发给|约他|去找|打开门|留下来|别删|全都写|都写下来/;
const HEAVY_RE = /全部|彻底|狠狠|用力|撕碎|砸|每一个|一字不漏|反复|一直|死死/;
const LIGHT_RE = /一点|稍微|也许|随手|淡淡|一句|轻轻/;
function intensityOf(text) { if (HEAVY_RE.test(text)) return 'heavy'; if (LIGHT_RE.test(text)) return 'light'; return 'medium'; }
export function classifyX(raw) {
  const text = (raw || '').trim();
  if (text.startsWith('外部：') || text.startsWith('外部:')) {
    const inner = text.replace(/^外部[:：]/, '');
    if (INTERRUPT_RE.test(inner)) return { kind: 'interrupt' };
    if (SOUND_RE.test(inner)) return { kind: 'externalSound' };
    return { kind: 'external' };
  }
  if (MANUAL_RE.test(text)) return { kind: 'manual' };
  if (INTERRUPT_RE.test(text) && text.length <= 40) return { kind: 'interrupt' };
  const tier = intensityOf(text);
  if (RATIONAL_RE.test(text)) return { kind: 'rational', tier };
  if (DESCENT_RE.test(text)) return { kind: 'descent', tier };
  return { kind: 'instinct', tier };
}
export function manualEligible(s) {
  if (s.turn + 1 >= 13) return false;
  return s.entryNo === 1 ? s.turn >= 4 : s.turn >= 5;
}
export function hookClass(u) {
  if (/蝴蝶/.test(u.source)) return 'light';
  if (/选段|冲突|B\s*面|硬引子/.test(u.source)) return 'mid';
  return 'main';
}
// 未兑现的套裁减：结局/中断 > 选段冲突/B面硬引子 > 蝴蝶小变形，上限3条
export function trimUnfulfilled(list) {
  const arr = [...list];
  const rank = u => ({ main: 0, mid: 1, light: 2 })[hookClass(u)];
  arr.sort((a, b) => rank(a) - rank(b));
  return arr.slice(0, 3);
}

const X_TABLE = {
  rationalSuccess: {
    light: { reaction: -3, resistance: 6, endurance: -3 },
    medium: { reaction: -6, resistance: 8, endurance: -4 },
    heavy: { reaction: -10, resistance: 12, endurance: -6 },
  },
  instinct: {
    light: { reaction: 5, resistance: 2, endurance: -3 },
    medium: { reaction: 8, resistance: 5, endurance: -3 },
    heavy: { reaction: 12, resistance: 8, endurance: -5 },
  },
  descent: {
    light: { reaction: 10, resistance: -4, endurance: -3 },
    medium: { reaction: 15, resistance: -8, endurance: -6 },
    heavy: { reaction: 20, resistance: -12, endurance: -8 },
  },
};
function plant(s, reason) { s.backlashSeq += 1; s.backlash.push({ id: s.backlashSeq, r: 0, frozen: false, reason }); }
function checkEndings(s) {
  if (s.endurance <= 0) return { category: 'breakdown', label: '崩坏结局' };
  if (s.reaction >= 100) return { category: 'descent', label: '沉沦结局' };
  if (s.resistance >= 100) return { category: 'selfLoathing', label: '自厌结局' };
  return null;
}
function maxValueEnding(s, prefix) {
  const descent = s.reaction, selfLoathing = s.resistance, breakdown = 100 - s.endurance;
  if (descent < 50 && selfLoathing < 50 && breakdown < 50) return { category: 'rationalDown', label: `${prefix}（理智）` };
  if (breakdown >= descent && breakdown >= selfLoathing) return { category: 'breakdown', label: `${prefix}（崩坏）` };
  if (descent >= selfLoathing) return { category: 'descent', label: `${prefix}（沉沦）` };
  return { category: 'selfLoathing', label: `${prefix}（自厌）` };
}
function finishDeltas(s, info, startR, startRes, startE) {
  info.deltaReaction = s.reaction - startR;
  info.deltaResistance = s.resistance - startRes;
  info.deltaEndurance = s.endurance - startE;
  s.dReaction = info.deltaReaction; s.dResistance = info.deltaResistance; s.dEndurance = info.deltaEndurance;
}

// ---- settleTurn: Step 0→6，照空间 engine.ts，单回合 ±25 钳制只约束 Step 2 ----
export function settleTurn(prev, input) {
  const s = JSON.parse(JSON.stringify(prev));
  const info = { detonated: [], plantedReasons: [], frozeOne: false, aOutcome: null, xCategory: null, ending: null, deltaReaction: 0, deltaResistance: 0, deltaEndurance: 0, manual: false, interrupted: false, isolated: false };
  const startR = s.reaction, startRes = s.resistance, startE = s.endurance;
  const xc = input.kind === 'X' ? (input.xClass ?? classifyX(input.xText ?? '')) : undefined;

  // 前置：场外中断
  if (xc?.kind === 'interrupt') {
    info.interrupted = true;
    const lethal = checkEndings(s);
    if (lethal) { info.ending = lethal; }
    else { info.isolated = true; info.ending = maxValueEnding(s, '场外中断'); }
    finishDeltas(s, info, startR, startRes, startE);
    return { state: s, info };
  }
  // 前置：手动停笔（达标才受理，否则降格为 X 偏理智）
  if (xc?.kind === 'manual' && manualEligible(s)) {
    info.manual = true;
    if (s.backlash.length > 0) {
      const target = [...s.backlash].sort((a, b) => b.r - a.r)[0];
      s.backlash = s.backlash.filter(b => b.id !== target.id);
      s.reaction = clamp(s.reaction + 5); s.endurance = clamp(s.endurance - 10);
      info.detonated.push({ reason: target.reason });
    }
    const mv = maxValueEnding(s, '手动结算');
    info.ending = mv.category === 'rationalDown' ? { category: 'rationalDown', label: '提前收笔 · 理智' } : mv;
    finishDeltas(s, info, startR, startRes, startE);
    return { state: s, info };
  }

  // Step 0：反噬推进，承受单回合扣血封顶 20
  let step0Loss = 0;
  const survivors = [];
  for (const b of s.backlash) {
    if (b.frozen) { survivors.push({ ...b, frozen: false }); continue; }
    const nb = { ...b, r: b.r + 1 };
    if (nb.r >= s.detonationLine) {
      info.detonated.push({ reason: nb.reason });
      s.reaction = clamp(s.reaction + 5);
      const loss = Math.min(10, Math.max(0, 20 - step0Loss));
      step0Loss += loss; s.endurance = clamp(s.endurance - loss);
    } else survivors.push(nb);
  }
  s.backlash = survivors;
  info.ending = checkEndings(s);
  if (info.ending) { finishDeltas(s, info, startR, startRes, startE); return { state: s, info }; }

  // Step 2：常规结算
  let delta = { reaction: 0, resistance: 0, endurance: 0 };
  let rationalAttempt = false, rationalTier = 'medium';
  if (input.kind === 'A') { rationalAttempt = true; rationalTier = 'medium'; }
  else if (input.kind === 'B') delta = { reaction: 9, resistance: 4, endurance: -3 };
  else if (input.kind === 'C') delta = { reaction: 14, resistance: -8, endurance: -5 };
  else if (input.kind === 'STOP') delta = { reaction: 15, resistance: -5, endurance: -8 };
  else if (input.kind === 'X' && xc) {
    if (xc.kind === 'rational') { rationalAttempt = true; rationalTier = xc.tier; info.xCategory = `理智倾向·${xc.tier}`; }
    else if (xc.kind === 'instinct') { delta = X_TABLE.instinct[xc.tier]; info.xCategory = `本能倾向·${xc.tier}`; }
    else if (xc.kind === 'external') { delta = X_TABLE.instinct.medium; info.xCategory = '外部变量'; }
    else if (xc.kind === 'externalSound') { delta = { reaction: 0, resistance: 0, endurance: 0 }; info.xCategory = '外部声响'; }
    else if (xc.kind === 'descent') { delta = X_TABLE.descent[xc.tier]; info.xCategory = `沉沦倾向·${xc.tier}`; }
    else if (xc.kind === 'manual') { rationalAttempt = true; rationalTier = 'medium'; info.xCategory = '理智倾向·中（停笔未达标，惯性拖回）'; }
  }
  if (rationalAttempt) {
    const forcedFail = s.reaction >= 70;
    const success = !forcedFail && s.resistance < 80 && s.endurance > 20;
    info.aOutcome = success ? 'success' : 'failure';
    if (success) {
      delta = input.kind === 'A' ? { reaction: -6, resistance: 8, endurance: -4 } : X_TABLE.rationalSuccess[rationalTier];
      let target;
      for (const b of s.backlash) { if (b.frozen) continue; if (!target || b.r > target.r) target = b; }
      if (target) { target.frozen = true; info.frozeOne = true; }
    } else {
      delta = { reaction: 10, resistance: 12, endurance: -12 };
      plant(s, '理智压制失败'); info.plantedReasons.push('理智压制失败');
    }
  }
  // 单回合 ±25 钳制：只约束 Step 2 的常规选项变动（Step 0 已独立结算）
  delta.reaction = Math.max(-25, Math.min(25, delta.reaction));
  delta.resistance = Math.max(-25, Math.min(25, delta.resistance));
  delta.endurance = Math.max(-25, Math.min(25, delta.endurance));
  s.reaction = clamp(s.reaction + delta.reaction);
  s.resistance = clamp(s.resistance + delta.resistance);
  s.endurance = clamp(s.endurance + delta.endurance);
  if (s.reaction > s.peak) s.peak = s.reaction;
  for (const t of s.thresholds) {
    if (s.peak >= t && !s.crossed.includes(t)) {
      s.crossed.push(t); const reason = `峰值冲过阈值 ${t}`;
      plant(s, reason); info.plantedReasons.push(reason);
    }
  }
  // Step 3-5
  info.ending = checkEndings(s);
  // Step 6：第 13 回合到点收笔
  if (!info.ending && s.turn + 1 >= 13) {
    if (s.reaction < 45) info.ending = { category: 'rationalDown', label: '到点收笔(理智)' };
    else if (s.reaction <= 69) info.ending = { category: 'instinctDown', label: '到点收笔(本能)' };
    else info.ending = { category: 'descent', label: '到点收笔(沉沦)' };
  }
  finishDeltas(s, info, startR, startRes, startE);
  return { state: s, info };
}

// ---- Step 7 数学（创意文本由模型给，数字全在这里） ----
export function step7Math(s, category, opts = {}) {
  const base = s.baseline;
  let tierTo = s.tier, next = { ...base }, inherited = [], pendingRecovery = 0;
  const carryOne = () => { const first = s.backlash[0]; inherited = first ? [{ ...first, r: 0, frozen: false }] : []; };
  if (opts.interrupted) {
    if (category === 'descent' || category === 'selfLoathing' || category === 'instinctDown') carryOne();
    const nextDateISO = addDays(s.dateISO, 1);
    return { tierFrom: s.tier, tierTo: s.tier, nextBaseline: { ...base }, nextThresholds: computeThresholds(base.reaction), nextDetonationLine: computeDetonationLine(s.tier, base.reaction), inherited, inheritedText: inherited.length ? `#${inherited[0].id}(下篇重置为R0, ${inherited[0].reason})` : '无', spanDays: 1, nextDateISO, nextWeekday: weekdayFor(nextDateISO, s.anchorISO, s.anchorWeekdayIdx), pendingRecovery: 0 };
  }
  switch (category) {
    case 'descent':
      tierTo = s.tier + 1;
      next = { reaction: Math.min(65, base.reaction + 15), resistance: Math.max(10, base.resistance - 10), endurance: base.endurance };
      carryOne(); break;
    case 'selfLoathing':
      next = { reaction: base.reaction, resistance: Math.min(70, base.resistance + 15), endurance: Math.max(45, base.endurance - 10) };
      if (s.tier < 2) tierTo = s.tier + 1;
      carryOne(); break;
    case 'breakdown':
      tierTo = s.tier + 1;
      next = { reaction: Math.min(65, base.reaction + 10), resistance: base.resistance, endurance: Math.max(40, base.endurance - 15) };
      inherited = []; break;
    case 'rationalDown':
      next = { reaction: base.reaction, resistance: Math.min(70, base.resistance + 10), endurance: Math.min(85, base.endurance + 10) };
      inherited = [];
      if (opts.dawnMissed) { pendingRecovery = next.endurance - base.endurance; next = { ...next, endurance: base.endurance }; }
      break;
    case 'instinctDown':
      next = { reaction: Math.min(65, base.reaction + 8), resistance: base.resistance, endurance: Math.min(85, base.endurance + 5) };
      carryOne();
      if (opts.dawnMissed) { pendingRecovery = next.endurance - base.endurance; next = { ...next, endurance: base.endurance }; }
      break;
  }
  const spanDays = (category === 'rationalDown' || category === 'instinctDown')
    ? Math.max(2, Math.min(30, Math.round(opts.spanDays ?? 4))) : 1;
  const nextDateISO = addDays(s.dateISO, spanDays);
  return { tierFrom: s.tier, tierTo, nextBaseline: next, nextThresholds: computeThresholds(next.reaction), nextDetonationLine: computeDetonationLine(tierTo, next.reaction), inherited, inheritedText: inherited.length ? `#${inherited[0].id}(下篇重置为R0, ${inherited[0].reason})` : '无', spanDays, nextDateISO, nextWeekday: weekdayFor(nextDateISO, s.anchorISO, s.anchorWeekdayIdx), pendingRecovery };
}

// ---- 翻页：待兑现恢复一律下篇第 1 回合开始前一次性入账并清除 ----
export function advanceToNextEntry(s, pending) {
  const deferred = pending.pendingRecovery ?? 0;
  const creditedEndurance = deferred > 0 ? Math.min(85, pending.baseline.endurance + deferred) : pending.baseline.endurance;
  const baseline = deferred > 0 ? { ...pending.baseline, endurance: creditedEndurance } : pending.baseline;
  return {
    ...JSON.parse(JSON.stringify(s)),
    phase: 'slot_selection', entryNo: s.entryNo + 1,
    dateISO: pending.dateISO, weekday: pending.weekday, weather: pending.weather,
    tier: pending.tier, reaction: baseline.reaction, resistance: baseline.resistance, endurance: creditedEndurance,
    dReaction: 0, dResistance: 0, dEndurance: 0, baseline,
    peak: baseline.reaction, thresholds: computeThresholds(baseline.reaction), crossed: [],
    detonationLine: computeDetonationLine(pending.tier, baseline.reaction),
    turn: 1, daySlots: pending.seedSlots,
    brokenBottoms: pending.brokenBottoms ?? s.brokenBottoms,
    functionalLosses: pending.functionalLosses ?? s.functionalLosses,
    pendingRecovery: 0, catchUpSlotLabel: pending.catchUpSlotLabel ?? null,
    backlash: pending.inheritedBacklash, echoPending: null,
    imprints: s.imprints, lastMemory: s.lastMemory, unfulfilled: s.unfulfilled,
    storyRoot: s.storyRoot, segmentPull: null,
    unanchoredFuse: pending.unanchoredFuse ?? null, fuseContent: pending.fuseContent ?? null,
    dawnSlotEmpty: (pending.dawnSlotEmpty ?? false) && pending.spanDays === 1,
    firstSentence: null, coreTimeLabel: '待选', coreEvent: '待选',
    scaleNote: pending.scaleNote, conflictPrev: '无', pendingNext: null,
  };
}

// ---- 校验与裁剪：模型回来的创意文本，程序把关 ----
// 烙印 ≤40字 / 记忆 ≤30字 / 功能损失简记 ≤10字 / 假底简记 ≤6字
export function capText(t, n) { const s = String(t ?? '').trim(); return s.length > n ? s.slice(0, n) : s; }
export function validateImprints(list) {
  return (list || []).slice(0, 3).map(im => {
    if (!im) return null;
    return { dim: ['身体', '习惯', '认知', '环境'].includes(im.dim) ? im.dim : '认知', text: capText(im.text, 40), root: !!im.root };
  });
}
// 组装 PendingNext：数字由 step7Math 给，文本由模型给，程序校验后才入库
export function buildPendingNext(state, math, endingGen) {
  const imprints = validateImprints(endingGen.imprints);
  const functionalLosses = [...(state.functionalLosses || [])];
  const brokenBottoms = [...(state.brokenBottoms || [])];
  if (endingGen.functionalLossNote) functionalLosses.push(`T${math.tierTo}-L${functionalLosses.length + 1}${endingGen.functionalLossNote}`);
  if (endingGen.falseBottomNote) brokenBottoms.push(endingGen.falseBottomNote);
  const unfulfilled = trimUnfulfilled([
    ...(state.unfulfilled || []),
    ...((endingGen.unfulfilled || []).slice(0, 3).map(u => ({ source: String(u.source || '结局拆退路'), content: String(u.content || ''), payoff: String(u.payoff || '下篇') }))),
  ]);
  const seedSlots = (endingGen.seedSlots || []).slice(0, 6).map((sl, i) => ({
    label: SLOT_LABELS[i]?.label || sl.label || '', time: SLOT_LABELS[i]?.time || sl.time || '',
    summary: String(sl.summary || ''), isSleep: !!sl.isSleep,
  }));
  // 凌晨段为空时（+1天且上夜无场外/蝴蝶），seedSlots 凌晨段只写“无事可写”
  return {
    spanDays: math.spanDays, dateISO: math.nextDateISO, weekday: math.nextWeekday,
    weather: String(endingGen.nextWeather || '阴'), tier: math.tierTo, baseline: math.nextBaseline,
    scaleNote: String(endingGen.nextScaleNote || state.scaleNote),
    seedSlots, payOffText: '', payOffContent: null,
    unanchoredFuse: capText(endingGen.unanchoredFuse, 200), fuseContent: unfulfilled.length ? unfulfilled[0].content : null,
    dawnSlotEmpty: !!endingGen.dawnSlotEmpty,
    inheritedBacklash: math.inherited, brokenBottoms, functionalLosses,
    pendingRecovery: math.pendingRecovery, catchUpSlotLabel: null,
    _imprints: imprints, _lastMemory: capText(endingGen.lastMemory, 30),
    _unfulfilled: unfulfilled,
  };
}
export function applyEndingCreative(state, pending) {
  const s = JSON.parse(JSON.stringify(state));
  if (pending._imprints) s.imprints = pending._imprints;
  if (pending._lastMemory) s.lastMemory = pending._lastMemory;
  if (pending._unfulfilled) s.unfulfilled = pending._unfulfilled;
  s.pendingNext = pending;
  return s;
}

// ---- 防复读：新正文开头段落与上回合重复时剥掉（照空间 engine.ts） ----
function normalizeForCompare(text) { return text.replace(/[\s~[\]（）()「」“”‘’，。！？：；、,.!?:;·…—\-*_#]/g, ''); }
function bigramJaccard(a, b) {
  const grams = s => { const set = new Set(); for (let i = 0; i + 2 <= s.length; i++) set.add(s.slice(i, i + 2)); return set; };
  const A = grams(a), B = grams(b); if (!A.size || !B.size) return 0;
  let inter = 0; for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter);
}
export function stripRepeatedLead(newText, prevText) {
  if (!prevText?.trim()) return newText;
  const prevParas = prevText.split(/\n+/).map(p => normalizeForCompare(p)).filter(p => p.length >= 12);
  if (!prevParas.length) return newText;
  const isDup = np => prevParas.some(pp => {
    if (pp === np) return true;
    if (pp.includes(np) || np.includes(pp)) { const sh = Math.min(pp.length, np.length), lo = Math.max(pp.length, np.length); if (sh / lo >= 0.6) return true; }
    return bigramJaccard(np, pp) >= 0.72;
  });
  const paras = newText.split(/\n+/); let cut = 0;
  for (let i = 0; i < paras.length; i++) {
    const np = normalizeForCompare(paras[i] ?? '');
    if (np.length < 12) break;
    if (isDup(np)) { cut = i + 1; continue; } break;
  }
  if (cut === 0 || cut >= paras.length) return newText;
  const rest = paras.slice(cut).join('\n').trim();
  if (rest.length < 80) return newText;
  if (rest.length < newText.trim().length * 0.5) return newText;
  return rest;
}
export function excerptAtBoundary(text, max) {
  if (text.length <= max) return text;
  const window = text.slice(0, max);
  const marks = ['。', '！', '？', '…', '」', '”'];
  let cut = -1; for (const m of marks) cut = Math.max(cut, window.lastIndexOf(m));
  if (cut >= 80) return window.slice(0, cut + 1);
  const para = window.lastIndexOf('\n');
  if (para >= 80) return window.slice(0, para);
  return window;
}
