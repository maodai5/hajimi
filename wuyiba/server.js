// 吴一把 · 服务器 v5
// 2人经典（同时密选）｜3人大乱斗｜4人身份局（主公明置，轮流出招响应制）
// 用法：node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3210;
const ROUND_TIME = 30;      // 出招倒计时
const RESP_TIME = 10;       // 被攻击者的响应倒计时
const PICK_TIME = 15;       // 选牌倒计时
const QI_PER_HISS = 30;
const QI_PER_HISS_BOHE = 40;
const ATK_BASE = 7;
const ATK_BASE_WULI = 10;
const QI_FACTOR = 0.4;
const DODGE_RATE = 0.7;
const DODGE_QI_AUTO = 30;   // 气势 > 30 必闪
const GRUDGE_BONUS = 4;     // 记仇每层 +4
const MAX_HP = 100, MAX_QI = 100;
const LORD_HP_BONUS = 10;   // 家养猫（主公）血量加成
const MAX_CARDS = 3;
const CARD_ROUNDS = [1, 4, 7];

// ================= 牌库 =================
const CARDS = [
  { id: 'cengceng', name: '猫猫蹭蹭', type: '趣味向', desc: '每回合开始回 2 血' },
  { id: 'pangruo', name: '胖若两猫', type: '趣味向', desc: '血量上限 +20，并立刻获得 20 血' },
  { id: 'jiuming', name: '九条命', type: '趣味向', desc: '第一次被打趴时以 10 血原地复活（一局一次）' },
  { id: 'weiba', name: '尾巴充电', type: '趣味向', desc: '每回合结束气势 +5' },
  { id: 'bohe', name: '猫薄荷', type: '趣味向', desc: '哈气获得气势 30 → 40' },
  { id: 'zhuangsi', name: '装死艺术家', type: '趣味向', desc: '发呆不再白给：发呆时回 5 血' },
  { id: 'maoci', name: '毛刺护体', type: '干扰向', desc: '受到攻击时反弹 30% 伤害' },
  { id: 'dadao', name: '气势大盗', type: '干扰向', desc: '哈气时顺走气势最高者 15 气势' },
  { id: 'yinyang', name: '阴阳怪气', type: '干扰向', desc: '其他猫的回血效果减半' },
  { id: 'wuli', name: '物理超度', type: '干扰向', desc: '攻击基础伤害 7 → 10' },
  { id: 'qiangpao', name: '抢跑', type: '干扰向', desc: '拿到牌立刻获得 40 气势' },
  { id: 'jichou', name: '记仇小本本', type: '干扰向', desc: '每次被攻击命中后，你的下一次攻击伤害 +4（可叠加）' },
];
const ARCH_CARDS = {  // 流派 → 卡牌（只用于发牌保底，不广播）
  baozhan: ['bohe', 'qiangpao', 'weiba'],
  shanbi: ['bohe', 'qiangpao', 'weiba'],
  jichou: ['jichou', 'maoci', 'jiuming'],
  naicat: ['cengceng', 'zhuangsi', 'pangruo'],
  xiaotou: ['dadao', 'bohe'],
};

const rooms = new Map();

function genCode() { let c; do { c = String(Math.floor(1000 + Math.random() * 9000)); } while (rooms.has(c)); return c; }
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function cap(v, m) { return Math.max(0, Math.min(m, v)); }

function newPlayer(id, arch) {
  return {
    id,
    name: ({ M1: '1号猫', M2: '2号猫', M3: '3号猫', M4: '4号猫' })[id] || id,
    res: null,
    arch: arch && ARCH_CARDS[arch] ? arch : '',
    role: null, alive: true,
    hp: MAX_HP, hpMax: MAX_HP, qi: 0,
    cards: [], applied: {}, jiumingUsed: false, grudge: 0,
  };
}

function createRoom(arch) {
  const code = genCode();
  const room = {
    code, kind: 'lobby',            // lobby | classic | multi
    seats: ['M1'],                  // 加入顺序即座次
    players: { M1: newPlayer('M1', arch) },
    mode: 0, phase: 'lobby',
    round: 0, activeId: null, resp: null, afterPickId: null,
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

function pub(room) {
  const over = room.phase === 'over';
  return {
    kind: room.kind, phase: room.phase, mode: room.mode,
    hostId: room.seats[0],
    round: room.round, activeId: room.activeId,
    resp: room.resp ? { attacker: room.resp.attacker, target: room.resp.target } : null,
    winner: room.winner,
    picked: Object.fromEntries(room.seats.map(id => [id, !!room.actionPicks[id]])),
    players: room.seats.map(id => {
      const p = room.players[id];
      let role = null;
      if (p.role === 'lord') role = 'lord';           // 主公明置
      else if (over && p.role) role = p.role;          // 结束后全部亮明
      return { id, name: p.name, alive: p.alive, hp: p.hp, hpMax: p.hpMax, qi: p.qi, cards: [...p.cards], grudge: p.grudge, role, offline: !p.res };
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
  if (room.kind === 'classic') classicChoose(room);
  else beginTurn(room, room.afterPickId);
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
  room.actionPicks = {}; room.cardPicks = {}; room.offer = {}; room.refreshed = {};
  clearInterval(room.timer);

  if (joined.length === 2) {
    room.kind = 'classic'; room.mode = 2;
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

  if (joined.length === 2) {
    classicNext(room);
  } else {
    room.round = 1;
    startPickPhase(room);
  }
}

function resetToLobby(room) {
  clearInterval(room.timer);
  room.kind = 'lobby'; room.phase = 'lobby'; room.mode = 0; room.winner = null;
  room.round = 0; room.activeId = null; room.resp = null; room.afterPickId = null;
  room.actionPicks = {}; room.cardPicks = {}; room.offer = {}; room.refreshed = {};
  room.seats.forEach(id => {
    const p = room.players[id];
    p.role = null; p.alive = true; p.hp = MAX_HP; p.hpMax = MAX_HP; p.qi = 0;
    p.cards = []; p.applied = {}; p.jiumingUsed = false; p.grudge = 0;
  });
  broadcast(room, { type: 'lobby', state: pub(room) });
}

// ================= 双人经典（同时密选） =================
function classicNext(room) {
  room.round++;
  const [aId, bId] = [room.seats[0], room.seats[1]];
  const A = room.players[aId], B = room.players[bId];
  room.actionPicks = {};
  const needPick = room.round % 3 === 1
    && A.cards.length < MAX_CARDS && B.cards.length < MAX_CARDS
    && CARDS.some(c => !A.cards.includes(c.id) && !B.cards.includes(c.id));
  if (needPick) startPickPhase(room);
  else classicChoose(room);
}

function classicChoose(room) {
  room.phase = 'choosing';
  room.actionPicks = {};
  room.timeLeft = ROUND_TIME;
  const regen = [];
  [room.seats[0], room.seats[1]].forEach(id => {
    const p = room.players[id];
    if (hasC(p, 'cengceng')) {
      const gain = yinyangAgainst(room, p) ? 1 : 2;
      const before = p.hp;
      p.hp = Math.min(p.hpMax, before + gain);
      if (p.hp > before) regen.push({ side: id, gain: p.hp - before });
    }
  });
  broadcast(room, { type: 'round', round: room.round, time: ROUND_TIME, state: pub(room), regen });
  clearInterval(room.timer);
  room.timer = setInterval(() => {
    room.timeLeft--;
    if (room.timeLeft <= 0) { clearInterval(room.timer); classicSettle(room, '时间到！'); }
    else broadcast(room, { type: 'tick', t: room.timeLeft });
  }, 1000);
}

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

function classicSettle(room, prefix) {
  if (room.phase !== 'choosing') return;
  room.phase = 'settling';
  clearInterval(room.timer);
  const ids = [room.seats[0], room.seats[1]];
  const events = [];

  // 哈气
  ids.forEach(id => {
    const p = room.players[id];
    if (room.actionPicks[id] !== 'hiss') return;
    const gain = hasC(p, 'bohe') ? QI_PER_HISS_BOHE : QI_PER_HISS;
    p.qi = cap(p.qi + gain, MAX_QI);
    let steal = 0;
    if (hasC(p, 'dadao')) {
      const o = room.players[ids.find(x => x !== id)];
      steal = Math.min(15, o.qi); o.qi -= steal; p.qi = cap(p.qi + steal, MAX_QI);
    }
    events.push({ type: 'hiss', side: id, gain, qi: p.qi, steal });
  });

  // 闪避判定
  const dodges = {};
  ids.forEach(id => {
    if (room.actionPicks[id] !== 'dodge') return;
    const p = room.players[id];
    const guaranteed = p.qi > DODGE_QI_AUTO;
    const success = guaranteed || Math.random() < DODGE_RATE;
    dodges[id] = success;
    events.push({ type: 'dodge', side: id, success, guaranteed });
  });

  // 攻击
  ids.forEach(id => {
    if (room.actionPicks[id] !== 'atk') return;
    const p = room.players[id];
    const opp = room.players[ids.find(x => x !== id)];
    const grudge = p.grudge * GRUDGE_BONUS;
    const base = hasC(p, 'wuli') ? ATK_BASE_WULI : ATK_BASE;
    const dmg = Math.round(base + p.qi * QI_FACTOR + grudge);
    p.qi = 0; p.grudge = 0;
    if (dodges[opp.id]) { events.push({ type: 'atk', side: id, target: opp.id, dmg: 0, dodged: true, grudge }); return; }
    opp.hp = Math.max(0, opp.hp - dmg);
    opp.grudge += 1;
    let reflect = 0;
    if (hasC(opp, 'maoci') && dmg > 0) { reflect = Math.max(1, Math.round(dmg * 0.3)); p.hp = Math.max(0, p.hp - reflect); }
    events.push({ type: 'atk', side: id, target: opp.id, dmg, reflect, grudge });
    lethal(room, opp, events);
    if (reflect > 0) lethal(room, p, events);
  });

  // 发呆
  ids.forEach(id => {
    if (room.actionPicks[id]) return;
    const p = room.players[id];
    events.push({ type: 'doze', side: id });
    if (hasC(p, 'zhuangsi')) {
      const amt = yinyangAgainst(room, p) ? 2 : 5;
      const before = p.hp;
      p.hp = Math.min(p.hpMax, before + amt);
      events.push({ type: 'heal', side: id, gain: p.hp - before, silent: true });
    }
  });

  // 尾巴充电
  ids.forEach(id => {
    const p = room.players[id];
    if (hasC(p, 'weiba') && p.alive) {
      const before = p.qi;
      p.qi = cap(before + 5, MAX_QI);
      if (p.qi > before) events.push({ type: 'charge', side: id, gain: p.qi - before, qi: p.qi });
    }
  });

  broadcast(room, { type: 'settle', events, state: pub(room), prefix: prefix || '' });
  setTimeout(() => {
    if (room.phase !== 'settling') return;
    const dead = ids.filter(id => room.players[id].hp <= 0);
    if (dead.length) {
      room.phase = 'over';
      room.winner = dead.length === 2 ? 'draw' : ids.find(id => !dead.includes(id));
      broadcast(room, { type: 'over', winner: room.winner, state: pub(room) });
    } else classicNext(room);
  }, 2600);
}

// ================= 多人（轮流出招响应制） =================
function beginTurn(room, pid) {
  const p = room.players[pid];
  if (!p || !p.alive) { multiNext(room, pid); return; }
  room.activeId = pid;
  room.turnPtr = room.seats.indexOf(pid);
  room.phase = 'choosing';
  room.timeLeft = ROUND_TIME;
  const events = [];
  if (hasC(p, 'cengceng')) {
    const gain = yinyangAgainst(room, p) ? 1 : 2;
    const before = p.hp;
    p.hp = Math.min(p.hpMax, before + gain);
    if (p.hp > before) events.push({ type: 'heal', side: pid, gain: p.hp - before, silent: true });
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
  if (hasC(p, 'zhuangsi')) {
    const amt = yinyangAgainst(room, p) ? 2 : 5;
    const before = p.hp;
    p.hp = Math.min(p.hpMax, before + amt);
    events.push({ type: 'heal', side: p.id, gain: p.hp - before, silent: true });
  }
  endTurnCommon(room, p, events);
}

function endTurnCommon(room, actor, events) {
  if (actor.alive && hasC(actor, 'weiba')) {
    const before = actor.qi;
    actor.qi = cap(before + 5, MAX_QI);
    if (actor.qi > before) events.push({ type: 'charge', side: actor.id, gain: actor.qi - before, qi: actor.qi });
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
  if (wrapped) room.round++;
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
  const guaranteed = T.qi > DODGE_QI_AUTO;
  const success = dodge && (guaranteed || Math.random() < DODGE_RATE);
  if (dodge) events.push({ type: 'dodge', side: T.id, success, guaranteed });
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
    events.push({ type: 'atk', side: A.id, target: T.id, dmg: r.dmg, reflect, grudge: r.grudge });
    lethal(room, T, events);
    if (reflect > 0 && A.hp <= 0) lethal(room, A, events);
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

  if (p === '/api/create') {
    const body = await readBody(req);
    const room = createRoom(body.arch);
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
    const pl = newPlayer(id, body.arch);
    pl.joined = true;
    room.players[id] = pl;
    room.seats.push(id);
    broadcast(room, { type: 'lobby', state: pub(room) });
    res.end(JSON.stringify({ ok: true, room: room.code, player: id }));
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

    if (room.kind === 'classic') {
      if (room.phase !== 'choosing' || room.actionPicks[pid] || !['atk', 'hiss', 'dodge'].includes(act)) {
        res.end(JSON.stringify({ ok: false, err: '现在不能出招' })); return;
      }
      room.actionPicks[pid] = act;
      broadcast(room, { type: 'picked', side: pid, state: pub(room) });
      res.end(JSON.stringify({ ok: true }));
      const [aId, bId] = [room.seats[0], room.seats[1]];
      if (room.actionPicks[aId] && room.actionPicks[bId]) classicSettle(room);
      return;
    }

    // multi
    if (room.phase !== 'choosing' || room.activeId !== pid || !['atk', 'hiss', 'doze'].includes(act)) {
      res.end(JSON.stringify({ ok: false, err: '现在轮不到你出招' })); return;
    }
    if (act === 'atk') {
      const target = String(body.target || '');
      const T = room.players[target];
      if (!T || !T.alive || target === pid) { res.end(JSON.stringify({ ok: false, err: '选个活着的对手再攻击' })); return; }
      const grudge = me.grudge * GRUDGE_BONUS;
      const base = hasC(me, 'wuli') ? ATK_BASE_WULI : ATK_BASE;
      const dmg = Math.round(base + me.qi * QI_FACTOR + grudge);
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
      const gain = hasC(me, 'bohe') ? QI_PER_HISS_BOHE : QI_PER_HISS;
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
    if (!room || room.kind !== 'multi' || room.phase !== 'responding' || !room.resp) {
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
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    res.write(':ok\n\n');
    room.players[pid].res = res;
    send(res, { type: 'hello', player: pid, role: room.players[pid].role, state: pub(room) });
    req.on('close', () => {
      const pl = room.players[pid];
      if (pl && pl.res === res) {
        pl.res = null;
        if (room.phase !== 'over' && room.kind !== 'lobby') {
          broadcast(room, { type: 'player_offline', side: pid });
        }
        setTimeout(() => {
          const r = rooms.get(code);
          if (r && r.seats.every(id => !r.players[id].res)) destroyRoom(code);
        }, 60000);
      }
    });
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
  console.log('  吴一把 服务器已启动（v5 多人版）');
  console.log('  本机玩:   http://localhost:' + PORT);
  urls.forEach(u => console.log('  局域网玩: ' + u));
  console.log('====================================');
});
