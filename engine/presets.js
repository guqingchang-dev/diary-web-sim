// 预设卡带：留空。阿爸亲口定：预设不进仓库，自己填。
// 本文件只提供一个空白模板和六段时段标签，不含任何角色卡带内容。
// 玩家在首页表单里自己填：主角、首篇日期、首篇核心事件、文风、核心悖论等。
export const PRESETS = [
  {
    "id": "blank",
    "name": "空白卡带 · 自己填",
    "title": "",
    "birthDate": "",
    "identityStage": "",
    "firstDate": "",
    "firstWeekday": "",
    "firstWeather": "",
    "firstCoreTime": "",
    "firstCoreEvent": "",
    "genre": "",
    "medium": "",
    "traces": "",
    "forbidden": "",
    "protagonist": "",
    "style": "",
    "firstScenario": "",
    "evolutionTrack": "",
    "coreParadox": "",
    "tone": ""
  }
];

export const SLOT_LABELS = [
  { label: '凌晨', time: '00:00–02:00' },
  { label: '清晨', time: '02:00–08:00' },
  { label: '上午', time: '08:00–12:00' },
  { label: '中午', time: '12:00–14:00' },
  { label: '下午', time: '14:00–18:00' },
  { label: '晚上', time: '18:00–24:00' },
];

export const WEEKDAYS = ['周一','周二','周三','周四','周五','周六','周日'];

export function presetById(id){ return PRESETS.find(p=>p.id===id) || PRESETS[0]; }
