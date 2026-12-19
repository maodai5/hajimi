// E2E: 断线重连流程测试（对局中断线 → 广播 → 重连 → player_online）
const BASE = 'http://localhost:3210';

async function api(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return r.json();
}

// 带实时回调的 SSE 客户端
function sse(player, room, onMsg) {
  const ac = new AbortController();
  const msgs = [];
  fetch(BASE + '/api/stream?room=' + room + '&player=' + player, { signal: ac.signal })
    .then(r => {
      if (!r.ok) throw new Error('stream ' + r.status);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const pump = () => reader.read().then(({ done, value }) => {
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = chunk.split('\n').find(l => l.startsWith('data:'));
          if (line) { const m = JSON.parse(line.slice(5)); msgs.push(m); if (onMsg) onMsg(m); }
        }
        pump();
      }).catch(() => {});
      pump();
    })
    .catch(() => {});
  return { close: () => ac.abort(), msgs };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  let pass = 0, fail = 0;
  const check = (name, cond, extra) => {
    if (cond) { pass++; console.log('PASS |', name, extra || ''); }
    else { fail++; console.log('FAIL |', name, extra || ''); }
  };

  const c = await api('/api/create', { cat: 1 });
  check('create ok', c.ok && c.room && c.player === 'M1');

  const s1 = sse('M1', c.room, m => { if (m.type === 'player_offline') offlineFlag = m.side; if (m.type === 'player_online') onlineFlag = m.side; });
  await sleep(150);
  const j = await api('/api/join', { room: c.room, cat: 2 });
  check('join ok', j.ok && j.player === 'M2');
  const s2 = sse('M2', c.room);
  await sleep(300);

  // 开战进入对局（离线广播只在对局中生效）
  const st = await api('/api/start', { room: c.room, player: 'M1' });
  check('start ok', st.ok === true);
  await sleep(400);

  // M2 硬断线 → M1 应收到 player_offline
  let offlineFlag = null, onlineFlag = null;
  s2.close();
  const off = await Promise.race([sleep(120, () => null).then(() => offlineFlag), sleep(3500).then(() => offlineFlag)]);
  // 简化等待：轮询标志
  const waitFlag = async get => {
    for (let i = 0; i < 30; i++) { const v = get(); if (v) return v; await sleep(100); }
    return null;
  };
  const offSide = await waitFlag(() => offlineFlag);
  check('player_offline broadcast on disconnect', offSide === 'M2', '(got ' + offSide + ')');

  // M2 重连 → M1 收到 player_online，M2 收到带完整 state 的 hello
  let helloState = null;
  const s2b = sse('M2', c.room, m => { if (m.type === 'hello') helloState = m.state; });
  const onSide = await waitFlag(() => onlineFlag);
  check('player_online broadcast on reconnect', onSide === 'M2', '(got ' + onSide + ')');
  const okHello = await waitFlag(() => helloState);
  check('reconnect gets hello with full state', !!(okHello && okHello.players && okHello.players.length === 2 && okHello.round >= 1));

  // rejoin API 三种情况
  const rj = await api('/api/rejoin', { room: c.room, player: 'M2' });
  check('rejoin ok (existing)', rj.ok === true);
  const rj2 = await api('/api/rejoin', { room: '9999', player: 'M1' });
  check('rejoin err (no room)', rj2.ok === false);
  const rj3 = await api('/api/rejoin', { room: c.room, player: 'M9' });
  check('rejoin err (no player)', rj3.ok === false);

  // 心跳：15s 应有 :ping 注释
  const raw = await fetch(BASE + '/api/stream?room=' + c.room + '&player=M1');
  const reader = raw.body.getReader();
  const dec = new TextDecoder();
  let txt = '', gotPing = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    const { done, value } = await reader.read();
    if (done) break;
    txt += dec.decode(value, { stream: true });
    if (txt.includes(':ping')) { gotPing = true; break; }
  }
  reader.cancel().catch(() => {});
  check('heartbeat :ping within 20s', gotPing);

  console.log('\n=== 结果 ===', `PASS ${pass} / FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('E2E error:', e); process.exit(1); });
