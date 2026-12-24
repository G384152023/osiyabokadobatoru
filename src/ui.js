// 画面の表示と操作（どの画面に何を出すか）
{
const $ = s => document.querySelector(s), stage = $('#stage');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fit = () => { const portrait = innerHeight > innerWidth && innerWidth < 900; const k = portrait ? Math.min(innerHeight / 1600, innerWidth / 900) : Math.min(innerWidth / 1600, innerHeight / 900); stage.style.transform = portrait ? `rotate(90deg) scale(${k})` : `scale(${k})`; };
addEventListener('resize', fit); addEventListener('orientationchange', () => setTimeout(fit, 60)); fit();

const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
const A = {
  // プレイヤーIDは保存しておく（ホストが落ちて入り直したときに同じ席に戻れるように）。?local の確認用タブは別IDにする
  me: { id: location.search.includes('local') ? 'p' + Math.random().toString(36).slice(2, 10) : (store.get('osb_id') || ('p' + Math.random().toString(36).slice(2, 10))), name: '' },
  host: false, online: false, eng: null, G: null, sel: -1, endAt: 0, shownNo: -1, snaps: {}, phase: '', rmode: '', code: '', lastLog: '',
  backupG: null, backupHost: '', backupAt: 0, lastStateAt: 0,
};
if (!location.search.includes('local')) store.set('osb_id', A.me.id);
window.OSB = A; // 動作確認用
A.bc = () => broadcast();

// ---------------- 通信とアクション ----------------
const myIndex = () => A.G ? A.G.players.findIndex(p => p.id === A.me.id) : -1;
function broadcast() {
  const e = A.eng; if (!e) return;
  e.stamp();
  if (A.online) for (const p of e.G.players) if (!p.cpu && p.id !== A.me.id) Net.send({ t: 'state', to: p.id, g: e.maskFor(p.id) });
  // ホスト交代用：次の人（ホスト以外の人間プレイヤー）に全状態を預ける
  if (A.online) {
    const succ = e.G.players.find(p => !p.cpu && p.id !== A.me.id);
    if (succ) Net.send({ t: 'backup', to: succ.id, g: e.G, host: A.me.id });
  }
  apply(e.maskFor(A.me.id));
}
function act(a) {
  if (A.host) { if (A.eng.act(myIndex(), a)) broadcast(); else if (a.kind === 'play') toast('そのカードは今は使えません'); }
  else Net.send({ t: 'act', from: A.me.id, a });
}
function onMsg(m) {
  if (!m || typeof m !== 'object') return;
  if (A.host) {
    const e = A.eng;
    if (m.t === 'hello' && typeof m.id === 'string') {
      const name = String(m.name || 'ゲスト').slice(0, 10);
      if (e.join(m.id, name)) { e.G.version++; broadcast(); } else Net.send({ t: 'full', to: m.id });
    } else if (m.t === 'act' && m.a && m.a.kind === 'bye') { e.leave(m.from); e.G.version++; broadcast();
    } else if (m.t === 'act' && m.a) {
      const i = e.G.players.findIndex(p => p.id === m.from && !p.cpu);
      if (i >= 0 && e.act(i, m.a)) broadcast(); else if (i >= 0) broadcast();
    } else if (m.t === 'bye') { e.leave(m.id); e.G.version++; broadcast(); }
  } else {
    if (m.t === 'state' && m.to === A.me.id && m.g) { A.lastStateAt = Date.now(); apply(m.g); }
    else if (m.t === 'backup' && m.to === A.me.id && m.g) { A.backupG = m.g; A.backupHost = m.host; A.backupAt = Date.now(); }
    else if (m.t === 'full' && m.to === A.me.id) { toTitle('その部屋は満員か、もうゲームが始まっています'); }
    else if (m.t === 'hostgone') onHostGone();
  }
}
// ホストが落ちたとき：引き継ぎ役（全状態を預かっている人）ならホストになり、違えば新しいホストにつなぎ直す
function onHostGone() {
  if (!A.online || !A.G) return toTitle('ホストとの接続が切れました');
  const fresh = A.backupG && A.backupAt && (Date.now() - A.backupAt < 10000);
  if (fresh) takeover();
  else reconnectToHost();
}
async function takeover() {
  const g = A.backupG, oldHost = A.backupHost;
  toast('ホストが抜けたので、ホストを引き継ぎます…');
  // 部屋コードを取り直す（旧ホストのIDが空くまでリトライ）
  let ok = false;
  for (let i = 0; i < 8; i++) {
    try { await Net.open(A.code, true, onMsg); ok = true; break; }
    catch (e) { await new Promise(r => setTimeout(r, 1500)); }
  }
  if (!ok) return reconnectToHost();
  const e = new Engine();
  e.G = JSON.parse(JSON.stringify(g));
  // 引き継いだ試合の制限時間は今から数え直す（0のままだと今のターンが即終了してしまう）
  const ph = e.G.phase;
  e.deadline = performance.now() / 1000 + (ph === 'draft' ? (e.R.draftSeconds || 60) : ph === 'reward' ? (e.R.rewardSeconds || 60) : ph === 'matchend' ? 30 : (e.R.turnSeconds || 60));
  e.cpuAt = -1; e.cpuKey = null;
  A.eng = e; A.host = true; A.online = true; A.backupG = null; A.backupHost = ''; A.backupAt = 0;
  if (oldHost) e.leave(oldHost); // 抜けたホストはCPUが代わる（ロビーなら除外）
  e.G.version++;
  broadcast();
  toast('ホストを引き継ぎました');
}
let reTimer = null;
function reconnectToHost() {
  if (!A.online || !A.code) return toTitle('ホストとの接続が切れました');
  toast('ホストが交代しています。つなぎ直しています…');
  let tries = 0;
  const startAt = Date.now();
  const tryOnce = async () => {
    if (!A.online || !A.G) return; // 途中でタイトルに戻ったら止める
    tries++;
    try {
      await Net.open(A.code, false, onMsg);
      for (let k = 0; k < 3; k++) { Net.send({ t: 'hello', id: A.me.id, name: A.me.name }); await new Promise(r => setTimeout(r, 1200)); if (!A.online || !A.G) return; }
      if (A.lastStateAt > startAt) return; // 新しいホストから状態が届いた
      if (tries < 8) reTimer = setTimeout(tryOnce, 1000);
      else toTitle('ホストとの接続が切れました');
    } catch (e) {
      if (tries < 8) reTimer = setTimeout(tryOnce, 2000);
      else toTitle('ホストとの接続が切れました');
    }
  };
  tryOnce();
}
setInterval(() => { if (A.host && A.eng && A.eng.tick()) broadcast(); }, 100);
setInterval(() => { if (A.host && A.eng && A.online) broadcast(); }, 4000); // 取りこぼし対策
addEventListener('beforeunload', () => { if (!A.host && A.online) Net.send({ t: 'act', from: A.me.id, a: { kind: 'bye' } }); });

// ---------------- 入口 ----------------
$('#name').value = store.get('osb_name') || '';
function myName() { const n = $('#name').value.trim().slice(0, 10); if (!n) { msg('なまえを入れてね'); $('#name').focus(); return null; } store.set('osb_name', n); return n; }
function msg(t) { $('#msg').textContent = t; }
function startHost(online, code) {
  A.host = true; A.online = online; A.code = code;
  A.eng = new Engine(); A.eng.newLobby(A.me.id, A.me.name);
  if (!online) { A.eng.addCpu(); A.eng.addCpu(); A.eng.addCpu(); }
  broadcast();
}
$('#bCpu').onclick = () => { const n = myName(); if (!n) return; A.me.name = n; startHost(false, ''); };
$('#bHelp').onclick = () => { $('#help').classList.remove('hide'); $('#dim').classList.remove('hide'); };
$('#helpClose').onclick = () => { $('#help').classList.add('hide'); $('#dim').classList.add('hide'); };
// デッキ表示を開いている間は、重なるログと右下ボタンを隠す。閉じる・フェーズ変化・タイトル復帰で元に戻す
function setDeckOpen(open) {
  $('#deckView').classList.toggle('hide', !open);
  ['#log', '#end', '#deckBtn'].forEach(s => $(s).classList.toggle('hide', open));
}
$('#deckBtn').onclick = () => {
  const P = A.G && A.G.players[myIndex()]; if (!P) return;
  $('#deckInfo').textContent = `デッキ${P.deck.length}枚・山札${P.pile.length}枚・捨て札${P.discard.length}枚・廃棄${P.exhaust.length}枚`;
  const fill = (sel, arr) => { $(sel).innerHTML = arr.length ? arr.map(id => cardHTML(id).replace('class="card', 'class="card static')).join('') : '<div style="color:var(--t1);font-size:17px;padding:10px 2px">なし</div>'; };
  fill('#deckGrid', P.deck); fill('#discardGrid', P.discard); fill('#exhaustGrid', P.exhaust);
  setDeckOpen(true);
};
$('#deckClose').onclick = () => setDeckOpen(false);
// ---------------- カード図鑑 ----------------
let cxTab = 'neutral', cxUp = false;
const RAR = { starter: 0, common: 1, uncommon: 2, rare: 3, brew: 4 };
function renderCodex() {
  const tabs = [['neutral', '共通', '#868e96'], ...DB.classes.map(k => [k.id, k.name, k.color]), ['brew', '薬など', '#2f9e44'], ['relic', 'お守り', '#e8a317'], ['champ', '勝者のバフ', '#e0336f']];
  $('#cxTabs').innerHTML = tabs.map(([id, n, c]) => `<button class="btn ${cxTab === id ? 'on' : ''}" style="--k:${c}" data-x="${id}">${esc(n)}</button>`).join('');
  const box = $('#cxGrid'), isRelic = cxTab === 'relic' || cxTab === 'champ';
  $('#cxUp').classList.toggle('hide', isRelic); $('#cxUp').textContent = cxUp ? '元のカードを見る' : '強化後を見る';
  box.className = isRelic ? 'cxrelics' : 'deckgrid';
  if (isRelic) {
    const L = cxTab === 'relic' ? DB.relics : DB.champBuffs;
    $('#cxInfo').textContent = cxTab === 'relic' ? `お守り ${L.length}個。試合のあとにもらえて、ずっと効きます` : `1戦ごとに、勝った人だけがひとつ選べます。次の試合だけ効きます`;
    box.innerHTML = L.map(r => `<div class="cxr"><svg><use href="#i-${r.icon}"/></svg><div><b>${esc(r.name)}</b><span>${esc(r.desc)}</span></div></div>`).join('');
  } else {
    const other = c => c.rarity === 'brew' || c.unplayable || !(c.rarity in RAR);
    const L = DB.cards.filter(c => !c.upgraded && (cxTab === 'brew' ? other(c) : c.cls === cxTab && !other(c))).sort((a, b) => (RAR[a.rarity] ?? 9) - (RAR[b.rarity] ?? 9) || a.cost - b.cost);
    const k = DB.classes.find(x => x.id === cxTab);
    $('#cxInfo').textContent = `${L.length}種類` + (k ? `　${k.desc}` : '');
    box.innerHTML = L.map(c => cardHTML(cxUp && DB.canUpgrade(c.id) ? c.id + '+' : c.id).replace('class="card', 'class="card static')).join('');
  }
  box.scrollTop = 0;
}
function openCodex() { const P = A.G && A.G.players[myIndex()]; if (P) cxTab = P.cls; renderCodex(); $('#codex').classList.remove('hide'); }
document.querySelectorAll('[data-codex]').forEach(b => { b.onclick = openCodex; });
$('#cxClose').onclick = () => { $('#codex').classList.add('hide'); $('#tip').style.opacity = 0; };
$('#cxUp').onclick = () => { cxUp = !cxUp; renderCodex(); };
$('#cxTabs').addEventListener('click', e => { const b = e.target.closest('[data-x]'); if (b) { cxTab = b.dataset.x; renderCodex(); } });
$('#bHost').onclick = async () => {
  const n = myName(); if (!n) return; A.me.name = n;
  const code = String(1000 + Math.floor(Math.random() * 9000));
  msg('部屋を作っています…');
  try { await Net.open(code, true, onMsg); startHost(true, code); msg(''); }
  catch (e) { msg('部屋を作れませんでした：' + e.message); }
};
$('#bJoin').onclick = async () => {
  const n = myName(); if (!n) return; A.me.name = n;
  const code = $('#room').value.trim();
  if (!/^\d{4}$/.test(code)) { msg('4けたの部屋コードを入れてね'); return; }
  msg('部屋をさがしています…');
  try {
    await Net.open(code, false, onMsg);
    A.host = false; A.online = true; A.code = code;
    const hi = () => Net.send({ t: 'hello', id: A.me.id, name: n });
    hi(); const t = setInterval(() => { if (A.G) { clearInterval(t); msg(''); } else hi(); }, 1500);
    setTimeout(() => { if (!A.G) { clearInterval(t); toTitle('部屋が見つかりません。コードを確かめてね'); } }, 12000);
  } catch (e) { msg(e.message); }
};
['#name', '#room'].forEach(s => $(s).addEventListener('keydown', e => { if (e.key === 'Enter') ($('#room').value.trim() ? $('#bJoin') : $('#bCpu')).click(); }));
function toTitle(t) {
  Net.close(); A.G = null; A.eng = null; A.host = false; A.online = false; A.phase = ''; A.snaps = {};
  A.backupG = null; A.backupHost = ''; A.backupAt = 0; A.lastStateAt = 0;
  if (reTimer) { clearTimeout(reTimer); reTimer = null; }
  ['#lobby', '#draft', '#reward', '#matchEnd', '#final', '#battle', '#dim', '#quit', '#volbox', '#help', '#deckView', '#logView', '#quitView', '#codex', '#stampBox'].forEach(s => $(s).classList.add('hide'));
  setDeckOpen(false);
  $('#entry').classList.remove('hide'); $('#hand').innerHTML = ''; $('#plates').innerHTML = ''; $('#glows').innerHTML = '';
  msg(t || '');
}
$('#quit').onclick = () => { $('#quitView').classList.remove('hide'); };
$('#quitYes').onclick = () => { $('#quitView').classList.add('hide'); toTitle(''); };
$('#quitNo').onclick = () => { $('#quitView').classList.add('hide'); };

// ---------------- 状態の反映 ----------------
function apply(G) {
  const prevPhase = A.phase;
  A.G = G; A.endAt = performance.now() / 1000 + (G.timeLeft || 0);
  if (G.phase !== 'turn') { A.sel = -1; A.hov = -1; $('#stampBox').classList.add('hide'); }
  if (A.sel >= 0 && (G.turn !== myIndex() || A.sel >= (G.players[myIndex()]?.hand.length || 0))) A.sel = -1;
  if (G.phase !== prevPhase) { A.rmode = ''; $('#tip').style.opacity = 0; setDeckOpen(false); }
  render(prevPhase);
  A.phase = G.phase;
}
function render(prevPhase) {
  const G = A.G; if (!G) return;
  if (prevPhase === undefined) prevPhase = G.phase;
  $('#entry').classList.add('hide'); $('#quit').classList.remove('hide');
  $('#lobby').classList.toggle('hide', G.phase !== 'lobby');
  $('#draft').classList.toggle('hide', G.phase !== 'draft');
  $('#reward').classList.toggle('hide', G.phase !== 'reward');
  $('#matchEnd').classList.toggle('hide', G.phase !== 'matchend');
  $('#final').classList.toggle('hide', G.phase !== 'over');
  $('#dim').classList.toggle('hide', G.phase === 'turn');
  $('#battle').classList.toggle('hide', G.phase === 'lobby' || G.phase === 'draft');
  if (G.phase === 'lobby') { renderLobby(); $('#hand').innerHTML = ''; $('#plates').innerHTML = ''; $('#glows').innerHTML = ''; return; }
  if (G.phase === 'draft') { renderDraft(); $('#hand').innerHTML = ''; $('#plates').innerHTML = ''; $('#glows').innerHTML = ''; return; }
  renderBattle(prevPhase);
  if (G.phase === 'matchend') renderMatchEnd();
  if (G.phase === 'reward') renderReward();
  if (G.phase === 'over') renderFinal();
}

// ---------------- ロビー ----------------
function renderLobby() {
  const G = A.G, me = myIndex(), p = G.players[me];
  $('#ltitle').textContent = A.online ? 'ロビー' : '練習モード';
  $('#lsub').textContent = A.online ? (A.host ? '友だちに部屋コードを教えてね。そろったら開始！' : 'ホストが開始するのを待っています') : 'CPUの数を決めて開始！';
  $('#code').textContent = A.online ? A.code : ''; $('#bCopy').classList.toggle('hide', !A.online); $('#codebox').classList.toggle('hide', !A.online);
  // 相手の職業は見えない（自分のだけ表示する）
  const team = G.mode === 'team', n0 = G.players.filter(q => q.team === 0).length, okTeam = !team || (G.players.length >= 4 && n0 * 2 === G.players.length);
  [...$('#modeBtns').children].forEach(b => { b.style.outline = (G.mode || 'solo') === b.dataset.m ? '3px solid var(--gold)' : ''; b.disabled = !A.host; });
  $('#modeNote').textContent = team ? `赤${n0}人・青${G.players.length - n0}人。${A.host ? '名前の横の色を押すとチームを変えられます' : '自分の色を押すとチームを変えられます'}` : '';
  $('#plist').innerHTML = G.players.map((q, j) => `<li><span>${team ? `<button class="tm t${q.team}" data-tm="${j}" ${A.host || j === me ? '' : 'disabled'}>${q.team ? '青' : '赤'}</button>` : ''}${esc(q.name)}${j === 0 && A.online ? ' <small>ホスト</small>' : ''}${q.id === A.me.id ? ' <small style="color:#ff8fab">あなた</small>' : ''}${q.cpu ? ' <small style="color:var(--t1)">CPU</small>' : ''}</span><small>${q.id === A.me.id ? esc(DB.cls(q.cls).name) : '<span style="color:var(--t1)">？</span>'}</small></li>`).join('');
  $('#classes').innerHTML = DB.classes.map(k => `<button class="btn ${p && p.cls === k.id ? 'on' : ''}" style="--k:${k.color}" data-c="${k.id}">${esc(k.name)}</button>`).join('') + `<button class="btn" style="--k:#868e96" data-c="random">🎲 ランダム</button>`;
  const k = DB.cls(p ? p.cls : DB.classes[0].id);
  $('#cdesc').innerHTML = `<b>${esc(k.name)}</b>　HP${k.hp + (DB.rules.hpBonus || 10)}（第1戦）・MP${k.mp}・毎ターン${k.draw}枚<br>${esc(k.desc)}<br>HPは1戦ごとに+${DB.hpGrowthFor(k)}ずつ大きくなります（最終戦は${k.hp + (DB.rules.hpBonus || 10) + 4 * DB.hpGrowthFor(k)}）。`;
  $('#cdeckGrid').innerHTML = k.starter.map(id => cardHTML(id).replace('class="card', 'class="card static')).join('');
  $('#hostBtns').classList.toggle('hide', !A.host);
  $('#diffBox').classList.toggle('hide', A.online);
  [...$('#diffBtns').children].forEach(b => { b.style.outline = (G.cpuLevel || 'normal') === b.dataset.d ? '3px solid var(--gold)' : ''; });
  $('#turnBox').classList.toggle('hide', !A.host);
  [...$('#turnBtns').children].forEach(b => { b.style.outline = (G.turnLimit || 12) === +b.dataset.t ? '3px solid var(--gold)' : ''; });
  $('#matchBox').classList.toggle('hide', !A.host);
  const mc = G.matchCount || 5, mr = $('#matchRange');
  if (document.activeElement !== mr) mr.value = mc;
  $('#matchLabel').textContent = mc + '戦';
  $('#bStart').classList.toggle('hide', !A.host); $('#bStart').disabled = G.players.length < 2 || !okTeam;
  $('#lhint').textContent = A.host ? (okTeam ? `${G.players.length}人（2〜10人）` : G.players.length < 4 ? 'チーム戦は4人から' : '赤と青を同じ人数にしてね') : '';
}
$('#modeBtns').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b && A.host) act({ kind: 'mode', cardId: b.dataset.m }); });
$('#plist').addEventListener('click', e => { const b = e.target.closest('[data-tm]'); if (b) act({ kind: 'team', target: +b.dataset.tm }); });
$('#classes').addEventListener('click', e => {
  const b = e.target.closest('[data-c]'); if (!b) return;
  if (b.dataset.c === 'random') { const ks = DB.classes; act({ kind: 'class', cardId: ks[Math.floor(Math.random() * ks.length)].id }); }
  else act({ kind: 'class', cardId: b.dataset.c });
});
$('#diffBtns').addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (b) act({ kind: 'difficulty', cardId: b.dataset.d }); });
$('#turnBtns').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) act({ kind: 'turnlimit', card: +b.dataset.t }); });
$('#matchRange').addEventListener('input', e => { $('#matchLabel').textContent = e.target.value + '戦'; });
$('#matchRange').addEventListener('change', e => { act({ kind: 'matchcount', card: +e.target.value }); });
$('#bAdd').onclick = () => { if (A.eng.addCpu()) broadcast(); };
$('#bDel').onclick = () => { if (A.eng.removeCpu()) broadcast(); };
$('#bStart').onclick = () => { if (A.eng.G.players.length >= 2 && A.eng.teamsOk()) { A.eng.startRun(); broadcast(); } };
$('#bCopy').onclick = () => { navigator.clipboard?.writeText(A.code).then(() => toast('コピーしました'), () => toast('コード: ' + A.code)); };

// ---------------- 対戦画面 ----------------
const others = () => { const G = A.G, n = G.players.length, me = Math.max(0, myIndex()), r = []; for (let s = 1; s < n; s++) r.push((me + s) % n); if (myIndex() < 0) r.unshift(me); return r; };
function seatPos(i) {
  if (i === myIndex()) return [190, 650];
  const o = others(), k = o.indexOf(i), m = o.length;
  const t = m === 1 ? 0.5 : k / (m - 1), a = (200 + 140 * t) * Math.PI / 180;
  return [800 + 530 * Math.cos(a), 625 + 295 * Math.sin(a)];
}
const plateHit = i => { const [x, y] = seatPos(i); return i === myIndex() ? [x, y] : [x, y - 70]; };
const needTarget = () => { const G = A.G, p = G && G.players[myIndex()]; if (A.sel < 0 || !p) return false; const c = DB.get(p.hand[A.sel]); return !!c && DB.targeted(c); };
const selCard = () => { const G = A.G, p = G && G.players[myIndex()]; return p && G.phase === 'turn' && G.turn === myIndex() && A.sel >= 0 ? DB.get(p.hand[A.sel]) : null; };
// 今クリックで選べる名札か（攻撃の相手／チーム戦の味方への回復・盾）
function pickable(i) {
  const G = A.G, me = myIndex(), P = G.players[me], q = G.players[i];
  if (!P || G.phase !== 'turn' || i === me || !q.alive) return false;
  if (!P.alive) return false;
  const c = selCard(); if (!c) return false;
  if (DB.targeted(c)) return isFoe(G, me, i) && !blocked(i);
  return G.mode === 'team' && DB.supportable(c) && !isFoe(G, me, i);
}
const blocked = j => targetBlocked(A.G, myIndex(), j);

// 状態異常・バフの説明（12種）。チップ／カード／名札・パネルで同じ文言を使う
const STATUS_HELP = {
  shield: '盾：ダメージを防ぐ。自分のターンのはじめに消える',
  burn: '火傷：自分のターンのはじめに火傷の数だけダメージ（盾を無視する）。つけた回ごとに3ターンで消える',
  poison: '毒：自分のターンのはじめに毒の数だけダメージ（盾を無視する）。毎ターン1減る',
  weak: '弱体：2つごとに与えるダメージが10%減る',
  vuln: '脆弱：受けるダメージが脆弱1つにつき+1増える',
  str: '筋力：攻撃ダメージが筋力の数だけ上がる',
  thorns: '棘：攻撃してきた相手に棘の数だけダメージを返す',
  combo: 'コンボ：同じターンの攻撃2枚目以降、ダメージ+30%、最大+150%',
  doubleNext: '次は2倍：次に使うカードの効果が2倍になる',
  regen: '再生：自分のターンのはじめにHPを回復する。1ターンに1減る',
  lucky: '幸運：大当たりの確率が上がる',
  rigged: 'イカサマ：次に使う運まかせカードが必ず大当たり',
  spring: '泉：3ターンに1回MP+1回復する。数字は次の発動までのターン数',
  ring: '指輪：3ターンに1回MP+1回復する。数字は次の発動までのターン数',
  guard: '勝者の守り：3ターンに1回、ターン開始時に盾+5。数字は次の発動までのターン数',
  evade: '変わり身：次に受ける攻撃カードを1回だけ必ずかわす（毒や火傷は防げない）',
  bounty: '賞金首：カードでこの人を倒した人はポイント+1（チーム戦では次の報酬の行動+1）',
  wisdom: '勝者の知恵：毎ターン、1枚多く引く',
  gangup: '袋叩き軽減：1ターンの間に受ける2回目以降の攻撃のダメージが減る（2回目-10%、3回目-20%、4回目以降-30%、端数は切り上げ）。自分のターンが来たら数え直す',
};
// 効果の説明文（袋叩き軽減は今の軽減%を差し込む）
function effectText(p, x) {
  if (x.startsWith('stance:')) { const s = x.slice(7); return `${STANCE_NAME(s)}：この試合の間ずっと、${DB.stances[s]}`; }
  if (x === 'gangup') return STATUS_HELP.gangup.replace('袋叩き軽減', `袋叩き軽減 -${Math.min(30, (p.hitCount || 0) * 10)}%`);
  return STATUS_HELP[x];
}
function cardEffectKeys(c) {
  if (!c) return [];
  const k = [], add = x => { if (!k.includes(x)) k.push(x); };
  if ((c.shield || 0) > 0 || (c.shieldMax || 0) > 0) add('shield');
  if ((c.burn || 0) > 0) add('burn');
  if ((c.poison || 0) > 0) add('poison');
  if ((c.weak || 0) > 0) add('weak');
  if ((c.vuln || 0) > 0 || (c.selfVuln || 0) > 0) add('vuln');
  if ((c.str || 0) > 0) add('str');
  if ((c.thorns || 0) > 0) add('thorns');
  if (DB.hits(c)) add('combo');
  if (c.doubleNext) add('doubleNext');
  if ((c.regen || 0) > 0) add('regen');
  if ((c.luckBuff || 0) > 0) add('lucky');
  if (c.rig) add('rigged');
  if (c.evade > 0) add('evade');
  if (c.bounty) add('bounty');
  return k;
}
function cardEffectHelpHTML(c) {
  const keys = cardEffectKeys(c);
  if (!keys.length) return '';
  return `<div style="margin-top:6px;border-top:1px solid rgba(255,255,255,.18);padding-top:6px">` + keys.map(x => `<div style="font-size:13px;color:#e9ecef;line-height:1.55">${STATUS_HELP[x]}</div>`).join('') + `</div>`;
}
function playerEffectKeys(p) {
  if (!p) return [];
  const k = [];
  for (const x of p.stances || []) k.push('stance:' + x);
  if (p.shield) k.push('shield');
  if (p.burn) k.push('burn');
  if (p.poison) k.push('poison');
  if (p.weak) k.push('weak');
  if (p.vuln) k.push('vuln');
  if (p.str) k.push('str');
  if (p.thorns) k.push('thorns');
  if (p.hitCount > 0) k.push('gangup'); // 袋叩き軽減：攻撃された回数が多いほど次に受ける攻撃が軽くなる
  if (p.combo > 1) k.push('combo');
  if (p.doubleNext) k.push('doubleNext');
  if (p.regen) k.push('regen');
  if (p.lucky) k.push('lucky');
  if (p.rigged) k.push('rigged');
  if (p.relics && (p.relics.includes('mana_spring') || p.champBuff === 'champ_spring')) k.push('spring');
  if (p.relics && p.relics.includes('mana_ring')) k.push('ring');
  if (p.champBuff === 'champ_guard') k.push('guard');
  if (p.champBuff === 'champ_wisdom') k.push('wisdom');
  if (p.evade) k.push('evade');
  if (p.bounty) k.push('bounty');
  return k;
}
function playerEffectTitle(p) {
  const keys = playerEffectKeys(p);
  if (!keys.length) return 'いま効いている効果はありません';
  return keys.map(x => effectText(p, x)).join('\n');
}
function showClassTip(el, clsId) {
  const tip = $('#tip'); if (!tip || !clsId) return;
  const k = DB.cls(clsId);
  tip.innerHTML = `<b>${esc(k.name)}の説明（パッシブ）</b><div style="margin-top:4px"><div style="font-size:14px;line-height:1.6">${esc(k.desc)}</div></div>`;
  const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect(), kk = sr.width / 1600;
  const cx = (r.left - sr.left) / kk + r.width / kk / 2, y = (r.top - sr.top) / kk, th = tip.offsetHeight;
  tip.style.left = `${Math.max(10, Math.min(1250, cx - 170))}px`;
  tip.style.top = `${y - th - 10 >= 6 ? y - th - 10 : Math.min(892 - th, y + r.height / kk + 10)}px`;
  tip.style.opacity = 1;
}
function showPlayerTip(el, pl) {
  const tip = $('#tip'); if (!tip || !pl) return;
  const keys = playerEffectKeys(pl);
  const list = keys.length ? keys.map(x => `<div style="font-size:14px;line-height:1.6">${effectText(pl, x)}</div>`).join('') : '<div class="h">いま効いている効果はありません</div>';
  tip.innerHTML = `<b>${esc(pl.name)} についている効果</b><div style="margin-top:4px">${list}</div>`;
  const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect(), k = sr.width / 1600;
  const cx = (r.left - sr.left) / k + r.width / k / 2, y = (r.top - sr.top) / k, th = tip.offsetHeight;
  tip.style.left = `${Math.max(10, Math.min(1250, cx - 170))}px`;
  tip.style.top = `${y - th - 10 >= 6 ? y - th - 10 : Math.min(892 - th, y + r.height / k + 10)}px`;
  tip.style.opacity = 1;
}
const STANCE_NAME = x => (DB.cards.find(c => c.stance === x) || {}).name || '構え';
function statusChips(p) {
  const s = [];
  if (p.bounty) s.push(['賞金首', '#ffd43b', STATUS_HELP.bounty]);
  if (p.evade) s.push(['変わり身' + (p.evade > 1 ? p.evade : ''), '#a5d8ff', STATUS_HELP.evade]);
  for (const x of p.stances || []) s.push([STANCE_NAME(x) + (x === 'warrior' ? ` ${p.atkCnt % 4}/4` : ''), '#1b1f3b', '', 'stc']);
  if (p.shield) s.push(['盾' + p.shield, '#74c0fc', STATUS_HELP.shield]);
  if (p.burn) s.push(['火傷' + p.burn, '#ff922b', STATUS_HELP.burn]);
  if (p.poison) s.push(['毒' + p.poison, '#69db7c', STATUS_HELP.poison]);
  if (p.weak) s.push(['弱体' + p.weak, '#b197fc', STATUS_HELP.weak]);
  if (p.vuln) s.push(['脆弱' + p.vuln, '#e599f7', STATUS_HELP.vuln]);
  if (p.str) s.push(['筋力' + (p.str > 0 ? '+' : '') + p.str, '#ffa94d', STATUS_HELP.str]);
  if (p.thorns) s.push(['棘' + p.thorns, '#dee2e6', STATUS_HELP.thorns]);
  if (p.combo > 1) s.push(['コンボ' + p.combo, '#ffd43b', STATUS_HELP.combo]);
  if (p.doubleNext) s.push(['次は2倍', '#ff8fab', STATUS_HELP.doubleNext]);
  if (p.regen) s.push(['再生' + p.regen, '#8ce99a', STATUS_HELP.regen]);
  if (p.lucky) s.push(['幸運' + p.lucky, '#f783ac', STATUS_HELP.lucky]);
  if (p.rigged) s.push(['イカサマ', '#f783ac', STATUS_HELP.rigged]);
  if (p.relics && (p.relics.includes('mana_spring') || p.champBuff === 'champ_spring')) { const rem = ((3 - (p.turnsTaken % 3)) % 3) || 3; s.push(['泉あと' + rem, '#74c0fc', STATUS_HELP.spring]); }
  if (p.relics && p.relics.includes('mana_ring')) { const rem = ((3 - (p.turnsTaken % 3)) % 3) || 3; s.push(['指輪あと' + rem, '#74c0fc', STATUS_HELP.ring]); }
  if (p.champBuff === 'champ_guard') { const rem = ((3 - (p.turnsTaken % 3)) % 3) || 3; s.push(['守りあと' + rem, '#74c0fc', STATUS_HELP.guard]); }
  if (p.champBuff === 'champ_wisdom') s.push(['知恵', '#74c0fc', STATUS_HELP.wisdom]);
  return s.map(([t, c, , k]) => `<span class="chip ${k || ''}" style="color:${c}">${t}</span>`).join('');
}

// 残りターン数は状態Gだけで計算する（参加者側にはエンジンがないため）。計算式はエンジンの turnsLeft() と同じ
function turnsLeftG(G) {
  if (!G) return null;
  if (G.turnLimit === -1) return -1;
  const total = (G.turnLimit || DB.rules.roundsPerMatch || 12) * G.players.length;
  return Math.max(0, total - G.turnNo + (G.phase === 'turn' ? 1 : 0));
}

function renderBattle(prevPhase) {
  const G = A.G, me = myIndex(), P = G.players[me], turn = G.phase === 'turn';
  const myTurn = turn && G.turn === me;
  const tl = (G.phase === 'turn' || G.phase === 'draft') ? turnsLeftG(G) : null;
  $('#chip').textContent = `${A.online ? '部屋 ' + A.code : '練習モード'}・第${G.round}戦 / 全${G.rounds}戦` + (tl === null ? '' : tl < 0 ? '・ターン無制限' : `・終了まであと${tl}ターン`);
  // 相手の名札
  const o = others(), sc = o.length <= 5 ? 1 : o.length <= 7 ? .86 : .74;
  $('#plates').innerHTML = o.map(i => {
    const q = G.players[i], k = DB.cls(q.cls), [x, y] = seatPos(i);
    const pick = pickable(i), foe = isFoe(G, me, i), team = G.mode === 'team';
    const tip = pick ? (foe ? '▼ クリックで狙う' : '▼ この味方に使う') : myTurn && needTarget() && q.alive && foe && blocked(i) ? '<span style="color:#868e96">連続では狙えない</span>' : '';
    const st = G.phase === 'turn' ? (q.alive ? '' : '<span class="chip">脱落</span>') + statusChips(q) + `<span class="chip">手札${q.hand.length}</span>` : `<span class="chip" style="color:#ffc078">${team ? (q.rank === 1 ? '勝ち' : '負け') : q.rank + '位'} +${q.lastGain}</span>`;
    return `<div class="plate glass ${team ? 'tm' + q.team : ''} ${pick ? 'pick' : ''} ${turn && G.turn === i ? 'turn' : ''} ${turn && !q.alive ? 'dead' : ''}" data-i="${i}" title="${esc(playerEffectTitle(q))}" style="left:${x}px;top:${y}px;--s:${sc}">
      <div class="hd" style="--c:${k.color}"><span>${team ? `<em class="tm t${q.team}">${q.team ? '青' : '赤'}${foe ? '' : '・味方'}</em>` : ''}<span data-cls="${q.cls}" style="cursor:help">${esc(k.name)}${q.cpu ? '・CPU' : ''}</span></span><span>${q.points}pt</span></div>
      <div class="row"><span class="nm">${esc(q.name)}</span><span class="hp">HP <b>${Math.max(0, q.hp)}</b>/${q.maxHp}</span></div>
      <div class="bar"><i style="width:calc(${Math.max(0, q.hp) / q.maxHp * 100}% - 4px)"></i><u style="width:${Math.min(1, q.shield / q.maxHp) * 100}%"></u></div>
      <div class="st">${st}</div><div class="pv"></div>${tip ? `<div class="tip">${tip}</div>` : ''}</div>`;
  }).join('');
  $('#glows').innerHTML = o.map(i => { const q = G.players[i], [x, y] = seatPos(i);
    return `<div class="seatglow ${pickable(i) ? 'pick' : turn && G.turn === i ? 'turn' : ''}" style="--c:${DB.cls(q.cls).color};left:${x}px;top:${y + 28 * sc}px;opacity:${q.alive || !turn ? '' : .15}"></div>`; }).join('');

  // 自分
  if (P) {
    const k = DB.cls(P.cls);
    $('#mhd').style.setProperty('--c', k.color);
    $('#mtm').className = G.mode === 'team' ? 'tm t' + P.team : 'hide'; $('#mtm').textContent = P.team ? '青' : '赤';
    $('#mcls').textContent = k.name; $('#mpt').textContent = P.points + 'pt';
    $('#mnm').innerHTML = esc(P.name) + '<small>あなた</small>';
    $('#mhp').textContent = Math.max(0, P.hp); $('#mmax').textContent = P.maxHp;
    $('#mbar').style.width = `calc(${Math.max(0, P.hp) / P.maxHp * 100}% - 4px)`; $('#msh').style.width = `${Math.min(1, P.shield / P.maxHp) * 100}%`;
    $('#mp').innerHTML = Array.from({ length: Math.max(P.maxMp, P.mp) }, (_, i) => `<i class="${i < P.mp ? '' : 'off'}"></i>`).join('') + `<span>MP ${P.mp}/${P.maxMp}</span>`;
    $('#mst').innerHTML = !P.alive && turn ? '<span class="chip">脱落（観戦中）</span>' : statusChips(P);
    $('#pile').textContent = `山札${P.pile.length}・捨て札${P.discard.length}・廃棄${P.exhaust.length}・デッキ${P.deck.length}`;
    $('#me').style.outline = myTurn ? '4px solid rgba(242,193,78,.7)' : '';
    $('#me').title = playerEffectTitle(P);
    $('#relics').innerHTML = P.relics.map(id => { const r = DB.relic(id); return r ? `<i title="${esc(r.name)}：${esc(r.desc)}"><svg><use href="#i-${r.icon}"/></svg></i>` : ''; }).join('');
  }
  // バナー
  $('#banner').classList.toggle('mine', myTurn);
  if (turn) {
    const cur = G.players[G.turn];
    $('#bt').textContent = myTurn ? 'あなたのターン！' : `${cur ? cur.name : ''} のターン`;
    $('#bs').textContent = myTurn ? 'カードを選んで使おう。終わったら「ターン終了」' : G.log[G.log.length - 1] || '';
  } else { $('#bt').textContent = G.phase === 'over' ? 'ゲーム終了' : `第${G.round}戦 終了`; $('#bs').textContent = G.log[G.log.length - 1] || ''; }
  $('#end').disabled = !myTurn;
  // ログ
  $('#lg').innerHTML = G.log.slice(-5).map(l => `<li>${esc(l)}</li>`).join('');
  renderHand(P, myTurn);
  const sc0 = selCard(), sup = !!sc0 && G.mode === 'team' && DB.supportable(sc0) && others().some(pickable);
  $('#hint').textContent = sup ? '味方の名札をクリックでその人に。もう一度カードで自分に' : '狙う相手をクリック（Escでやめる）';
  $('#hint').classList.toggle('on', myTurn && (needTarget() || sup));
  renderPreview();
  effects(prevPhase);
}

// ---------------- ダメージの予告 ----------------
// 選んでいるカード（なければカーソルを合わせているカード）で、相手のHPがいくつ減るかを名札に出す
function renderPreview() {
  const G = A.G, me = myIndex(), P = G && G.players[me];
  document.querySelectorAll('.plate').forEach(el => {
    const i = +el.dataset.i, q = G && G.players[i], b = el.querySelector('.pv'); if (!b) return;
    b.className = 'pv'; b.innerHTML = '';
    if (!P || !q || G.phase !== 'turn' || G.turn !== me || !q.alive || !isFoe(G, me, i)) return;
    const c = DB.get(P.hand[A.sel >= 0 ? A.sel : A.hov]); if (!c || c.unplayable || !DB.hits(c) || (DB.targeted(c) && blocked(i))) return;
    const v = previewDamage(P, q, c); if (!v) return;
    const kill = v.min >= q.hp, rng = v.min === v.max ? v.min : `${v.min}〜${v.max}`;
    b.className = 'pv on' + (kill ? ' kill' : v.max === 0 ? ' zero' : '');
    b.innerHTML = v.evade ? 'かわされる' : `${v.max === 0 ? '0' : '-' + rng}${kill ? '<small>たおせる！</small>' : v.max === 0 && v.rawMax > 0 ? '<small>盾で防がれる</small>' : c.target === 'random' && others().filter(j => G.players[j].alive && isFoe(G, me, j)).length > 1 ? '<small>当たれば</small>' : ''}`;
  });
}
// ---------------- スタンプ ----------------
$('#stampBox').innerHTML = STAMPS.map((s, k) => `<button class="btn grey" data-st="${k}">${esc(s)}</button>`).join('');
$('#stampBtn').onclick = () => $('#stampBox').classList.toggle('hide');
$('#stampBox').addEventListener('click', e => { const b = e.target.closest('[data-st]'); if (!b) return; act({ kind: 'stamp', card: +b.dataset.st }); $('#stampBox').classList.add('hide'); });
const bubbles = {};
function bubble(i, txt) {
  const mine = i === myIndex(), [x, y] = seatPos(i), d = document.createElement('div');
  if (bubbles[i]) bubbles[i].remove();
  d.className = 'bubble' + (mine ? ' mine' : ''); d.textContent = txt;
  d.style.cssText = mine ? 'left:200px;top:575px' : `left:${x}px;top:${Math.max(200, y - 150)}px`;
  stage.append(d); bubbles[i] = d; setTimeout(() => { d.remove(); if (bubbles[i] === d) delete bubbles[i]; }, 2800);
}
function socialFx() {
  const G = A.G, first = A.stampNo === undefined;
  for (const s of G.stamps || []) if (!first && s.no > A.stampNo && G.phase === 'turn') { bubble(s.i, STAMPS[s.s]); sfx('click'); }
  A.stampNo = G.stampNo || 0;
}

function cardHTML(id, k) {
  const c = DB.get(id);
  if (!c) return `<div class="card" style="--c:#555;--m:#888"><div class="in"></div></div>`;
  const col = DB.colorOf(c), m = DB.metal(c), d = DB.describe(c), kw = DB.keywords(c), pw = DB.powerText(c);
  return `<div class="card ${c.rarity === 'rare' ? 'rare' : ''}" style="--c:${col};--m:${m}" ${k != null ? `data-k="${k}"` : ''} data-id="${esc(id)}">
  <div class="in"><div class="nm ${c.upgraded ? 'up' : ''}" style="${c.name.length > 6 ? 'font-size:13px' : c.name.length > 5 ? 'font-size:15px' : ''}">${esc(c.name)}</div>
  <div class="art"><svg><use href="#i-${DB.iconKey(c)}"/></svg></div>
  <div class="ty">${DB.typeName(c)}・${DB.rarityName(c)}</div>
  <div class="ds ${d.length > 26 ? 'sm' : ''}"><span>${esc(d)}${kw ? `<em>${kw}</em>` : ''}</span></div></div>
  <div class="pw ${c.upgraded ? 'up' : ''}" style="${pw.length > 5 ? 'font-size:15px' : ''}">${esc(pw)}</div><div class="cost ${c.unplayable ? 'x' : ''}">${c.unplayable ? '×' : c.cost}</div>
  ${k != null && k < 10 ? `<div class="key">${(k + 1) % 10}</div>` : ''}</div>`;
}
let handSig = '';
// つなぎのカードの条件がそろっているか（そろっていたら手札で光らせる）
function linked(P, c) {
  const G = A.G, me = myIndex();
  if (c.when) return condOn(P, c);
  if (c.ifPoison) return G.players.some((q, j) => q.alive && isFoe(G, me, j) && q.poison > 0);
  if (c.perStolen) return (P.stolen || []).length > 0;
  if (c.perUsed) return (P.used || 0) >= 2;
  if (c.perStr) return P.str >= 2;
  return false;
}
function renderHand(P, myTurn) {
  const hand = A.G.phase === 'turn' && P && P.alive ? P.hand : [];
  const sig = hand.join(',') + '|' + A.sel + '|' + myTurn + '|' + (P ? P.mp : 0) + '|' + hand.map(id => { const c = DB.get(id); return c && myTurn && linked(P, c) ? 1 : 0; }).join('');
  if (sig === handSig) return; handSig = sig;
  const n = hand.length, mid = (n - 1) / 2, W = 850;
  $('#hand').innerHTML = hand.map((id, k) => cardHTML(id, k)).join('');
  [...$('#hand').children].forEach((el, k) => {
    const d = k - mid, sel = k === A.sel, c = DB.get(hand[k]);
    el.style.left = `${W / 2 + d * Math.min(146, (W - 180) / Math.max(1, n - 1))}px`; el.style.zIndex = sel ? 50 : k;
    el.style.transform = sel ? 'translateY(-70px) scale(1.04)' : `translateY(${d * d * 4}px) rotate(${d * 3}deg) scale(.86)`;
    if (!myTurn || !c || c.unplayable || c.cost > P.mp) el.classList.add('no'); else if (linked(P, c)) el.classList.add('link');
    if (sel) el.classList.add('sel');
  });
}
function clickCard(k) {
  const G = A.G, me = myIndex(), P = G && G.players[me];
  if (!P || G.phase !== 'turn' || G.turn !== me) return toast('今はあなたのターンではありません');
  const id = P.hand[k], c = DB.get(id); if (!c) return;
  if (c.unplayable) return toast('このカードは使えません');
  if (c.cost > P.mp) return toast('MPが足りません');
  if (c.stance && inStance(P, c.stance) && A.sel !== k) toast('この構えにはもう入っています（重なりません）');
  const dupStance = c.stance && inStance(P, c.stance);
  if (A.sel === k) { if (!DB.targeted(c)) { A.sel = -1; act({ kind: 'play', card: k, cardId: id, target: -1 }); } return; }
  A.sel = k; handSig = ''; render(A.phase);
  if (!dupStance && !DB.targeted(c) && !(G.mode === 'team' && DB.supportable(c))) toast('もう一度クリックで使う');
}
function clickSeat(i) {
  if (!needTarget() && !pickable(i)) return;
  const q = A.G.players[i]; if (!q || !q.alive) return;
  if (needTarget() && !isFoe(A.G, myIndex(), i)) return toast('味方は攻撃できません');
  if (needTarget() && blocked(i)) return toast('同じ相手は連続で狙えません');
  const P = A.G.players[myIndex()], k = A.sel; A.sel = -1;
  act({ kind: 'play', card: k, cardId: P.hand[k], target: i });
}
$('#hand').addEventListener('click', e => { const el = e.target.closest('.card'); if (el) clickCard(+el.dataset.k); });
$('#plates').addEventListener('click', e => { const el = e.target.closest('.plate'); if (el) clickSeat(+el.dataset.i); });
let plateTipEl = null, plateClsEl = null;
$('#plates').addEventListener('mouseover', e => {
  const clsEl = e.target.closest('[data-cls]');
  if (clsEl && A.G) { if (clsEl !== plateClsEl) { plateClsEl = clsEl; showClassTip(clsEl, clsEl.dataset.cls); } return; }
  plateClsEl = null;
  const el = e.target.closest('.plate'); if (el === plateTipEl) return; plateTipEl = el;
  if (el && A.G) { const q = A.G.players[+el.dataset.i]; if (q) showPlayerTip(el, q); } else $('#tip').style.opacity = 0;
});
$('#plates').addEventListener('mouseleave', () => { plateTipEl = null; plateClsEl = null; $('#tip').style.opacity = 0; });
$('#mcls').addEventListener('mouseover', e => { e.stopPropagation(); const P = A.G && A.G.players[myIndex()]; if (P) showClassTip($('#mcls'), P.cls); });
$('#me').addEventListener('mouseover', e => { if (e.target.closest('.card')) return; const P = A.G && A.G.players[myIndex()]; if (P) showPlayerTip($('#me'), P); });
$('#me').addEventListener('mouseleave', () => { $('#tip').style.opacity = 0; });
$('#end').onclick = () => { A.sel = -1; act({ kind: 'end' }); };
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || !A.G || A.G.phase !== 'turn') return;
  if (e.key === ' ') { e.preventDefault(); if (A.G.turn === myIndex()) $('#end').click(); }
  else if (e.key === 'Escape') { A.sel = -1; handSig = ''; render(A.phase); }
  else if (/^[0-9]$/.test(e.key)) { const k = (+e.key + 9) % 10; if (k < (A.G.players[myIndex()]?.hand.length || 0)) clickCard(k); }
});
// カードの説明
$('#hand').addEventListener('mouseover', e => {
  const el = e.target.closest('.card'), tip = $('#tip'), hv = el ? +el.dataset.k : -1; if (hv !== A.hov) { A.hov = hv; renderPreview(); } if (!el) { tip.style.opacity = 0; return; }
  const c = DB.get(el.dataset.id); if (!c) return;
  const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect(), k = sr.width / 1600, kw = DB.keywords(c);
  tip.innerHTML = `<b>${esc(c.name)}</b>　MP${c.cost}<br>${esc(DB.describe(c))}${cardEffectHelpHTML(c)}${kw ? `<div class="k">${kw}</div><div class="h">${DB.keywordHelp}</div>` : ''}<div class="h">${DB.targeted(c) ? 'クリック → 狙う相手の名札をクリック' : 'もう一度クリックで使う'}</div>`;
  tip.style.left = `${Math.min(1240, Math.max(10, (r.left - sr.left) / k - 70))}px`; tip.style.top = '400px'; tip.style.opacity = 1;
});
$('#hand').addEventListener('mouseleave', () => { $('#tip').style.opacity = 0; A.hov = -1; renderPreview(); });
// ロビーの初期デッキ・報酬の選択肢とデッキ・デッキ表示のカードにも説明ツールチップ
function showTipFor(el) {
  const tip = $('#tip'), c = DB.get(el.dataset.id); if (!c) { tip.style.opacity = 0; return; }
  const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect(), k = sr.width / 1600, kw = DB.keywords(c);
  tip.innerHTML = `<b>${esc(c.name)}</b>　MP${c.cost}<br>${esc(DB.describe(c))}${cardEffectHelpHTML(c)}${kw ? `<div class="k">${kw}</div><div class="h">${DB.keywordHelp}</div>` : ''}`;
  const cx = (r.left - sr.left) / k + r.width / k / 2, y = (r.top - sr.top) / k, th = tip.offsetHeight;
  tip.style.left = `${Math.max(10, Math.min(1250, cx - 170))}px`;
  tip.style.top = `${y - th - 10 >= 6 ? y - th - 10 : Math.min(892 - th, y + r.height / k + 10)}px`;
  tip.style.opacity = 1;
}
let tipEl = null;
['#lobby', '#draft', '#reward', '#deckView', '#codex'].forEach(s => {
  const box = $(s);
  box.addEventListener('mouseover', e => { const el = e.target.closest('.card'); if (el === tipEl) return; tipEl = el; if (el) showTipFor(el); else $('#tip').style.opacity = 0; });
  box.addEventListener('mouseleave', () => { tipEl = null; $('#tip').style.opacity = 0; });
});

// タイマー
setInterval(() => {
  syncBGM();
  const G = A.G; if (!G) return;
  const left = Math.max(0, A.endAt - performance.now() / 1000);
  if (G.phase === 'turn') $('#ti').style.width = `${left / DB.rules.turnSeconds * 100}%`;
  if (G.phase === 'reward') $('#rtime').textContent = `のこり ${Math.ceil(left)} 秒`;
  if (G.phase === 'draft') $('#dtime').textContent = `のこり ${Math.ceil(left)} 秒`;
  if (G.phase === 'matchend') $('#meCount').textContent = `進んだ人：${G.players.filter(q => q.readyNext).length}/${G.players.length}人　・　のこり ${Math.ceil(left)} 秒で自動で進みます`;
}, 200);

// ---------------- 演出 ----------------
const ctx = $('#fx').getContext('2d'); let parts = [];
function burst(x, y, cols, n = 40, sp = 9) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, v = sp * (.3 + Math.random()); parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, l: 1, c: cols[i % cols.length], r: 3 + Math.random() * 5 }); } }
function loop() {
  ctx.clearRect(0, 0, 1600, 900); parts = parts.filter(p => (p.l -= .022) > 0);
  for (const p of parts) { p.x += p.vx; p.y += p.vy; p.vy += .25; p.vx *= .97; ctx.globalAlpha = p.l; ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * p.l, 0, 6.28); ctx.fill(); }
  ctx.globalAlpha = 1;
  const now = performance.now(); fxq = fxq.filter(f => now - f.t0 < FX2.dur[f.kind] * 1000);
  for (const f of fxq) if (now >= f.t0) FX2.draw(ctx, f.kind, (now - f.t0) / (FX2.dur[f.kind] * 1000), f.x, f.y, f.s, f.col);
  requestAnimationFrame(loop);
}
setTimeout(loop, 0);
function slash(a, b, col) {
  let t = 0; const cx = (a[0] + b[0]) / 2, cy = Math.min(a[1], b[1]) - 160;
  const step = () => { t += .07; const u = Math.min(t, 1), x = (1 - u) ** 2 * a[0] + 2 * (1 - u) * u * cx + u * u * b[0], y = (1 - u) ** 2 * a[1] + 2 * (1 - u) * u * cy + u * u * b[1];
    for (let i = 0; i < 4; i++) parts.push({ x, y, vx: (Math.random() - .5) * 2, vy: (Math.random() - .5) * 2, l: .6, c: i % 2 ? '#fff' : col, r: 6 }); if (t < 1) requestAnimationFrame(step); };
  step();
}
function pop(x, y, txt, col, delay = 0, small = false) { setTimeout(() => { const d = document.createElement('div'); d.className = 'pop' + (small ? ' small' : ''); d.textContent = txt; d.style.cssText = `left:${x}px;top:${y}px;color:${col}`; stage.append(d); setTimeout(() => d.remove(), 1400); }, delay); }
function shake() { const w = $('#wrap'); w.classList.remove('shake'); void w.offsetWidth; w.classList.add('shake'); }
function flash() { $('#flash').style.opacity = 1; setTimeout(() => $('#flash').style.opacity = 0, 120); }
function big(t) { const b = $('#big'); b.textContent = t; b.classList.remove('on'); void b.offsetWidth; b.classList.add('on'); }
// イラスト調のエフェクト（fx2.js）。自分のときは画面中央に大きく、他の人のときはその人の名札のところに出す
// 同じ人に同時にいくつか起きたら、少しずつずらして順番に見せる
let fxq = [];
function showFx(kind, idx, col) {
  const t = performance.now(), mine = idx === undefined || idx === null || idx === myIndex(), seat = mine ? -1 : idx;
  if (fxq.some(f => f.seat === seat && f.kind === kind && t - f.t0 < 150)) return;
  const [x, y, s] = mine ? [800, 414, 1.75] : [...plateHit(idx), 1];
  const last = fxq.filter(f => f.seat === seat).reduce((m, f) => Math.max(m, f.t0 + 380), t);
  fxq.push({ kind, seat, x, y, s, col, t0: Math.min(last, t + 1200) });
}
// 攻撃の絵はカードの職業で変える
function attackFx(c) {
  if (!c) return 'slash';
  if (c.cls === 'neutral') return c.name.includes('爆') ? 'fire' : 'slash';
  return { thief: 'dagger', ninja: 'shuriken', mage: 'magic', priest: 'holy', alchemist: 'flask', hexer: 'curse', gambler: 'dice' }[c.cls] || 'slash';
}
let toastT; function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 1600); }

function effects(prevPhase) {
  const G = A.G, me = myIndex();
  socialFx();
  let justPlayedHeal = false, hitCard = null;
  // 使われたカード
  if (G.phase === 'turn' && G.shownNo !== A.shownNo && G.shownCard) {
    if (A.shownNo >= 0 || prevPhase === 'turn') {
      // 状態がまとめて届いて途中のカード表示が飛んだときは、飛ばされたカードの音（他の人の炎カードなど）もここで鳴らす
      for (const h of (G.shownHist || []).filter(h => h.no > A.shownNo && h.no < G.shownNo)) { const hc = DB.get(h.id); if (hc) sfx(cardSound(hc) || 'play'); }
      $('#played').innerHTML = cardHTML(G.shownCard); clearTimeout(effects.t); effects.t = setTimeout(() => $('#played').innerHTML = '', 2200);
      const c = DB.get(G.shownCard), col = DB.colorOf(c); hitCard = c && DB.hits(c) ? c : null;
      sfx(cardSound(c) || 'play');
      if (c) {
        if ((c.createN || 0) > 0) { sfx('brew'); showFx('brew', G.shownBy); }
        else if (c.id === 'potion' || c.id === 'n_elixir' || c.rarity === 'brew' || (c.heal || 0) > 0 || (c.cleanseN || 0) > 0 || c.cleanse) { justPlayedHeal = true; sfx('potion'); showFx('heal', G.shownBy); }
      }
      for (const j of G.shownTargets || []) slash(plateHit(G.shownBy), plateHit(j), col);
      for (const f of G.fx || []) { if (f.t === 'jackpot') { sfx('jackpot'); big(`大当たり！ ×${f.mult}`); showFx('jackpot', G.shownBy); } if (f.t === 'miss') big('ハズレ…'); if (f.t === 'crit') { sfx('crit'); big('会心！'); showFx('crit', G.shownBy); } if (f.t === 'stance') { sfx('buff'); big(c ? c.name + '！' : '構え！'); showFx('buff', G.shownBy); } if (f.t === 'evade') { const [x, y] = plateHit(f.i); pop(x, y - 30, 'かわした！', '#a5d8ff', 0, true); sfx('buff'); } if (f.t === 'bounty') { setTimeout(() => big(G.mode === 'team' ? '賞金首を討ち取った！' : '賞金首！ ポイント+1'), 700); sfx('jackpot'); } }
    }
  }
  A.shownNo = G.shownNo;
  if (G.phase === 'turn' && prevPhase === 'turn') {
    G.players.forEach((p, i) => {
      const b = A.snaps[p.id]; if (!b) return;
      const [x, y] = plateHit(i), isMe = i === me, list = [];
      if (p.hp < b.hp) { const d = b.hp - p.hp; list.push(['-' + d, '#ff4d6d']);
        const dotTurn = A.lastTurn !== G.turnNo && G.turn === i && (b.burn > 0 || b.poison > 0);
        if (dotTurn) {
          if (b.poison > 0) { sfx('poison'); showFx('poison', i); }
          if (b.burn > 0) { sfx('burn'); showFx('fire', i); }
        } else { if (!hitCard) sfx('attack'); showFx(attackFx(hitCard), i, hitCard ? DB.colorOf(hitCard) : undefined); }
        if (isMe) { flash(); shake(); if (!dotTurn) sfx('hit'); } else if (d >= 10) shake();
        document.querySelector(`.plate[data-i="${i}"]`)?.classList.add('shk'); }
      else if (p.hp > b.hp) { if (isMe) sfx('heal'); list.push(['+' + (p.hp - b.hp), '#69db7c']); if (!justPlayedHeal) showFx('heal', i); }
      if (p.shield > b.shield) { list.push(['盾+' + (p.shield - b.shield), '#74c0fc']); sfx('shield'); showFx('shield', i); }
      if (p.burn > b.burn) { list.push(['火傷' + p.burn, '#ff922b']); sfx('burn'); showFx('fire', i); }
      if (p.poison > b.poison) { list.push(['毒' + p.poison, '#69db7c']); sfx('poison'); showFx('poison', i); }
      if (p.weak > b.weak) list.push(['弱体', '#b197fc']);
      if (p.vuln > b.vuln) list.push(['脆弱', '#e599f7']);
      if (p.weak > b.weak || p.vuln > b.vuln) { sfx('debuff'); showFx('debuff', i); }
      if (p.str > b.str || p.thorns > b.thorns) { sfx('buff'); showFx('buff', i); }
      if (p.evade > b.evade) { list.push(['変わり身', '#a5d8ff']); sfx('buff'); showFx('buff', i); }
      if (p.bounty && !b.bounty) { list.push(['賞金首！', '#ffd43b']); sfx('debuff'); showFx('debuff', i); }
      if (p.str > b.str) list.push(['筋力+' + (p.str - b.str), '#ffa94d']);
      if (p.thorns > b.thorns) list.push(['棘+' + (p.thorns - b.thorns), '#dee2e6']);
      if (b.alive && !p.alive) { list.push(['脱落', '#adb5bd']); burst(x, y, ['#6b5b4b', '#c9b79c'], 50, 4); }
      list.forEach(([t, c], k) => pop(x, y - 30 - (isMe ? 40 : 0), t, c, k * 260, !t.startsWith('-')));
    });
    if (G.turn === me && A.lastTurn !== G.turnNo) toast('あなたのターン！');
  }
  if (G.phase === 'turn' && prevPhase && prevPhase !== 'turn') { big(`第${G.round}戦 開始！`); }
  if (G.phase === 'turn' && prevPhase && A.lastTurn !== G.turnNo) sfx('turn');
  if (prevPhase === 'turn' && (G.phase === 'matchend' || G.phase === 'reward' || G.phase === 'over')) {
    const w = G.players.find(p => p.rank === 1); big(!w ? '試合終了' : `${G.mode === 'team' ? TEAM_NAME[G.winTeam] : w.name} の勝ち！`); sfx('end');
    burst(800, 380, ['#ff5c8a', '#ffd43b', '#4c8dff', '#69db7c'], 160, 14);
  }
  A.lastTurn = G.turnNo;
  A.snaps = {}; for (const p of G.players) A.snaps[p.id] = { hp: p.hp, shield: p.shield, burn: p.burn, poison: p.poison, weak: p.weak, vuln: p.vuln, str: p.str, thorns: p.thorns, evade: p.evade, bounty: p.bounty, alive: p.alive };
}

// ---------------- 試合終了の確認画面 ----------------
function renderMatchEnd() {
  const G = A.G, P = G.players[myIndex()];
  const w = G.players.find(q => q.rank === 1);
  $('#meTitle').textContent = `第${G.round}戦 終了！`;
  const team = G.mode === 'team', mv = team && G.players[G.mvp];
  $('#meWinner').textContent = team ? `${TEAM_NAME[G.winTeam]}の勝ち！　MVP：${mv ? mv.name : ''}` : w ? `勝者：${w.name}` : '';
  $('#meSub').textContent = G.round >= G.rounds ? `全${G.rounds}戦が終わりました。順位とポイントを確認したら、最終結果へ進みましょう` : '順位とポイントを確認したら、ボタンを押して報酬へ進みましょう。全員が押すと進みます';
  $('#meRank').innerHTML = G.players.slice().sort((a, b) => a.rank - b.rank).map(q => `<li>${G.mode === 'team' ? `<em class="tm t${q.team}">${q.team ? '青' : '赤'}</em>` : q.rank + '位'}　${q.id === A.me.id ? `<span style="color:#ff8fab">${esc(q.name)}</span>` : esc(q.name)}　<b>+${q.lastGain}</b>${q.bonusPt ? `<b> 賞金首+${q.bonusPt}</b>` : ''}（計${q.points}pt）　${q.readyNext ? '<span style="color:#69db7c;font-weight:800">✓</span>' : '<span style="color:var(--t1);font-size:17px">確認中…</span>'}</li>`).join('');
  const btn = $('#meReady');
  btn.textContent = G.round >= G.rounds ? '結果へ進む' : '報酬へ進む';
  btn.disabled = !P || !!P.readyNext;
  if (P && P.readyNext) btn.textContent = '✓ 押しました（ほかの人を待っています）';
  const left = Math.max(0, Math.ceil(A.endAt - performance.now() / 1000));
  $('#meCount').textContent = `進んだ人：${G.players.filter(q => q.readyNext).length}/${G.players.length}人　・　のこり ${left} 秒で自動で進みます`;
}
$('#meReady').onclick = () => act({ kind: 'ready' });

// ---------------- ドラフト（第1戦の前） ----------------
function renderDraft() {
  const G = A.G, P = G.players[myIndex()];
  const box = $('#dbody');
  if (!P) { box.innerHTML = '<div class="wait">観戦中</div>'; return; }
  if (P.draftPicked) { box.innerHTML = `<div class="wait">ほかの人を待っています…（${G.players.filter(q => q.draftPicked).length}/${G.players.length}人）</div>`; return; }
  box.innerHTML = `<h2 style="font-size:28px;margin-top:14px">デッキに加えるカードを1枚選ぼう</h2><div class="sub">自分の職業か共通のコモン／アンコモンから4枚。クリックで選べます</div>
    <div class="choices">${P.draftChoices.map((id, k) => cardHTML(id).replace('class="card', `data-draft="${k}" class="card static`)).join('')}</div>`;
}
$('#draft').addEventListener('click', e => { const el = e.target.closest('[data-draft]'); if (el) act({ kind: 'draft', card: +el.dataset.draft }); });

// ---------------- 試合後の報酬 ----------------
function renderReward() {
  const G = A.G, P = G.players[myIndex()];
  $('#rtitle').textContent = `第${G.round}戦の結果`;
  $('#rrank').innerHTML = G.players.slice().sort((a, b) => a.rank - b.rank).map(q => `<li>${G.mode === 'team' ? `<em class="tm t${q.team}">${q.team ? '青' : '赤'}</em>` : q.rank + '位'}　${q.id === A.me.id ? `<span style="color:#ff8fab">${esc(q.name)}</span>` : esc(q.name)}　<b>+${q.lastGain}</b>${q.bonusPt ? `<b> 賞金首+${q.bonusPt}</b>` : ''}（計${q.points}pt）${q.picked ? ' ✓' : ''}</li>`).join('');
  const box = $('#rbody');
  if (!P) { box.innerHTML = '<div class="wait">観戦中</div>'; return; }
  if (P.picked) { box.innerHTML = `<div class="wait">デッキを整えました。<br>ほかの人を待っています…（${G.players.filter(q => q.picked).length}/${G.players.length}）</div>`; return; }
  if (P.step === 'relic') {
    box.innerHTML = `<h2 style="font-size:28px">お守りをひとつ選ぼう</h2><div class="sub">持っているだけで、この先ずっと効きます</div><div class="choices">${P.relicChoices.map((id, k) => { const r = DB.relic(id);
      return `<button class="relic" data-r="${k}"><div class="ic"><svg><use href="#i-${r.icon}"/></svg></div><b>${esc(r.name)}</b><span>${esc(r.desc)}</span><div class="sub" style="font-size:14px;margin-top:6px">${r.cls ? DB.cls(r.cls).name + '専用' : '共通'}</div></button>`; }).join('')}</div>`;
    return;
  }
  if (P.step === 'champ') {
    box.innerHTML = `<h2 style="font-size:28px">勝利のご褒美！覇者のバフをひとつ選ぼう</h2><div class="sub">この試合で1位になった人だけのご褒美です。次の試合だけ効きます。行動ポイントは使いません</div><div class="choices">${DB.champBuffs.map((b, k) =>
      `<button class="relic buff" data-c="${k}"><div class="ic"><svg><use href="#i-${b.icon}"/></svg></div><b>${esc(b.name)}</b><span>${esc(b.desc)}</span></button>`).join('')}</div>`;
    return;
  }
  const rarityLabel = { common: 'コモン', uncommon: 'アンコモン', rare: 'レア' }[G.rewardRarity] || '';
  const buffLabel = P.champBuff && DB.champBuff(P.champBuff) ? `　・　次戦のバフ：${DB.champBuff(P.champBuff).name}` : '';
  const bonusLabel = P.bonusUpgrade ? `　・　<span style="color:#ffd43b">💪 最下位のご褒美：強化1回無料</span>` : '';
  const apLine = `<div class="sub" style="color:var(--gold);font-size:20px">行動ポイント：残り ${P.ap ?? 0} / 3　・　カード追加：${P.adds ?? 0} / 2枚${rarityLabel ? `　・　今回のレア度：${rarityLabel}（全員同じ）` : ''}${buffLabel}${bonusLabel}</div>`;
  if (A.rmode === 'upgrade' || A.rmode === 'remove') {
    const up = A.rmode === 'upgrade';
    box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="font-size:28px">${up ? '強化するカードを選ぼう' : 'デッキから外すカードを選ぼう'}</h2><button class="btn" id="rBack">戻る</button></div>
      ${apLine}
      <div class="sub">${up ? (P.bonusUpgrade ? '最下位のご褒美で、1回だけ無料で強化できます（行動ポイントは使いません）。強化すると数値が上がります（緑の文字）。強化済みのカードは選べません' : '強化すると数値が上がります（緑の文字）。強化済みのカードは選べません。1回で行動ポイントを1使います') : `デッキは${DB.rules.minDeck}枚より少なくできません（開始時の枚数が下限）。1回で行動ポイントを1使います`}</div>
      <div class="deckgrid">${P.deck.map((id, k) => { const ok = up ? DB.canUpgrade(id) : P.deck.length > DB.rules.minDeck; return cardHTML(id).replace('class="card', `data-d="${ok ? k : -1}" class="card static ${ok ? '' : 'dim2'}`); }).join('')}</div>`;
    return;
  }
  box.innerHTML = `<h2 style="font-size:28px">デッキに加えるカードを選ぼう（最大2枚）</h2>${apLine}<div class="sub">選択肢は6枚・レア度は全員同じ。カードをクリックで追加（行動ポイント1）。ほかに、カードの強化・破棄もできます。行動ポイントを3回使うか、「これで終わる」を押すと次へ進みます</div>
    <div class="choices">${P.choices.map((id, k) => cardHTML(id).replace('class="card', `data-a="${k}" class="card static ${(P.adds ?? 0) >= 2 ? 'dim2' : ''}`)).join('')}</div>
    <div class="btns"><button class="btn green" id="rUp">カードを強化する</button><button class="btn grey" id="rDel">カードを破棄する</button><button class="btn pink" id="rSkip">これで終わる</button></div>`;
}
$('#rbody').addEventListener('click', e => {
  const t = e.target, r = t.closest('[data-r]'), c = t.closest('[data-c]'), a = t.closest('[data-a]'), d = t.closest('[data-d]');
  if (c) act({ kind: 'champ', card: +c.dataset.c });
  else if (r) act({ kind: 'relic', card: +r.dataset.r });
  else if (a) {
    const P = A.G && A.G.players[myIndex()];
    if (P && (P.adds ?? 0) >= 2) { toast('カード追加は最大2枚までです'); return; }
    act({ kind: 'addcard', card: +a.dataset.a });
  }
  else if (d && +d.dataset.d >= 0) { act({ kind: A.rmode, card: +d.dataset.d }); A.rmode = ''; }
  else if (t.closest('#rUp')) { A.rmode = 'upgrade'; renderReward(); }
  else if (t.closest('#rDel')) { A.rmode = 'remove'; renderReward(); }
  else if (t.closest('#rSkip')) act({ kind: 'skip' });
  else if (t.closest('#rBack')) { A.rmode = ''; renderReward(); }
});

// ---------------- 最終結果 ----------------
function renderFinal() {
  const G = A.G, w = G.players[G.winner];
  const team = G.mode === 'team';
  $('#ftitle').textContent = team ? `優勝は ${TEAM_NAME[G.winTeam]}！` : w ? `優勝は ${w.name}！` : 'ゲーム終了';
  $('#frank').innerHTML = G.players.slice().sort((a, b) => b.points - a.points || a.rank - b.rank).map((q, k) => `<li>${team ? `<em class="tm t${q.team}">${q.team ? '青' : '赤'}</em>` : `${k + 1}位`}　${q.id === A.me.id ? `<span style="color:#ff8fab">${esc(q.name)}</span>` : esc(q.name)}　<b style="color:var(--gold)">${q.points}pt</b>　<small style="color:var(--t1)">${esc(DB.cls(q.cls).name)}</small></li>`).join('');
  $('#fbtns').innerHTML = (A.host ? '<button class="btn pink" id="fAgain">もう一度あそぶ</button>' : '<div class="sub" style="align-self:center">ホストが次のゲームを準備します</div>') + '<button class="btn" id="fTitle">タイトルへ</button>';
}
$('#fbtns').addEventListener('click', e => {
  if (e.target.closest('#fAgain')) { A.eng.backToLobby(); A.snaps = {}; A.shownNo = -1; broadcast(); }
  if (e.target.closest('#fTitle')) toTitle('');
});

// ---------------- 起動 ----------------
DB.load(CARDS_DATA); msg('');

// ---------------- 追加機能：効果音・ヒント・対戦ログ全文 ----------------
let AC = null, sndOn = store.get('osb_snd') !== '0';
let sfxVol = parseFloat(store.get('osb_sfxvol') || '0.8'), bgmVol = parseFloat(store.get('osb_bgmvol') || '0.5'), bgmOn = store.get('osb_bgm') !== '0';
function ac() { try { if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); return AC; } catch (e) { return null; } }
function tone(f, dur, type, vol, delay) {
  if (!AC) return;
  const o = AC.createOscillator(), g = AC.createGain(), s = AC.currentTime + (delay || 0);
  o.type = type; o.frequency.value = f;
  g.gain.setValueAtTime(Math.max(.0001, vol * sfxVol), s); g.gain.exponentialRampToValueAtTime(.001, s + dur);
  o.connect(g); g.connect(AC.destination); o.start(s); o.stop(s + dur);
}
let noiseBuf = null;
function noise(dur, type, f, g0, delay, f2) {
  const a = ac(); if (!a || !sndOn) return;
  if (!noiseBuf) { noiseBuf = a.createBuffer(1, a.sampleRate, a.sampleRate); const ch = noiseBuf.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1; }
  const t = a.currentTime + (delay || 0), s = a.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const fl = a.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const gn = a.createGain(); gn.gain.setValueAtTime(Math.max(.0001, g0 * sfxVol), t); gn.gain.exponentialRampToValueAtTime(.001, t + dur);
  s.connect(fl); fl.connect(gn); gn.connect(a.destination); s.start(t); s.stop(t + dur + .02);
}
// 重ねて作った効果音（fx2.js の SND2）に置きかえるもの。ここにない名前は下の今までの音を鳴らす
const SND_MAP = { sword: 'slash', dagger: 'dagger', shuriken: 'shuriken', magic: 'magic', holy: 'holy', curse: 'curse', coin: 'dice', flask: 'flask', poison: 'poison', shield: 'shield', potion: 'heal', heal: 'heal', brew: 'brew', buff: 'buff', debuff: 'debuff', crit: 'crit', jackpot: 'jackpot' };
const sndLast = {};
function sfx(name) {
  if (!sndOn) return;
  const nk = SND_MAP[name];
  if (nk) {
    // 全体攻撃などで同じ音が同時に重なって大きくならないように、ほぼ同時の同じ音は1回だけ
    const t = performance.now(); if (t - (sndLast[nk] || -999) < 120) return; sndLast[nk] = t;
    const a = ac(); if (a) try { SND2.play(a, a.destination, nk, sfxVol); } catch (e) { }
    return;
  }
  try { if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); } catch (e) { return; }
  if (name === 'play') { tone(520, .08, 'triangle', .10); tone(780, .10, 'triangle', .08, .05); }
  else if (name === 'hit') tone(150, .16, 'sawtooth', .12);
  else if (name === 'turn') { tone(440, .09, 'sine', .09); tone(660, .12, 'sine', .08, .07); }
  else if (name === 'end') [392, 523, 659, 784].forEach((f, i) => tone(f, .22, 'triangle', .11, i * .09));
  else if (name === 'burn') { tone(170, .14, 'sawtooth', .08); tone(255, .15, 'sawtooth', .07, .06); tone(360, .12, 'sawtooth', .05, .12); }
  else if (name === 'attack') { tone(210, .09, 'square', .10); tone(95, .15, 'sawtooth', .11, .02); }
  else if (name === 'click') tone(700, .06, 'triangle', .07);
  else if (name === 'fire') {
    // パッ＋ゴォッ：元の音はサイン波の唸りではなくノイズのうなりだったので、ノイズ主体で再現
    // 音量は他の効果音に合わせる（ピーク0.14×効果音量）
    noise(.03, 'highpass', 3000, .07);
    const a = ac(); if (a) { const t = a.currentTime, peak = 0.14 * sfxVol;
      // 火の本体：ノイズをローパスで絞ったゴォッ（900→400Hz）＋80Hzの芯
      const gn = a.createGain();
      gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(peak, t + .005);
      gn.gain.exponentialRampToValueAtTime(peak * .25, t + .8);
      gn.gain.exponentialRampToValueAtTime(.001, t + 1.5);
      const ns = a.createBufferSource(); ns.buffer = noiseBuf; ns.loop = true;
      const lp = a.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(400, t + 1.4);
      const g1 = a.createGain(); g1.gain.value = 1;
      const o = a.createOscillator(), g0 = a.createGain(); g0.gain.value = .3;
      o.type = 'sine'; o.frequency.value = 80;
      ns.connect(lp).connect(g1).connect(gn); o.connect(g0).connect(gn);
      gn.connect(a.destination);
      // 明るいシュッ：3.5kHzのノイズ（最初だけ強く）
      const bs = a.createBufferSource(); bs.buffer = noiseBuf; bs.loop = true;
      const bp = a.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3500, t); bp.frequency.exponentialRampToValueAtTime(2500, t + 1.2);
      const bg = a.createGain(); bg.gain.setValueAtTime(.045 * sfxVol, t); bg.gain.setTargetAtTime(0, t, .4);
      bs.connect(bp).connect(bg).connect(a.destination);
      ns.start(t); ns.stop(t + 1.5); o.start(t); o.stop(t + 1.5); bs.start(t); bs.stop(t + 1.4);
    }
  }
  else if (name === 'draw') { tone(1046, .08, 'sine', .06); tone(1568, .1, 'sine', .05, .05); }
}
// カードの効果・職業で効果音を変える（炎→fire、戦士の攻撃→sword、魔法使いの攻撃→magic、毒→poison、忍者の攻撃→dagger…）
function cardSound(c) {
  if (!c) return null;
  if (c.burn > 0 || c.perBurn > 0) return 'fire';
  if (c.poison > 0 || c.perPoison > 0) return 'poison';
  if (c.createN > 0) return 'brew';
  if (DB.hits(c)) {
    if (c.cls === 'neutral' && c.name.includes('爆')) return 'fire';
    const k = { warrior: 'sword', knight: 'sword', thief: 'dagger', mage: 'magic', priest: 'holy', alchemist: 'flask', hexer: 'curse', gambler: 'coin', ninja: 'shuriken' }[c.cls]; if (k) return k;
  }
  if (c.heal > 0 || c.cleanseN > 0 || c.cleanse || c.regen > 0) return 'potion';
  if (c.shield > 0) return 'shield';
  if (c.stance || c.str > 0 || c.thorns > 0) return 'buff';
  if (c.steal > 0 || c.junk > 0) return 'dagger';
  if (c.luck > 0 || c.jackpot > 0 || c.mpJackpot > 0 || c.rig) return 'coin';
  if (c.mp > 0 || c.draw > 0) return 'draw';
  if (c.weak > 0 || c.vuln > 0) return 'debuff';
  return null;
}
const sndBtn = $('#sndBtn');
const drawSnd = () => { sndBtn.textContent = sndOn ? '🔊 音あり' : '🔇 音なし'; };
drawSnd();
sndBtn.onclick = () => { sndOn = !sndOn; store.set('osb_snd', sndOn ? '1' : '0'); drawSnd(); syncBGMGain(); if (sndOn) sfx('play'); };
// ボタン共通のクリック音（カードはdivなので鳴らない。#sndBtn は自分の処理で鳴らす）
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button'); if (b && b.id !== 'sndBtn') sfx('click'); });
// どこをタップ・キー操作しても音を出せる状態にする（名前入力欄などボタン以外をタップしただけでもBGMが始まるように）
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { ac(); }, { passive: true }));
// 音量パネル
function syncBGMGain() { if (bgmGain) bgmGain.gain.value = (bgmOn && sndOn) ? bgmVol : 0; }
function syncVolUI() { const bv = $('#bgmVol'), sv = $('#sfxVol'), bt = $('#bgmTgl'); if (bv) bv.value = Math.round(bgmVol * 100); if (sv) sv.value = Math.round(sfxVol * 100); if (bt) bt.textContent = bgmOn ? '🎵 BGM:オン' : '🎵 BGM:オフ'; }
$('#volBtn').onclick = () => { $('#volbox').classList.toggle('hide'); syncVolUI(); };
$('#bgmVol').oninput = e => { bgmVol = e.target.value / 100; store.set('osb_bgmvol', String(bgmVol)); syncBGMGain(); };
$('#sfxVol').oninput = e => { sfxVol = e.target.value / 100; store.set('osb_sfxvol', String(sfxVol)); };
$('#bgmTgl').onclick = () => { bgmOn = !bgmOn; store.set('osb_bgm', bgmOn ? '1' : '0'); syncVolUI(); syncBGMGain(); };

// ---------------- BGM ----------------
// ロビーはゆっくり、戦闘中は速めのループ。WebAudioのみ（音源ファイルなし）。
// ロビー: Am-F-C-G のパッド＋まばらなメロディ（72bpm）。戦闘: ベース＋アルペジオ（132bpm）。
const BGM_PAT = {
  lobby: { bpm: 72, len: 32, chords: [[110, 130.8, 164.8], [87.3, 110, 130.8], [130.8, 164.8, 196], [98, 123.5, 146.8]], mel: [220, 0, 261.6, 0, 329.6, 0, 293.7, 0, 246.9, 0, 220, 0, 196, 0, 220, 0, 220, 0, 261.6, 0, 329.6, 0, 392, 0, 329.6, 0, 293.7, 0, 261.6, 0, 246.9, 0] },
  battle: { bpm: 132, len: 128, bass: [55, 0, 55, 0, 82.4, 0, 55, 0, 43.65, 0, 43.65, 0, 65.4, 0, 43.65, 0, 65.4, 0, 65.4, 0, 98, 0, 65.4, 0, 49, 0, 49, 0, 73.4, 0, 49, 0, 55, 0, 55, 0, 82.4, 0, 55, 0, 43.65, 0, 43.65, 0, 65.4, 0, 43.65, 0, 73.4, 0, 73.4, 0, 110, 0, 73.4, 0, 82.4, 0, 82.4, 0, 123.5, 0, 82.4, 0, 55, 0, 55, 0, 82.4, 0, 55, 0, 43.65, 0, 43.65, 0, 65.4, 0, 43.65, 0, 65.4, 0, 65.4, 0, 98, 0, 65.4, 0, 49, 0, 49, 0, 73.4, 0, 49, 0, 55, 0, 55, 0, 82.4, 0, 55, 0, 43.65, 0, 43.65, 0, 65.4, 0, 43.65, 0, 73.4, 0, 73.4, 0, 110, 0, 73.4, 0, 82.4, 0, 82.4, 0, 123.5, 0, 82.4, 0], arp: [220, 261.6, 329.6, 440, 329.6, 261.6, 220, 261.6, 174.6, 220, 261.6, 349.2, 261.6, 220, 174.6, 220, 261.6, 329.6, 392, 523.25, 392, 329.6, 261.6, 329.6, 196, 246.9, 293.7, 392, 293.7, 246.9, 196, 246.9, 440, 329.6, 261.6, 220, 261.6, 329.6, 440, 523.25, 349.2, 261.6, 220, 174.6, 220, 261.6, 349.2, 440, 293.7, 349.2, 440, 587.3, 440, 349.2, 293.7, 349.2, 329.6, 415.3, 493.9, 659.3, 493.9, 415.3, 329.6, 415.3, 440, 523.25, 440, 329.6, 261.6, 329.6, 440, 523.25, 440, 349.2, 261.6, 220, 261.6, 349.2, 440, 523.25, 523.25, 392, 329.6, 261.6, 329.6, 392, 523.25, 659.3, 392, 493.9, 392, 293.7, 246.9, 293.7, 392, 493.9, 523.25, 440, 329.6, 261.6, 220, 261.6, 329.6, 440, 349.2, 440, 523.25, 440, 349.2, 261.6, 220, 174.6, 587.3, 440, 349.2, 293.7, 349.2, 440, 587.3, 440, 659.3, 493.9, 415.3, 329.6, 415.3, 493.9, 659.3, 493.9] }
};
let bgmGain = null, bgmTimer = null, bgmStep = 0, bgmNext = 0, bgmMode = null;
function bgmNote(f, d, type, g, t) { const a = AC; if (!a || !bgmGain) return; const o = a.createOscillator(), gn = a.createGain(); o.type = type; o.frequency.setValueAtTime(f, t); gn.gain.setValueAtTime(g, t); gn.gain.exponentialRampToValueAtTime(0.001, t + d); o.connect(gn); gn.connect(bgmGain); o.start(t); o.stop(t + d + 0.02); }
function bgmTick() {
  const a = ac(); if (!a || a.state !== 'running' || !sndOn || !bgmOn) { bgmNext = 0; return; }
  if (!bgmGain) { bgmGain = a.createGain(); bgmGain.connect(a.destination); }
  syncBGMGain();
  const pat = BGM_PAT[bgmMode]; if (!pat) return;
  const stepDur = 60 / pat.bpm / 2;
  if (!bgmNext || bgmNext < a.currentTime - 0.1) bgmNext = a.currentTime + 0.05;
  while (bgmNext < a.currentTime + 0.35) {
    const s = bgmStep % pat.len, when = bgmNext;
    if (bgmMode === 'lobby') {
      if (s % 8 === 0) { const ch = pat.chords[(s / 8) | 0]; ch.forEach(f => bgmNote(f, stepDur * 8, 'triangle', 0.035, when)); }
      const m = pat.mel[s]; if (m) bgmNote(m, stepDur * 1.8, 'sine', 0.05, when);
    } else {
      const b = pat.bass[s]; if (b) bgmNote(b, stepDur * 1.8, 'triangle', 0.09, when);
      const ar = pat.arp[s]; if (ar) bgmNote(ar, stepDur * 0.9, 'sine', 0.035, when);
    }
    bgmStep++; bgmNext += stepDur;
  }
}
function syncBGM() {
  const G = A.G;
  const mode = (!G || G.phase === 'lobby') ? 'lobby' : 'battle';
  if (mode !== bgmMode) { bgmMode = mode; bgmStep = 0; bgmNext = 0; }
  if (!bgmTimer) bgmTimer = setInterval(bgmTick, 120);
}
$('#logBtn').onclick = () => {
  if (!A.G) return;
  $('#logList').innerHTML = A.G.log.map(l => `<li>${esc(l)}</li>`).join('');
  $('#logView').classList.remove('hide');
};
$('#logClose').onclick = () => $('#logView').classList.add('hide');
$('#hintBtn').onclick = () => {
  const G = A.G, me = myIndex(), P = G && G.players[me];
  if (!P || G.phase !== 'turn' || G.turn !== me) return toast('あなたのターンのときに使えます');
  const foes = G.players.filter((q, j) => isFoe(G, me, j) && q.alive).length;
  let best = -1, bs = 0;
  P.hand.forEach((id, k) => {
    const c = DB.get(id); if (!c || c.unplayable || c.cost > P.mp) return;
    const m = c.target === 'all' ? Math.max(1, foes) : 1;
    let s = 0;
    if (DB.hits(c)) { const avg = avgBase(P, c); s += avg * hitsOf(P, c, true) * m; }
    s += N2(c.burn) * 3 * m + N2(c.poison) * 2 * m + N2(c.weak) * 2 * m + N2(c.vuln) * 2 * m + N2(c.junk) * 2 * m + N2(c.steal) * 3;
    s += N2(c.shield) * .8 + N2(c.thorns) * 1.5 + N2(c.str) * 4 + N2(c.draw) * 3 + N2(c.mp) * 2 + N2(c.createN) * 4;
    if (N2(c.heal) > 0) s += Math.min(c.heal, P.maxHp - P.hp) * 1.1;
    const cureN = N2(c.cleanseN) || (c.cleanse ? 99 : 0);
    if (cureN > 0) s += Math.min(cureN, (P.burn > 0) + (P.poison > 0) + (P.weak > 0) + (P.vuln > 0)) * 5;
    if (c.shift > 0 && ((P.burn > 0) + (P.poison > 0) + (P.weak > 0) + (P.vuln > 0)) > 0) s += 7;
    if (c.bounty) s += 3;
    if (c.evade > 0 && !P.evade) s += 6;
    if (c.stance) s = inStance(P, c.stance) ? 0 : 14;
    if (c.when && condOn(P, c)) s += N2(c.then.draw) * 3 + N2(c.then.mp) * 3 + N2(c.then.shield) + N2(c.then.createN) * 4;
    if (c.spread) s += 6;
    s -= c.cost * .3;
    if (s > bs) { bs = s; best = k; }
  });
  if (best < 0) return toast('使えるカードがありません。ターン終了がおすすめ');
  A.sel = best; handSig = ''; render(A.phase);
  toast('おすすめは「' + DB.get(P.hand[best]).name + '」');
  sfx('play');
};
function N2(v) { return v || 0; }
}

