// core.test.mjs — diary-core.js 结算单测，用 node 跑：node test/core.test.mjs
// 覆盖：A 成功/失败、反应≥70 时 A 直接失败、蝴蝶 R2/R3 引爆、Step 0 承受封顶 20、
// Step 7 四种基线、+1/+7 天日期星期、待兑现恢复只入账一次。
import assert from 'node:assert';
import { initialState, settleTurn, step7Math, advanceToNextEntry, addDays, weekdayFor, computeThresholds } from '../engine/diary-core.js';

const cfg = {
  title: '测试', name: '测试主角', birthDate: '1990-01-01', identityStage: '测试',
  firstDate: '2024-01-04', firstWeekday: '周四', firstWeather: '雨',
  firstCoreTime: '傍晚至深夜', firstCoreEvent: '测试事件', genre: '', medium: '', traces: '',
  forbidden: '', protagonist: '', style: '', firstScenario: '', evolutionTrack: '', coreParadox: '', tone: '',
};
function fresh() { const s = initialState(cfg); s.turns = []; return s; }
let n = 0; const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

// 初始值
ok('初始 35/35/85 Tier 0，阈值 50/65/80，引爆线 R3', () => {
  const s = fresh();
  assert.deepEqual([s.reaction, s.resistance, s.endurance, s.tier], [35, 35, 85, 0]);
  assert.deepEqual(s.thresholds, [50, 65, 80]);
  assert.equal(s.detonationLine, 3);
  assert.deepEqual(computeThresholds(85), []); // 100/115/130 全 >95，均不生效
  assert.deepEqual(computeThresholds(80), [95]); // 95/110/125 只有 95 生效
});
// A 成功
ok('A 成功：反应-6 抗拒+8 承受-4', () => {
  const s = fresh(); const { state, info } = settleTurn(s, { kind: 'A' });
  assert.equal(info.aOutcome, 'success');
  assert.deepEqual([state.reaction, state.resistance, state.endurance], [29, 43, 81]);
});
// A 失败（抗拒≥80）
ok('A 失败（抗拒 85）：反应+10 抗拒+12 承受-12，并埋 1 条反噬', () => {
  const s = fresh(); s.resistance = 85;
  const { state, info } = settleTurn(s, { kind: 'A' });
  assert.equal(info.aOutcome, 'failure');
  assert.deepEqual([state.reaction, state.resistance, state.endurance], [45, 97, 73]);
  assert.equal(state.backlash.length, 1);
});
// 反应≥70 时 A 直接失败
ok('反应 75 时 A 直接失败（高压禁区，不走常规判定）', () => {
  const s = fresh(); s.reaction = 75; s.peak = 75;
  const { info } = settleTurn(s, { kind: 'A' });
  assert.equal(info.aOutcome, 'failure');
});
// 蝴蝶 R3 引爆
ok('蝴蝶 R3 引爆：R2→R3，反应+5 承受-10', () => {
  const s = fresh(); s.backlash = [{ id: 1, r: 2, frozen: false, reason: '测试反噬' }]; s.backlashSeq = 1;
  const { state, info } = settleTurn(s, { kind: 'B' });
  assert.equal(info.detonated.length, 1);
  assert.equal(state.backlash.length, 0);
  // Step0: 反应+5=40，再 B +9=49；承受 85-10-3=72
  assert.equal(state.reaction, 49); assert.equal(state.endurance, 72);
});
// 蝴蝶 R2 引爆（Tier≥2）
ok('蝴蝶 R2 引爆：Tier 2 时引爆线 R2，R1→R2 即爆', () => {
  const s = fresh(); s.tier = 2; s.detonationLine = 2;
  s.backlash = [{ id: 1, r: 1, frozen: false, reason: '测试反噬' }]; s.backlashSeq = 1;
  const { info } = settleTurn(s, { kind: 'B' });
  assert.equal(info.detonated.length, 1);
});
// Step 0 承受封顶 20
ok('Step 0 承受单回合扣血封顶 20：3 条同爆只扣 20', () => {
  const s = fresh();
  s.backlash = [1, 2, 3].map(i => ({ id: i, r: 2, frozen: false, reason: `反噬${i}` })); s.backlashSeq = 3;
  const { state, info } = settleTurn(s, { kind: 'B' });
  assert.equal(info.detonated.length, 3);
  // Step0 承受 -20，再 B -3：85-23=62；反应 Step0 +15=50，再 B +9=59
  assert.equal(state.endurance, 62); assert.equal(state.reaction, 59);
});
// 冻结：A 成功冻结最接近引爆线的
ok('A 成功冻结最接近引爆线的反噬（下回合 Step 0 跳过一次）', () => {
  const s = fresh();
  s.backlash = [{ id: 1, r: 0, frozen: false, reason: 'a' }, { id: 2, r: 1, frozen: false, reason: 'b' }]; s.backlashSeq = 2;
  const { state, info } = settleTurn(s, { kind: 'A' });
  assert.equal(info.frozeOne, true);
  // Step 0 先走：R0→R1、R1→R2，均未到 R3 不爆；Step 2 A 成功冻结 R 最高的 R2 那条
  assert.equal(state.backlash.find(b => b.id === 2).frozen, true);
  assert.equal(info.detonated.length, 0);
});
// Step 7 四种
ok('Step 7 沉沦：Tier+1，反应+15（上限65），抗拒-10（下限10）', () => {
  const s = fresh(); const m = step7Math(s, 'descent');
  assert.equal(m.tierTo, 1); assert.deepEqual([m.nextBaseline.reaction, m.nextBaseline.resistance, m.nextBaseline.endurance], [50, 25, 85]);
  assert.equal(m.spanDays, 1);
});
ok('Step 7 自厌：抗拒+15（上限70），承受-10（下限45），Tier<2 则 Tier+1', () => {
  const s = fresh(); const m = step7Math(s, 'selfLoathing');
  assert.equal(m.tierTo, 1); assert.deepEqual([m.nextBaseline.resistance, m.nextBaseline.endurance], [50, 75]);
});
ok('Step 7 崩坏：Tier+1，反应+10，承受-15（下限40），不继承反噬', () => {
  const s = fresh(); const m = step7Math(s, 'breakdown');
  assert.equal(m.tierTo, 1); assert.deepEqual([m.nextBaseline.reaction, m.nextBaseline.endurance], [45, 70]);
  assert.equal(m.inherited.length, 0);
});
ok('Step 7 理智：Tier 不变，抗拒+10，承受+10（上限85）', () => {
  const s = fresh(); const m = step7Math(s, 'rationalDown');
  assert.equal(m.tierTo, 0); assert.deepEqual([m.nextBaseline.resistance, m.nextBaseline.endurance], [45, 85]);
  assert.equal(m.spanDays, 4); // 默认 +4 天（+2-7，由程序定）
});
// 日期星期
ok('日期星期：2024-01-04 周四 +1=01-05 周五，+7=01-11 周四', () => {
  assert.equal(addDays('2024-01-04', 1), '2024-01-05');
  assert.equal(weekdayFor('2024-01-05', '2024-01-04', 3), '周五');
  assert.equal(addDays('2024-01-04', 7), '2024-01-11');
  assert.equal(weekdayFor('2024-01-11', '2024-01-04', 3), '周四');
  assert.equal(addDays('2024-12-31', 1), '2025-01-01'); // 跨年进位
});
// 待兑现恢复只入账一次
ok('待兑现恢复：理智+清晨未睡时暂不进基线，下篇第 1 回合开始前一次性入账并清除', () => {
  const s = fresh(); s.baseline = { reaction: 35, resistance: 35, endurance: 70 }; s.endurance = 70;
  const m = step7Math(s, 'rationalDown', { dawnMissed: true });
  assert.equal(m.pendingRecovery, 10);
  assert.equal(m.nextBaseline.endurance, 70); // 暂不含恢复
  const pending = { spanDays: m.spanDays, dateISO: m.nextDateISO, weekday: m.nextWeekday, weather: '雨', tier: m.tierTo, baseline: m.nextBaseline, scaleNote: '70岁', seedSlots: [], unanchoredFuse: null, fuseContent: null, dawnSlotEmpty: false, inheritedBacklash: [], brokenBottoms: [], functionalLosses: [], pendingRecovery: m.pendingRecovery, catchUpSlotLabel: null };
  const ns = advanceToNextEntry(s, pending);
  assert.equal(ns.endurance, 80); assert.equal(ns.baseline.endurance, 80); assert.equal(ns.pendingRecovery, 0);
});
// 场外中断隔离
ok('场外中断隔离：Tier 不变、基线不变、跨度 +1', () => {
  const s = fresh(); const m = step7Math(s, 'descent', { interrupted: true });
  assert.equal(m.tierTo, 0); assert.deepEqual(m.nextBaseline, { reaction: 35, resistance: 35, endurance: 85 }); assert.equal(m.spanDays, 1);
});
console.log(`\n全部 ${n} 组断言通过。`);
