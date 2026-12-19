// E2E 事件系统自动化测试：双 bot 打满 24 轮，收集随机事件并校验
const BASE = 'http://localhost:3210';

async function api(path, body) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return r.json();
}

function sse(player, room) {
  return new Promise((resolve, reject) => {
    const req = fetch(BASE + '/api/stream?room=' + room + '&player=' + player).catch(reject);
    resolve(req.then(r => {
      if (!r.ok) throw new Error('sse fail ' + r.status);
      const dec = new TextDecoder();
      let buf = '';
      const listeners = [];
      const reader = r.body.getReader();
      (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = chunk.split('\n').find(l => l.startsWith('data: '));
            if (line) { try { listeners.forEach(fn => fn(JSON.parse(line.slice(6)))); } catch (e) {} }
          }
        }
      })();
      return { on: fn => listeners.push(fn) };
    }));
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const seenEvents = [];
  const checks = [];
  const ok = (name, cond, extra) => { checks.push({ name, cond, extra }); console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : '')); };

  const c = await api('/api/create', { cat: 1 });
  const room = c.room, P1 = c.player;
  const j = await api('/api/join', { room, cat: 2 });
  const P2 = j.player;
  const s1 = await sse(P1, room);

  let picked = { [P1]: false, [P2]: false };
  let curRound = 0;

  s1.on(m => {
    if (m.type === 'offer') {
      picked[P1] = false; picked[P2] = false;
      // 各自选第一张
      api('/api/pick_card', { room, player: P1, card: m.offers[P1][0].id });
      api('/api/pick_card', { room, player: P2, card: m.offers[P2][0].id });
    }
    if (m.type === 'event') {
      seenEvents.push({ id: m.event.id, name: m.event.name, round: curRound, events: m.events || [] });
      console.log('EVENT @round' + curRound + ': ' + m.event.name + '（' + m.event.kind + '）' + (m.events.length ? ' 即时效果:' + JSON.stringify(m.events) : ''));
    }
    if (m.type === 'turn') {
      curRound = m.state.round;
      const active = m.activeId;
      // 前 3 轮 + 第 14/15 轮互殴制造血量缺口，其余发呆
      const act = (curRound <= 3 || curRound === 14 || curRound === 15) ? 'atk' : 'doze';
      setTimeout(() => {
        api('/api/action', { room, player: active, action: act }).then(r => { if (!r.ok) console.log('act err', r.err); });
      }, 120);
    }
    if (m.type === 'respond') {
      setTimeout(() => {
        api('/api/respond', { room, player: m.target, dodge: false }).catch(() => {});
      }, 150);
    }
    if (m.type === 'settle') {
      (m.events || []).forEach(ev => {
        if (ev.type === 'heal' && ev.event === '气血潮') { console.log('QIXUETAO heal=' + ev.gain); ok('气血潮每轮回 10 血', ev.gain === 10, '实际 ' + ev.gain); }
        if (ev.type === 'burn') console.log('HUOGUO burn=' + ev.dmg);
        if (ev.type === 'fuzao') console.log('FUZAO loss=' + ev.loss);
        if (ev.type === 'jixun') console.log('JIXUN gain=' + ev.gain);
      });
    }
  });

  await api('/api/start', { room, player: P1 });
  // 打 24 轮 × 每轮约 3s ≈ 80s
  await sleep(85000);
  const names = seenEvents.map(e => e.name);
  console.log('\n=== 结果 ===');
  console.log('出现事件:', names.join(', ') || '（无）');
  ok('至少出现 5 个随机事件（24 轮 → 10/13/16/19/22 五次）', seenEvents.length >= 5, '实际 ' + seenEvents.length);
  ok('事件互不连续重复', seenEvents.every((e, i) => i === 0 || e.id !== seenEvents[i - 1].id));
  const qixuetao = seenEvents.find(e => e.id === 'qixuetao');
  if (qixuetao) console.log('气血潮已出现（回血 10 需看上方 QIXUETAO 行）');
  const oneShot = seenEvents.find(e => e.id === 'cangshi');
  if (oneShot) ok('藏食日即时回血全员', oneShot.events.some(x => x.type === 'heal'), JSON.stringify(oneShot.events));
  const xy = seenEvents.find(e => e.id === 'xianyu');
  if (xy) ok('咸鱼翻身即时加气势', xy.events.some(x => x.type === 'xianyu'), JSON.stringify(xy.events));
  const fails = checks.filter(c => !c.cond);
  console.log('\n' + (fails.length ? '存在失败项 ' + fails.length : '全部通过 ✓'));
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('TEST ERROR', e); process.exit(2); });
