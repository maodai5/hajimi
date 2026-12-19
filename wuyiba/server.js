// 炸毛对决 · 服务器 v6
// 2人经典 / 3人大乱斗 / 4人身份局 —— 全模式轮流出招响应制 + 随机事件
// 用法：node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3210;
const ROUND_TIME = 30;      // 出招倒计时
const RESP_TIME = 10;       // 被攻击者的响应倒计时
const PICK_TIME = 25;       // 选牌倒计时（放宽，留时间读卡）
const QI_PER_HISS = 40;
const QI_PER_HISS_BOHE = 55;
const ATK_BASE = 7;
const ATK_BASE_WULI = 10;
const QI_FACTOR = 0.4;
const DODGE_RATE = 0.3;     // 闪避基础成功率 30%
const DODGE_QI_AUTO = 70;   // 气势 > 70 必闪
const DODGE_RATE_NONGWU = 0.15; // 浓雾事件：闪避一律 15%
const GRUDGE_BONUS = 4;     // 记仇每层 +4
const DOZE_HEAL = 10;       // 发呆回血
const DOZE_HEAL_ZHUANGSI = 20; // 装死艺术家：发呆回血翻倍
const MAX_HP = 100, MAX_QI = 100;
const LORD_HP_BONUS = 10;   // 家养猫（主公）血量加成
const MAX_CARDS = 3;
const CARD_ROUNDS = [1, 4, 7];
const EVENT_START_ROUND = 10; // 从第 10 轮起，每 3 轮换一个随机事件

// ================= 牌库 =================
const CARDS = [
  { id: 'cengceng', name: '猫猫蹭蹭', type: '趣味向', desc: '每回合开始回 2 血', short: '每回合 +2 血' },
  { id: 'pangruo', name: '胖若两猫', type: '趣味向', desc: '血量上限 +20，并立刻获得 20 血', short: '血上限 +20' },
  { id: 'jiuming', name: '九条命', type: '趣味向', desc: '第一次被打趴时以 10 血原地复活（一局一次）', short: '首次趴下 → 复活' },
  { id: 'weiba', name: '尾巴充电', type: '趣味向', desc: '每回合结束气势 +5', short: '每回合气势 +5' },
  { id: 'bohe', name: '猫薄荷', type: '趣味向', desc: '哈气获得气势 40 → 55', short: '哈气势 40 → 55' },
  { id: 'zhuangsi', name: '装死艺术家', type: '趣味向', desc: '发呆回血 10 → 20', short: '发呆回血 ×2' },
  { id: 'maoci', name: '毛刺护体', type: '干扰向', desc: '受到攻击时反弹 30% 伤害', short: '受击反伤 30%' },
  { id: 'dadao', name: '气势大盗', type: '干扰向', desc: '哈气时顺走气势最高者 15 气势', short: '哈气偷 15 气势' },
  { id: 'yinyang', name: '阴阳怪气', type: '干扰向', desc: '其他猫的回血效果减半', short: '对面回血减半' },
  { id: 'wuli', name: '物理超度', type: '干扰向', desc: '攻击基础伤害 7 → 10', short: '攻击基础 +3' },
  { id: 'qiangpao', name: '抢跑', type: '干扰向', desc: '拿到牌立刻获得 40 气势', short: '立刻 +40 气势' },
  { id: 'jichou', name: '记仇小本本', type: '干扰向', desc: '每次被攻击命中后，你的下一次攻击伤害 +4（可叠加）', short: '被打 → 攻击 +4' },
];
const ARCH_CARDS = {  // 流派 → 卡牌（只用于发牌保底，不广播）
  baozhan: ['bohe', 'qiangpao', 'weiba'],
  shanbi: ['bohe', 'qiangpao', 'weiba'],
  jichou: ['jichou', 'maoci', 'jiuming'],
  naicat: ['cengceng', 'zhuangsi', 'pangruo'],
  xiaotou: ['dadao', 'bohe'],
};

// ================= 随机事件池（第 10 轮起每 3 轮换一个） =================
const EVENTS = [
  { id: 'qixuetao', name: '气血潮', kind: '增益', desc: '每只猫回合结束时自己回 15 血' },
  { id: 'dafengtian', name: '大风天', kind: '增益', desc: '攻击伤害 +50%' },
  { id: 'jifeng', name: '猫薄荷季风', kind: '增益', desc: '哈气获得的气势 +50%' },
  { id: 'nengliang', name: '能量涌动', kind: '增益', desc: '闪避成功率 30% → 55%' },
  { id: 'huixiang', name: '回响', kind: '增益', desc: '所有回血效果翻倍' },
  { id: 'duokuai', name: '大快朵颐', kind: '增益', desc: '发呆回血额外 +8' },
  { id: 'jixun', name: '猫猫特训营', kind: '增益', desc: '每只猫回合开始时自己气势 +15' },
  { id: 'cangshi', name: '藏食日', kind: '增益', desc: '事件出现时所有猫立刻回 25 血' },
  { id: 'guomin', name: '猫毛过敏', kind: '减益', desc: '每只猫回合开始时自己 -5 血' },
  { id: 'nifeng', name: '逆风局', kind: '减益', desc: '攻击伤害 -30%' },
  { id: 'nongwu', name: '浓雾', kind: '减益', desc: '闪避成功率一律 15%（必闪失效）' },
  { id: 'fuzao', name: '心浮气躁', kind: '减益', desc: '每只猫回合结束时自己气势 -30' },
  { id: 'zhongli', name: '重力异常', kind: '减益', desc: '气势不增加攻击伤害' },
  { id: 'hongdeng', name: '哈气哑火', kind: '减益', desc: '哈气获得的气势减半' },
  { id: 'huoguo', name: '猫爪火锅', kind: '减益', desc: '攻击会烫到嘴——攻击者自己受 45% 反伤' },
  { id: 'manyue', name: '满月之夜', kind: '中立', desc: '闪避成功时额外 +15 气势' },
  { id: 'liuxing', name: '流星猫雨', kind: '中立', desc: '天降流星，攻击无法被闪避（必闪失效）' },
  { id: 'xianyu', name: '咸鱼翻身', kind: '中立', desc: '事件出现时血量最低的猫立刻 +30 气势' },
];
const EVENT_MAP = Object.fromEntries(EVENTS.map(e => [e.id, e]));

const rooms = new Map();

function genCode() { let c; do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c)); return c; }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function cap(v, m) { return Math.max(0, Math.min(m, v)); }

const CAT_IDS = [1, 2, 3, 4];

function newPlayer(id, arch, cat) {
  const seatNum = parseInt((id || '').replace('M', ''), 10) || 1;
  return {
    id,
    name: ({ M1: '1号猫', M2: '2号猫', M3: '3号猫', M4: '4号猫' })[id] || id,
    res: null,
    arch: arch && ARCH_CARDS[arch] ? arch : '',
    cat: CAT_IDS.includes(cat) ? cat : (CAT_IDS[(seatNum - 1) % 4]),
    role: null, alive: true,
    hp: MAX_HP, hpMax: MAX_HP, qi: 0,
    cards: [], applied: {}, jiumingUsed: false, grudge: 0,
  };
}

function createRoom(arch, cat) {
  const code = genCode();
  const room = {
    code, kind: 'lobby',            // lobby | classic | multi
    seats: ['M1'],                  // 加入顺序即座次
    players: { M1: newPlayer('M1', arch, cat) },
    mode: 0, phase: 'lobby',
    round: 0, activeId: null, resp: null, afterPickId: null,
    eventId: null, eventRound: 0,
    actionPicks: {}, cardPicks: {}, offer: {}, refreshed: {},
    timer: null, timeLeft: 0, winner: null,
  };
  room.players.M1.joined = true;
  rooms.set(code, room);
  return room;
}

function send(res, msg) { try { res.write('data: ' + JSON.stringify(msg) + '\n\n'); } catch (e) {} }
function broadcast(room, msg) { room.seats.forEach(id => { const p = room.players[id]; if (p && p.res) send(p.res, msg); }); }
function hasC(p, id) { return p.cards.includes(id); }
function othersAlive(room, p) { return room.seats.map(i => room.players[i]).filter(x => x.alive && x.id !== p.id); }
function yinyangAgainst(room, p) { return othersAlive(room, p).some(x => hasC(x, 'yinyang')); }

// ================= 事件效果计算 =================
function atkDamage(room, p) {
  const base = hasC(p, 'wuli') ? ATK_BASE_WULI : ATK_BASE;
  let dmg = base + (room.eventId === 'zhongli' ? 0 : p.qi * QI_FACTOR) + p.grudge * GRUDGE_BONUS;
  if (room.eventId === 'dafengtian') dmg *= 1.5;
  if (room.eventId === 'nifeng') dmg *= 0.7;
  return Math.max(1, Math.round(dmg));
}
function dodgeInfo(room, T) {
  const fog = room.eventId === 'nongwu';
  if (room.eventId === 'liuxing') return { rate: 0, guaranteed: false }; // 流星猫雨：无法闪避
  return {
    rate: fog ? DODGE_RATE_NONGWU : (room.eventId === 'nengliang' ? DODGE_RATE + 0.25 : DODGE_RATE),
    guaranteed: !fog && T.qi > DODGE_QI_AUTO,
  };
}
function healAmount(room, p, base) {
  let amt = base;
  if (room.eventId === 'huixiang') amt *= 2;
  if (room.eventId === 'duokuai' && base >= DOZE_HEAL) amt += 8; // 大快朵颐只加成发呆回血
  if (yinyangAgainst(room, p)) amt = Math.ceil(amt / 2);
  return Math.max(0, Math.min(p.hpMax - p.hp, Math.round(amt)));
}
function dozeBase(room, p) {
  return (hasC(p, 'zhuangsi') ? DOZE_HEAL_ZHUANGSI : DOZE_HEAL);
}
function maybeRollEvent(room) {
  if (room.round < EVENT_START_ROUND || (room.round - EVENT_START_ROUND) % 3 !== 0) return;
  const pool = EVENTS.filter(e => e.id !== room.eventId);
  const ev = pool[Math.floor(Math.random() * pool.length)];
  room.eventId = ev.id;
  room.eventRound = room.round;
  // 一次性效果：事件登场瞬间结算
  const fx = [];
  if (ev.id === 'cangshi') {
    room.seats.forEach(id => {
      const p = room.players[id];
      if (!p.alive) return;
      const gain = healAmount(room, p, 25);
      if (gain > 0) { p.hp += gain; fx.push({ type: 'heal', side: id, gain, event: '藏食日' }); }
    });
  } else if (ev.id === 'xianyu') {
    const alive = room.seats.map(i => room.players[i]).filter(p => p.alive);
    const low = Math.min(...alive.map(p => p.hp));
    alive.filter(p => p.hp === low).forEach(p => {
      p.qi = cap(p.qi + 30, MAX_QI);
      fx.push({ type: 'xianyu', side: p.id, gain: 30 });
    });
  }
  broadcast(room, { type: 'event', event: ev, until: room.round + 2, state: pub(room), events: fx });
}

function pub(room) {
  const over = room.phase === 'over';
  return {
    kind: room.kind, phase: room.phase, mode: room.mode,
    hostId: room.seats[0],
    round: room.round, activeId: room.activeId,
    resp: room.resp ? { attacker: room.resp.attacker, target: room.resp.target } : null,
    winner: room.winner,
    event: room.eventId,
    eventInfo: room.eventId ? { ...(EVENT_MAP[room.eventId] || {}), left: room.eventRound ? room.eventRound + 2 - room.round : 0 } : null,
    picked: Object.fromEntries(room.seats.map(id => [id, !!room.actionPicks[id]])),
    players: room.seats.map(id => {
      const p = room.players[id];
      let role = null;
      if (p.role === 'lord') role = 'lord';           // 主公明置
      else if (over && p.role) role = p.role;          // 结束后全部亮明
      return { id, name: p.name, alive: p.alive, hp: p.hp, hpMax: p.hpMax, qi: p.qi, cards: [...p.cards], grudge: p.grudge, role, offline: !p.res, cat: p.cat };
    }),
  };
}

function makeOffer(room, id, excludeIds) {
  const p = room.players[id];
  let pool = CARDS.filter(c => !p.cards.includes(c.id) && !(excludeIds || []).includes(c.id));
  const offer = [];
  const archPool = p.arch && ARCH_CARDS[p.arch] ? pool.filter(c => ARCH_CARDS[p.arch].includes(c.id)) : [];
  if (archPool.length) {
    const pick = archPool[Math.floor(Math.random() * archPool.length)];
    offer.push(pick);
    pool = pool.filter(c => c.id !== pick.id);
  }
  shuffle(pool);
  while (offer.length < 3 && pool.length) offer.push(pool.pop());
  return offer.map(c => ({ ...c }));
}

// ================= 选牌阶段（双模式共用） =================
function startPickPhase(room) {
  room.phase = 'picking';
  room.cardPicks = {}; room.refreshed = {}; room.offer = {};
  room.seats.forEach(id => {
    const p = room.players[id];
    if (p.alive && p.cards.length < MAX_CARDS && CARDS.some(c => !p.cards.includes(c.id))) {
      room.offer[id] = makeOffer(room, id);
    }
  });
  room.timeLeft = PICK_TIME;
  clearInterval(room.timer);
  broadcast(room, { type: 'offer', offers: room.offer, picked: {}, refreshed: room.refreshed, time: PICK_TIME, round: room.round, state: pub(room) });
  room.timer = setInterval(() => {
    room.timeLeft--;
    if (room.timeLeft <= 0) {
      room.seats.forEach(id => {
        if (room.offer[id] && room.offer[id].length && !room.cardPicks[id]) room.cardPicks[id] = room.offer[id][0].id;
      });
      finishPicks(room);
    } else broadcast(room, { type: 'tick', t: room.timeLeft });
  }, 1000);
}

function finishPicks(room) {
  clearInterval(room.timer);
  room.seats.forEach(id => {
    const p = room.players[id];
    const c = room.cardPicks[id];
    if (!c || !p.alive) return;
    p.cards.push(c);
    if (c === 'qiangpao' && !p.applied.qiangpao) { p.applied.qiangpao = true; p.qi = cap(p.qi + 40, MAX_QI); }
    if (c === 'pangruo' && !p.applied.pangruo) { p.applied.pangruo = true; p.hpMax += 20; p.hp = Math.min(p.hpMax, p.hp + 20); }
  });
  room.offer = {};
  beginTurn(room, room.afterPickId);
}

// ================= 开局 =================
function startGame(room) {
  const joined = room.seats.filter(id => room.players[id].joined);
  room.seats.forEach(id => {
    const p = room.players[id];
    p.role = null; p.alive = true; p.hp = MAX_HP; p.hpMax = MAX_HP; p.qi = 0;
    p.cards = []; p.applied = {}; p.jiumingUsed = false; p.grudge = 0;
  });
  room.winner = null; room.round = 0; room.activeId = null; room.resp = null; room.afterPickId = null;
  room.eventId = null; room.eventRound = 0;
  room.actionPicks = {}; room.cardPicks = {}; room.offer = {}; room.refreshed = {};
  clearInterval(room.timer);

  if (joined.length === 2) {
    room.kind = 'classic'; room.mode = 2;
    room.afterPickId = room.seats[0];
  } else {
    room.kind = 'multi'; room.mode = joined.length;
    if (room.mode === 4) {
      const roles = shuffle(['lord', 'loyal', 'rebel', 'rebel']);
      joined.forEach((id, i) => { room.players[id].role = roles[i]; });
      const lordId = joined.find(id => room.players[id].role === 'lord');
      const lp = room.players[lordId];
      lp.hpMax += LORD_HP_BONUS; lp.hp = lp.hpMax;
      room.afterPickId = lordId;
    } else {
      joined.forEach(id => { room.players[id].role = 'solo'; });
      room.afterPickId = room.seats[0];
    }
  }
  broadcast(room, { type: 'started', kind: room.kind, mode: room.mode, state: pub(room) });
  room.seats.forEach(id => {
    const p = room.players[id];
    if (p.res) send(p.res, { type: 'your_role', role: p.role });
  });

  room.round = 1;
  startPickPhase(room);
}

function resetToLobby(room) {
  clearInterval(room.timer);
  room.kind = 'lobby'; room.phase = 'lobby'; room.mode = 0; room.winner = null;
  room.round = 0; room.activeId = null; room.resp = null; room.afterPickId = null;
  room.eventId = null; room.eventRound = 0;
  room.actionPicks = {}; room.cardPicks = {}; room.offer = {}; room.refreshed = {};
  room.seats.forEach(id => {
    const p = room.players[id];
    p.role = null; p.alive = true; p.hp = MAX_HP; p.hpMax = MAX_HP; p.qi = 0;
    p.cards = []; p.applied = {}; p.jiumingUsed = false; p.grudge = 0;
  });
  broadcast(room, { type: 'lobby', state: pub(room) });
}

// ================= 通用结算辅助 =================
function lethal(room, p, events) {
  if (p.hp > 0 || !p.alive) return;
  if (hasC(p, 'jiuming') && !p.jiumingUsed) {
    p.jiumingUsed = true; p.hp = 10;
    events.push({ type: 'revive', side: p.id });
  } else {
    p.alive = false;
    events.push({ type: 'death', side: p.id });
  }
}

// ================= 多人（轮流出招响应制，经典双人同样走这套引擎） =================
function beginTurn(room, pid) {
  const p = room.players[pid];
  if (!p || !p.alive) { multiNext(room, pid); return; }
  room.activeId = pid;
  room.turnPtr = room.seats.indexOf(pid);
  room.phase = 'choosing';
  room.timeLeft = ROUND_TIME;
  const events = [];
  // 事件：回合开始结算
  if (room.eventId === 'guomin' && p.alive && p.hp > 1) {
    const dot = Math.min(5, p.hp - 1);
    p.hp -= dot;
    events.push({ type: 'dot', side: pid, dmg: dot, event: '猫毛过敏' });
  }
  if (room.eventId === 'jixun' && p.alive && p.qi < MAX_QI) {
    const gain = Math.min(15, MAX_QI - p.qi);
    p.qi += gain;
    events.push({ type: 'jixun', side: pid, gain });
  }
  if (hasC(p, 'cengceng')) {
    const gain = healAmount(room, p, 2);
    if (gain > 0) {
      p.hp += gain;
      events.push({ type: 'heal', side: pid, gain, silent: true });
    }
  }
  broadcast(room, { type: 'turn', activeId: pid, time: ROUND_TIME, state: pub(room), events });
  clearInterval(room.timer);
  room.timer = setInterval(() => {
    room.timeLeft--;
    if (room.timeLeft <= 0) { clearInterval(room.timer); multiDoze(room); }
    else broadcast(room, { type: 'tick', t: room.timeLeft });
  }, 1000);
  if (!p.res) {
    // 掉线的玩家：短暂展示后自动发呆
    setTimeout(() => { if (room.phase === 'choosing' && room.activeId === pid && !room.players[pid].res) multiDoze(room); }, 1200);
  }
}

function multiDoze(room) {
  if (room.phase !== 'choosing') return;
  room.phase = 'settling';
  clearInterval(room.timer);
  const p = room.players[room.activeId];
  const events = [{ type: 'doze', side: p.id }];
  const gain = healAmount(room, p, dozeBase(room, p));
  if (gain > 0) {
    p.hp += gain;
    events.push({ type: 'heal', side: p.id, gain, silent: true });
  }
  endTurnCommon(room, p, events);
}

function endTurnCommon(room, actor, events) {
  if (actor.alive && hasC(actor, 'weiba')) {
    const before = actor.qi;
    actor.qi = cap(before + 5, MAX_QI);
    if (actor.qi > before) events.push({ type: 'charge', side: actor.id, gain: actor.qi - before, qi: actor.qi });
  }
  // 事件：回合结束结算
  if (actor.alive && room.eventId === 'qixuetao') {
    const gain = healAmount(room, actor, 15);
    if (gain > 0) { actor.hp += gain; events.push({ type: 'heal', side: actor.id, gain, event: '气血潮', silent: true }); }
  }
  if (actor.alive && room.eventId === 'fuzao' && actor.qi > 0) {
    const loss = Math.min(30, actor.qi);
    actor.qi -= loss;
    events.push({ type: 'fuzao', side: actor.id, loss });
  }
  broadcast(room, { type: 'settle', events, state: pub(room) });
  setTimeout(() => { if (room.phase === 'settling') multiNext(room, actor.id); }, 1800);
}

function multiNext(room, fromId) {
  const n = room.seats.length;
  const startIdx = room.seats.indexOf(fromId);
  let nextId = null, wrapped = false;
  for (let i = 1; i <= n; i++) {
    const idx = (startIdx + i) % n;
    const cand = room.players[room.seats[idx]];
    if (cand.alive) { nextId = room.seats[idx]; wrapped = idx <= startIdx; break; }
  }
  if (!nextId) return;
  if (wrapped) {
    room.round++;
    maybeRollEvent(room);
  }
  if (wrapped && CARD_ROUNDS.includes(room.round)) {
    const anyEligible = room.seats.some(id => {
      const p = room.players[id];
      return p.alive && p.cards.length < MAX_CARDS && CARDS.some(c => !p.cards.includes(c.id));
    });
    if (anyEligible) { room.afterPickId = nextId; startPickPhase(room); return; }
  }
  beginTurn(room, nextId);
}

function victoryCheck(room) {
  if (room.kind === 'classic') {
    const alive = room.seats.map(i => room.players[i]).filter(p => p.alive);
    if (alive.length === 0) return 'draw';
    if (alive.length === 1) return alive[0].id;
    return null;
  }
  if (room.kind !== 'multi') return null;
  const alive = room.seats.map(i => room.players[i]).filter(p => p.alive);
  if (room.mode === 4) {
    const lordId = room.seats.find(id => room.players[id].role === 'lord');
    const lord = room.players[lordId];
    if (lord && !lord.alive) return 'rebel';
    const rebels = room.seats.map(i => room.players[i]).filter(p => p.role === 'rebel');
    if (rebels.length && rebels.every(p => !p.alive)) return 'lord';
    return null;
  }
  if (room.mode === 3) return alive.length === 1 ? alive[0].id : null;
  return null;
}

function gameOver(room, winner) {
  room.phase = 'over'; room.winner = winner;
  clearInterval(room.timer);
  broadcast(room, { type: 'over', winner, state: pub(room) });
}

function resolveAttack(room, dodge) {
  if (room.phase !== 'responding') return;
  clearInterval(room.timer);
  room.phase = 'settling';
  const r = room.resp; room.resp = null;
  const A = room.players[r.attacker], T = room.players[r.target];
  const events = [];
  const di = dodgeInfo(room, T);
  const success = dodge && (di.guaranteed || Math.random() < di.rate);
  if (dodge) events.push({ type: 'dodge', side: T.id, success, guaranteed: di.guaranteed });
  if (success && room.eventId === 'manyue') {
    T.qi = cap(T.qi + 15, MAX_QI);
    events.push({ type: 'manyue', side: T.id, gain: 15 });
  }
  if (success) {
    events.push({ type: 'atk', side: A.id, target: T.id, dmg: 0, dodged: true, grudge: r.grudge });
  } else {
    T.hp = Math.max(0, T.hp - r.dmg);
    T.grudge += 1;
    let reflect = 0;
    if (hasC(T, 'maoci') && r.dmg > 0) {
      reflect = Math.max(1, Math.round(r.dmg * 0.3));
      A.hp = Math.max(0, A.hp - reflect);
    }
    // 猫爪火锅：攻击会被烫，攻击者自己受 45% 反伤
    let burn = 0;
    if (room.eventId === 'huoguo' && r.dmg > 0 && A.alive) {
      burn = Math.max(1, Math.round(r.dmg * 0.45));
      A.hp = Math.max(0, A.hp - burn);
      events.push({ type: 'burn', side: A.id, dmg: burn, event: '猫爪火锅' });
    }
    events.push({ type: 'atk', side: A.id, target: T.id, dmg: r.dmg, reflect, grudge: r.grudge });
    lethal(room, T, events);
    if ((reflect > 0 || burn > 0) && A.hp <= 0) lethal(room, A, events);
  }
  const winner = victoryCheck(room);
  if (winner) { broadcast(room, { type: 'settle', events, state: pub(room) }); gameOver(room, winner); return; }
  endTurnCommon(room, A, events);
}

// ================= HTTP =================
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;

  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    return;
  }

  // 猫猫立绘等静态资源（仅限 assets 目录）
  if (p.startsWith('/assets/')) {
    const file = path.normalize(path.join(__dirname, p));
    if (!file.startsWith(path.join(__dirname, 'assets'))) { res.writeHead(403); res.end(); return; }
    try {
      const data = fs.readFileSync(file);
      const mime = p.endsWith('.png') ? 'image/png' : p.endsWith('.jpg') ? 'image/jpeg' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' });
      res.end(data);
    } catch (e) { res.writeHead(404); res.end('not found'); }
    return;
  }

  if (p === '/api/create') {
    const body = await readBody(req);
    const room = createRoom(body.arch, body.cat);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, room: room.code, player: 'M1' }));
    return;
  }

  if (p === '/api/join') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room) { res.end(JSON.stringify({ ok: false, err: '房间不存在，检查一下房间码' })); return; }
    if (room.phase !== 'lobby') { res.end(JSON.stringify({ ok: false, err: '这局已经开打了，等下一局吧' })); return; }
    if (room.seats.length >= 4) { res.end(JSON.stringify({ ok: false, err: '房间满员了（最多 4 只猫）' })); return; }
    const id = 'M' + (room.seats.length + 1);
    const pl = newPlayer(id, body.arch, body.cat);
    pl.joined = true;
    room.players[id] = pl;
    room.seats.push(id);
    broadcast(room, { type: 'lobby', state: pub(room) });
    res.end(JSON.stringify({ ok: true, room: room.code, player: id }));
    return;
  }

  if (p === '/api/set_cat') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    const pid = body.player;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room || !room.players[pid]) { res.end(JSON.stringify({ ok: false, err: 'bad request' })); return; }
    if (room.phase !== 'lobby') { res.end(JSON.stringify({ ok: false, err: '开打后不能换猫了' })); return; }
    if (!CAT_IDS.includes(body.cat)) { res.end(JSON.stringify({ ok: false, err: '没有这只猫' })); return; }
    room.players[pid].cat = body.cat;
    broadcast(room, { type: 'lobby', state: pub(room) });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/start') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room) { res.end(JSON.stringify({ ok: false, err: 'bad request' })); return; }
    if (body.player !== room.seats[0]) { res.end(JSON.stringify({ ok: false, err: '只有房主能开战' })); return; }
    if (room.phase !== 'lobby') { res.end(JSON.stringify({ ok: false, err: '已经在打了' })); return; }
    const joined = room.seats.filter(id => room.players[id].joined);
    if (joined.length < 2) { res.end(JSON.stringify({ ok: false, err: '至少要 2 只猫才能开战' })); return; }
    startGame(room);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/pick_card') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    const pid = body.player;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room || !room.players[pid]) { res.end(JSON.stringify({ ok: false, err: 'bad request' })); return; }
    const cardId = String(body.card || '');
    if (room.phase !== 'picking' || room.cardPicks[pid] || !(room.offer[pid] || []).some(c => c.id === cardId)) {
      res.end(JSON.stringify({ ok: false, err: '现在不能选牌' })); return;
    }
    room.cardPicks[pid] = cardId;
    broadcast(room, { type: 'card_picked', side: pid, picked: Object.fromEntries(Object.keys(room.offer).map(k => [k, !!room.cardPicks[k]])), state: pub(room) });
    res.end(JSON.stringify({ ok: true }));
    if (Object.keys(room.offer).every(k => room.cardPicks[k])) finishPicks(room);
    return;
  }

  if (p === '/api/refresh_card') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    const pid = body.player;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room || !room.players[pid]) { res.end(JSON.stringify({ ok: false, err: 'bad request' })); return; }
    if (room.phase !== 'picking' || room.refreshed[pid] || room.cardPicks[pid] || !room.offer[pid]) {
      res.end(JSON.stringify({ ok: false, err: '已经刷新过了' })); return;
    }
    room.refreshed[pid] = true;
    const exclude = room.seats.filter(x => x !== pid).flatMap(x => (room.offer[x] || []).map(c => c.id));
    room.offer[pid] = makeOffer(room, pid, exclude);
    broadcast(room, { type: 'offer', offers: room.offer, picked: Object.fromEntries(Object.keys(room.offer).map(k => [k, !!room.cardPicks[k]])), refreshed: room.refreshed, time: Math.ceil(room.timeLeft), round: room.round, state: pub(room) });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/action') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    const pid = body.player;
    const act = body.action;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room || !room.players[pid]) { res.end(JSON.stringify({ ok: false, err: 'bad request' })); return; }
    const me = room.players[pid];

    // 多人 / 经典（同一套轮流出招引擎）
    if (room.phase !== 'choosing' || room.activeId !== pid || !['atk', 'hiss', 'doze'].includes(act)) {
      res.end(JSON.stringify({ ok: false, err: '现在轮不到你出招' })); return;
    }
    if (act === 'atk') {
      let target = String(body.target || '');
      if (room.kind === 'classic') target = room.seats.find(x => x !== pid); // 经典模式对手唯一
      const T = room.players[target];
      if (!T || !T.alive || target === pid) { res.end(JSON.stringify({ ok: false, err: '选个活着的对手再攻击' })); return; }
      const grudge = me.grudge * GRUDGE_BONUS;
      const dmg = atkDamage(room, me);
      me.qi = 0; me.grudge = 0;
      room.resp = { attacker: pid, target, dmg, grudge };
      room.phase = 'responding';
      room.timeLeft = RESP_TIME;
      clearInterval(room.timer);
      broadcast(room, { type: 'respond', attacker: pid, target, dmg, time: RESP_TIME, state: pub(room) });
      room.timer = setInterval(() => {
        room.timeLeft--;
        if (room.timeLeft <= 0) { clearInterval(room.timer); resolveAttack(room, false); }
        else broadcast(room, { type: 'tick', t: room.timeLeft });
      }, 1000);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (act === 'hiss') {
      room.phase = 'settling';
      clearInterval(room.timer);
      const events = [];
      let gain = hasC(me, 'bohe') ? QI_PER_HISS_BOHE : QI_PER_HISS;
      if (room.eventId === 'jifeng') gain = Math.round(gain * 1.5); // 猫薄荷季风
      if (room.eventId === 'hongdeng') gain = Math.floor(gain / 2); // 哈气哑火
      me.qi = cap(me.qi + gain, MAX_QI);
      let steal = 0, stealFrom = null;
      if (hasC(me, 'dadao')) {
        const rich = othersAlive(room, me).sort((a, b) => b.qi - a.qi)[0];
        if (rich && rich.qi > 0) { stealFrom = rich.id; steal = Math.min(15, rich.qi); rich.qi -= steal; me.qi = cap(me.qi + steal, MAX_QI); }
      }
      events.push({ type: 'hiss', side: pid, gain, qi: me.qi, steal, stealFrom });
      endTurnCommon(room, me, events);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (act === 'doze') {
      multiDoze(room);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.end(JSON.stringify({ ok: false, err: 'bad request' }));
    return;
  }

  if (p === '/api/respond') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    const pid = body.player;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room || room.phase !== 'responding' || !room.resp) {
      res.end(JSON.stringify({ ok: false, err: '现在不需要响应' })); return;
    }
    if (pid !== room.resp.target) { res.end(JSON.stringify({ ok: false, err: '被打的不是你' })); return; }
    resolveAttack(room, !!body.dodge);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/back') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room) { res.end(JSON.stringify({ ok: false })); return; }
    if (room.phase !== 'over' && room.phase !== 'lobby') { res.end(JSON.stringify({ ok: false, err: '打完才能回大厅' })); return; }
    resetToLobby(room);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/restart') {
    const body = await readBody(req);
    const room = rooms.get(String(body.room || ''));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (!room) { res.end(JSON.stringify({ ok: false })); return; }
    if (body.player !== room.seats[0]) { res.end(JSON.stringify({ ok: false, err: '只有房主能开新一局' })); return; }
    if (room.phase !== 'over') { res.end(JSON.stringify({ ok: false, err: '还没打完呢' })); return; }
    resetToLobby(room);
    startGame(room);
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p === '/api/stream') {
    const code = u.searchParams.get('room');
    const pid = u.searchParams.get('player');
    const room = rooms.get(code);
    if (!room || !room.players[pid]) { res.writeHead(404); res.end(); return; }
    const wasOffline = !room.players[pid].res && room.phase !== 'over' && room.kind !== 'lobby';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(':ok\n\n');
    room.players[pid].res = res;
    send(res, { type: 'hello', player: pid, role: room.players[pid].role, state: pub(room) });
    if (wasOffline) broadcast(room, { type: 'player_online', side: pid });
    // 心跳：防止手机 Wi-Fi/浏览器掐掉空闲长连接
    const hb = setInterval(() => {
      try { if (!res.destroyed) res.write(':ping\n\n'); } catch (e) { /* 连接已断 */ }
    }, 15000);
    req.on('close', () => {
      clearInterval(hb);
      const pl = room.players[pid];
      if (pl && pl.res === res) {
        pl.res = null;
        if (room.phase !== 'over' && room.kind !== 'lobby') {
          broadcast(room, { type: 'player_offline', side: pid });
        }
        // 全员掉线后保留房间一段时间，给人重连窗口（对局 3 分钟，大厅 1 分钟）
        const keep = room.kind === 'lobby' ? 60000 : 180000;
        setTimeout(() => {
          const r = rooms.get(code);
          if (r && r.seats.every(id => !r.players[id].res)) destroyRoom(code);
        }, keep);
      }
    });
    return;
  }

  if (p === '/api/rejoin') {
    // 刷新页面/换设备后凭 room + player 身份回到对局
    const b = await readBody(req);
    const room = rooms.get(String(b.room || ''));
    if (!room || !b.player || !room.players[b.player]) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, err: '房间已解散或身份失效' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, room: room.code, player: b.player }));
    return;
  }

  res.writeHead(404); res.end('not found');
});

function destroyRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  clearInterval(room.timer);
  rooms.delete(code);
}

server.listen(PORT, () => {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) urls.push('http://' + net.address + ':' + PORT);
    }
  }
  console.log('====================================');
  console.log('  炸毛对决 服务器已启动（v5 多人版）');
  console.log('  本机玩:   http://localhost:' + PORT);
  urls.forEach(u => console.log('  局域网玩: ' + u));
  console.log('====================================');
});
