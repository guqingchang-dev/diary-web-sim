// 流程测试：跑真实 app.js（DOM stub + mock fetch），覆盖预设、请求体、流式、思考自定、离线开玩。
// node test/setup-flow.test.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';

// ---------- DOM stub ----------
const byId = new Map();
function makeEl(tag, id) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), id: id || '', value: '', textContent: '',
    _html: '', children: [], style: {}, hidden: false, dataset: {}, options: [],
    _attrs: new Map(), _handlers: {}, onclick: null,
    get innerHTML() { return this._html; },
    set innerHTML(v) {
      this._html = String(v ?? ''); this.children = [];
      if (this.tagName === 'SELECT') {
        this.options = [...String(v ?? '').matchAll(/<option value="([^"]*)"/g)].map(m => ({ value: m[1] }));
      }
    },
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); },
      toggle(c, f) { if (f === undefined) f = !this._s.has(c); f ? this._s.add(c) : this._s.delete(c); },
      contains(c) { return this._s.has(c); },
    },
    setAttribute(k, v) { this._attrs.set(k, String(v)); },
    getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; },
    addEventListener(t, fn) { (this._handlers[t] ||= []).push(fn); },
    dispatchEvent(ev) { (this._handlers[ev.type] || []).forEach(f => f(ev)); if (ev.type === 'click' && this.onclick) this.onclick(); },
    click() { this.dispatchEvent({ type: 'click' }); },
    appendChild(c) { this.children.push(c); return c; },
    querySelector(sel) { return sel.startsWith('#') ? (byId.get(sel.slice(1)) || makeEl('div', sel.slice(1))) : null; },
    scrollIntoView() {},
  };
  if (id) byId.set(id, el);
  return el;
}
const thinkBtns = ['off', 'auto', 'low', 'medium', 'high', 'custom'].map(t => { const b = makeEl('button'); b.dataset.think = t; return b; });
const thinkLabels = Array.from({ length: 6 }, () => makeEl('span'));
const radios = ['deepseek', 'volcengine', 'custom'].map(v => { const r = makeEl('input'); r.value = v; r.checked = v === 'custom'; return r; });
let domReady = null;
globalThis.document = {
  querySelector(sel) {
    if (sel.startsWith('#')) return byId.get(sel.slice(1)) || makeEl('div', sel.slice(1));
    if (sel === 'input[name="api-provider"]:checked') return radios.find(r => r.checked) || null;
    return null;
  },
  querySelectorAll(sel) {
    if (sel === '[data-think]') return thinkBtns;
    if (sel === '.think-labels span') return thinkLabels;
    if (sel === 'input[name="api-provider"]') return radios;
    return [];
  },
  createElement(tag) { return makeEl(tag); },
  addEventListener(t, fn) { if (t === 'DOMContentLoaded') domReady = fn; },
  getElementById(id) { return byId.get(id) || makeEl('div', id); },
};
const store = new Map();
globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
};
globalThis.__alerts = [];
globalThis.alert = (...a) => { globalThis.__alerts.push(a.join(' ')); };
globalThis.confirm = () => true;

// ---------- mock fetch ----------
const TURN = {
  mainText: 'x'.repeat(60) + '正文内容足够长，超过五十字，用于校验通过。',
  bSide: '场外切片内容足够长，超过二十个字才行，肯定够了。',
  choiceA: '改掉。', choiceB: '写细一点。', choiceC: '别收了。', choiceStop: null,
};
const TURN_JSON = JSON.stringify(TURN);
const chatSse = [
  'data: {"choices":[{"delta":{"reasoning_content":"让我想想这段怎么写……"}}]}',
  `data: {"choices":[{"delta":{"content":${JSON.stringify(TURN_JSON.slice(0, 80))}}}]}`, `data: {"choices":[{"delta":{"content":${JSON.stringify(TURN_JSON.slice(80))}}}]}`, 'data: {"choices":[{"finish_reason":"stop","delta":{}}]}',
  'data: [DONE]',
].join('\n\n') + '\n\n';
const respSse = [
  'data: {"type":"response.reasoning_summary_text.delta","delta":"让我想想这段怎么写……"}',
  `data: {"type":"response.output_text.delta","delta":${JSON.stringify(TURN_JSON.slice(0, 80))}}`, `data: {"type":"response.output_text.delta","delta":${JSON.stringify(TURN_JSON.slice(80))}}`,
  'data: {"type":"response.completed","response":{"status":"completed"}}',
].join('\n\n') + '\n\n';
const chatJson = { choices: [{ message: { content: TURN_JSON, reasoning_content: '一次返回的思考内容。' }, finish_reason: 'stop' }] };
const respJson = { output: [{ type: 'message', content: [{ type: 'output_text', text: TURN_JSON }] }, { type: 'reasoning', summary: [{ text: '一次返回的思考内容。' }] }] };
globalThis.__bodies = [];
globalThis.__modelMock = { failStream: false };
globalThis.fetch = async (url, opts) => {
  if (typeof url === 'string' && url.startsWith('./engine/')) {
    return { ok: true, text: async () => fs.readFileSync(new URL('../engine/engine-3.2.56.md', import.meta.url), 'utf8') };
  }
  const body = JSON.parse(opts.body);
  globalThis.__bodies.push({ url, body });
  if (globalThis.__modelMock.failFullOnce && body.temperature !== undefined) { globalThis.__modelMock.failFullOnce = false; throw new TypeError('Failed to fetch'); }
  if (body.stream === true) {
    if (globalThis.__modelMock.failStream) return { ok: false, status: 400, text: async () => 'stream unsupported' };
    return new Response(url.endsWith('/responses') ? respSse : chatSse);
  }
  const data = url.endsWith('/responses') ? respJson : chatJson;
  const text = JSON.stringify(data);
  return { ok: true, status: 200, text: async () => text, json: async () => data };
};

const $ = id => document.querySelector('#' + id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log('  ok', name); } else { fail++; console.log('  FAIL', name); } };
const readApi = () => JSON.parse(store.get('diary_web_sim_api_v1'));
const readPresets = () => JSON.parse(store.get('diary_web_sim_presets_v1') || '{"items":[]}').items;
const set = (id, v) => { $(id).value = v; };

await import('../app.js');
await domReady();
await sleep(50);

// ---------- 1. 模型设置：字段保存 ----------
console.log('1. 模型设置');
$('apiModal').hidden = false;
$('closeApiBtn').click(); check('关闭按钮能收起设置卡', $('apiCardBody').hidden === true);
$('openApiBtn').click(); check('打开按钮能展开设置卡', $('apiCardBody').hidden === false);
radios.find(r => r.value === 'deepseek').checked = true;
radios.find(r => r.value === 'deepseek').dispatchEvent({ type: 'change' });
check('切 DeepSeek 后接口风格行隐藏', $('apiStyleRow').hidden === true);
thinkBtns.find(b => b.dataset.think === 'custom').click();
check('思考自定档选中', $('apiThinking').value === 'custom');
check('自定档显示预算输入行', $('apiBudgetRow').hidden === false);
check('未填预算时提示可见', $('apiBudgetHint').hidden === false);
set('apiTemp', '1.3'); set('apiTopP', '0.85'); set('apiContext', '10');
set('apiReasoningBudget', '8000'); set('apiMaxTokens', '4000');
set('apiKey', 'sk-test-1');
$('saveApiBtn').click();
let api = readApi();
check('温度 1.3 存进去了', api.temperature === 1.3);
check('Top P 0.85 存进去了', api.topP === 0.85);
check('上下文数量 10 存进去了', api.contextMessages === 10);
check('推理预算 8000 存进去了', api.reasoningBudget === 8000);
check('最大 Token 4000 存进去了', api.maxTokens === 4000);
check('思考档 custom 存进去了', api.thinking === 'custom');
check('流式默认开', api.streaming === true);
check('Key 存进去了', api.apiKey === 'sk-test-1');
set('apiKey', ''); $('saveApiBtn').click();
check('Key 留空不覆盖', readApi().apiKey === 'sk-test-1');
$('amdPresetBtn').click();
check('AMD 示例填了 Base URL', $('apiBase').value === 'https://developer.amd.com.cn/radeon/api/v1');
check('AMD 示例思考是关', $('apiThinking').value === 'off');

// ---------- 2. 预设：存 5 槽、套用、点两次覆盖、删、清空 ----------
console.log('2. 预设');
const full = {
  cfgTitle: '测试日记', cfgName: '阿雪', cfgBirth: '1995-10-26', cfgStage: '刚毕业',
  cfgDate: '2017-10-26', cfgWeather: '雨', cfgCoreTime: '晚上 18:00–24:00', cfgCoreEvent: '巷子里的那件事',
  cfgGenre: '现实', cfgMedium: '手机备忘录', cfgTraces: '常删改', cfgForbidden: '不写名字',
  cfgProtagonist: '22 岁女生，刚毕业。', cfgStyle: '直白口语', cfgScenario: '雨夜，刚下班。',
  cfgTrack: '被动遭遇 → 遮掩 → 留破绽', cfgParadox: '想停又停不下来', cfgTone: '克制',
};
for (const [k, v] of Object.entries(full)) set(k, v);
$('cfgWeekday').value = '周四';
set('presetName', '测试卡一');
$('presetSlots').children[0].click();
check('空槽存入 1 张', readPresets().length === 1 && readPresets()[0].name === '测试卡一');
check('网格 1 空白 + 1 内置测试卡 + 1 用户 + 4 空槽', $('presetGrid').children.length === 7);
for (let i = 2; i <= 5; i++) { set('presetName', '测试卡' + i); $('presetSlots').children[i - 1].click(); }
check('存满 5 槽', readPresets().length === 5);
check('满了显示满槽提示', $('presetFullNote').hidden === false);
check('槽位计数 7 张卡 · 5/5', $('presetCount').textContent.includes('5/5'));
check('满槽后 5 个槽位都没有空位', [...$('presetSlots').children].every(c => !c.className.includes('slot-empty')));
// 内置测试卡：点套用进表单，校验通过，且不含成人内容词
$('presetGrid').children[1].children[2].children[0].click();
check('内置测试卡套用进表单', $('cfgName').value === '雪莉' && $('cfgDate').value === '2017-10-26' && $('cfgWeekday').value === '周四');
{
const cfg = { title: $('cfgTitle').value, name: $('cfgName').value, birthDate: $('cfgBirth').value, identityStage: $('cfgStage').value, firstDate: $('cfgDate').value, firstWeekday: $('cfgWeekday').value, firstWeather: $('cfgWeather').value, firstCoreTime: $('cfgCoreTime').value, firstCoreEvent: $('cfgCoreEvent').value, genre: $('cfgGenre').value, medium: $('cfgMedium').value, traces: $('cfgTraces').value, forbidden: $('cfgForbidden').value, protagonist: $('cfgProtagonist').value, style: $('cfgStyle').value, firstScenario: $('cfgScenario').value, evolutionTrack: $('cfgTrack').value, coreParadox: $('cfgParadox').value, tone: $('cfgTone').value };
check('内置测试卡18项全填', Object.values(cfg).every(v => String(v ?? '').trim()));
check('内置测试卡核心时段不在凌晨', !String(cfg.firstCoreTime).includes('凌晨'));
check('内置测试卡核心事件≤80字', String(cfg.firstCoreEvent).length <= 80);
const blob = Object.values(cfg).join('\n');
check('内置测试卡不含成人内容词', !/阴茎|阴蒂|阴唇|阴道|肛门|性交|自慰|勃起|射精|轮奸|下药|DSD|恶堕|重口|色情/.test(blob));
}
// 套用：改一个字段，点用户卡的套用，字段回来了
set('cfgTone', '改掉了');
$('presetGrid').children[2].children[2].children[0].click();
check('套用把表单恢复成预设', $('cfgTone').value === '克制');
// 点两次覆盖：点槽位 1 一次套用并武装，再改字段点一次覆盖
$('presetSlots').children[0].click();
check('点一次槽位武装覆盖', $('presetSlots').children[0].className.includes('slot-confirming'));
set('cfgTone', '新基调');
$('presetSlots').children[0].click();
check('点两次覆盖成功', readPresets()[0].config.tone === '新基调');
// 删除：点删除再点确认
$('presetGrid').children[2].children[2].children[2].click();
$('presetGrid').children[2].children[2].children[0].click();
check('删除后剩 4 张', readPresets().length === 4);
// 编辑：点编辑进编辑态，改名保存
$('presetGrid').children[2].children[2].children[1].click();
check('编辑态显示编辑条', $('presetEditBar').hidden === false);
set('presetName', '改名卡');
$('presetSaveEditBtn').click();
check('编辑保存改名成功', readPresets()[0].name === '改名卡');
// 清空
$('presetClearAllBtn').click();
check('清空后 0 张', readPresets().length === 0);

// ---------- 3. 只填首篇日期，离线开玩能进剧场 ----------
console.log('3. 离线开玩');
for (const k of Object.keys(full)) set(k, '');
set('cfgDate', '2017-10-26');
$('startOfflineBtn').click();
await sleep(100);
check('离线开玩进了剧场', $('viewPlay').hidden === false);
check('离线首回合已写', $('storyLog').children.length === 1);
$('backToSetupBtn').click();
check('能回开局页', $('viewSetup').hidden === false);

// ---------- 4. 流式开：chat 风格，stream:true，SSE 解析出正文与思考 ----------
console.log('4. 流式 chat');
set('apiBase', 'https://mock.example/v1'); set('apiModel', 'mock-model');
$('apiStyle').value = 'chat'; set('apiTemp', '1.3'); set('apiTopP', '0.85'); set('apiMaxTokens', '4000');
$('apiThinking').value = 'medium'; $('apiReasoningBudget').value = '';
if ($('apiStreaming').getAttribute('aria-checked') !== 'true') $('apiStreaming').click();
$('saveApiBtn').click();
globalThis.__bodies = [];
$('startApiBtn').click();
await sleep(300);
const b1 = globalThis.__bodies[0]?.body;
check('流式开时发 stream:true', b1?.stream === true);
check('温度 1.3 进请求体', b1?.temperature === 1.3);
check('Top P 0.85 进请求体', b1?.top_p === 0.85);
check('max_tokens 4000 进请求体', b1?.max_tokens === 4000);
check('thinking 开关发 enabled', b1?.thinking?.type === 'enabled');
check('中档发 reasoning_effort medium', b1?.reasoning_effort === 'medium');
check('json_object 格式要求发了', b1?.response_format?.type === 'json_object');
check('stream_options include_usage 发了', b1?.stream_options?.include_usage === true);
const log1 = $('storyLog').children[0]?.innerHTML || '';
check('SSE 解析出正文', log1.includes('正文内容足够长'));
check('SSE 解析出思考，回合留了深度思考卡', log1.includes('让我想想这段怎么写'));
check('生成完 live 面板收掉了', $('liveThink').hidden === true);

// ---------- 5. 流式关：点选项走一次返回 ----------
console.log('5. 流式关');
$('apiStreaming').click(); $('saveApiBtn').click();
check('流式开关已关', readApi().streaming === false);
globalThis.__bodies = [];
$('choiceArea').children[0].click();
await sleep(300);
const b2 = globalThis.__bodies[0]?.body;
check('流式关时发 stream:false', b2?.stream === false);
check('一次返回的思考也留下来了', ($('storyLog').children[1]?.innerHTML || '').includes('一次返回的思考内容'));
check('第二回合写出来了', $('storyLog').children.length === 2);

// ---------- 6. 思考自定：预算发出去 ----------
console.log('6. 思考自定预算');
$('apiStreaming').click(); $('saveApiBtn').click();
$('apiThinking').value = 'custom'; set('apiReasoningBudget', '8000'); $('saveApiBtn').click();
globalThis.__bodies = [];
$('startApiBtn').click();
await sleep(300);
const b3 = globalThis.__bodies[0]?.body;
check('自定档发 thinking.budget_tokens 8000', b3?.thinking?.budget_tokens === 8000);
check('自定档发 reasoning.max_tokens 8000', b3?.reasoning?.max_tokens === 8000);
check('自定档不发 reasoning_effort', !('reasoning_effort' in (b3 || {})));

// ---------- 7. responses 风格 ----------
console.log('7. responses 风格');
radios.find(r => r.value === 'custom').checked = true;
radios.find(r => r.value === 'custom').dispatchEvent({ type: 'change' });
$('apiStyle').value = 'responses'; $('apiThinking').value = 'low'; set('apiReasoningBudget', '');
$('saveApiBtn').click();
globalThis.__bodies = [];
$('startApiBtn').click();
await sleep(300);
const b4 = globalThis.__bodies[0]?.body;
check('responses input 是 system+user 数组', Array.isArray(b4?.input) && b4.input.length === 2 && b4.input[0].role === 'system');
check('responses 用 max_output_tokens', b4?.max_output_tokens === 4000);
check('responses 不发 max_tokens', !('max_tokens' in (b4 || {})));
check('responses 发 text.format json_object', b4?.text?.format?.type === 'json_object');
check('responses 低档发 reasoning.effort low', b4?.reasoning?.effort === 'low');
check('responses SSE 也解析出正文', ($('storyLog').children[0]?.innerHTML || '').includes('正文内容足够长'));

// ---------- 8. 不支持流式的接口：回退一次返回并明说 ----------
console.log('8. 流式回退');
$('apiStyle').value = 'chat'; $('saveApiBtn').click();
globalThis.__modelMock.failStream = true;
globalThis.__bodies = [];
$('startApiBtn').click();
await sleep(300);
globalThis.__modelMock.failStream = false;
check('回退后走了 stream:false 一次返回', globalThis.__bodies.some(x => x.body.stream === false));
check('回合上写明了不支持流式', ($('storyLog').children[0]?.innerHTML || '').includes('不支持流式'));

console.log(`\n${pass} passed, ${fail} failed`);
// ---------- 9. 完整请求体被拒，最小请求体重试 ----------
console.log('9. 最小请求体重试');
globalThis.__modelMock.failFullOnce = true;
globalThis.__bodies = [];
$('startApiBtn').click();
await sleep(300);
check('完整请求体被拒后重试了最小请求体', globalThis.__bodies.length >= 2 && !('temperature' in (globalThis.__bodies[1]?.body || {})) && globalThis.__bodies[1]?.body?.model === 'mock-model');
check('最小请求体重试后回合写出来了', ($('storyLog').children.at(-1)?.innerHTML || '').includes('正文内容足够长'));
check('回合上写明了最小请求体重试', ($('storyLog').children.at(-1)?.innerHTML || '').includes('最小请求'));
if (globalThis.__alerts.length) console.log('alerts:', globalThis.__alerts);
process.exit(fail ? 1 : 0);
