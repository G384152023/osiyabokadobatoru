// ゲームの進行（部屋を作った人＝ホストのブラウザだけが動かす）。Unity版 GameModel.cs と同じルール
const CPU_NAMES = ['アポロン', 'アルテミス', 'ヘルメス', 'アテナ', 'ポセイドン', 'ヘラ', 'アレス', 'デメテル', 'ヘスティア'];
const now = () => performance.now() / 1000;
const N = v => v || 0;

function newPlayer(id, name, cls, cpu) {
  return { id, name, cls, cpu: !!cpu, hp: 0, maxHp: 0, mp: 0, maxMp: 0, drawN: 5, shield: 0, burn: 0, burnStacks: [], poison: 0, regen: 0, str: 0,
    weak: 0, vuln: 0, thorns: 0, lucky: 0, rigged: false, turnsTaken: 0, diaryUsed: false, saveUsed: false,
    deck: [], pile: [], hand: [], discard: [], exhaust: [], relics: [], choices: [], relicChoices: [], draftChoices: [], draftPicked: false, step: '', ap: 0, adds: 0, champBuff: '', bonusUpgrade: false, team: 0, evade: 0, bounty: false, took: 0, dmg: 0, bonusPt: 0, apBonus: 0, stampAt: 0, stances: [], atkCnt: 0, used: 0, brewTurn: 0, healTurn: 0, jackTurn: 0, jackMp: 0, healed: 0, brewTot: 0, jackTot: 0, combo: 0, doubleNext: false, stolen: [],
    alive: true, picked: false, readyNext: false, deathOrder: -1, points: 0, lastGain: 0, rank: 0, hitCount: 0 };
}
const has = (p, r) => p.relics.includes(r);
const isP = (p, passive) => DB.cls(p.cls).passive === passive;
// 敵かどうか（チーム戦では同じチームは敵ではない）
const isFoe = (g, i, j) => i !== j && !(g.mode === 'team' && g.players[i].team === g.players[j].team);
const TEAM_NAME = ['赤チーム', '青チーム'];
const STAMPS = ['やったな！', 'ナイス！', '助けて〜', 'うそでしょ!?', 'ごめんね', 'ありがとう', '次はお前だ', 'まだまだ！'];
// 構えがついているか
const inStance = (p, s) => !!p.stances && p.stances.includes(s);
// つなぎのカードの条件がそろっているか
const condOn = (p, c) => { switch (c.when) { case 'atk': return N(p.combo) > 0; case 'shield': return p.shield > 0; case 'heal': return N(p.healTurn) > 0; case 'brew': return N(p.brewTurn) > 0; case 'jack': return N(p.jackTurn) > 0; case 'used2': return N(p.used) >= 2; } return false; };
// 自分の状態で増えるダメージ
const dynDamage = (p, c) => N(c.perStr) * Math.max(0, p.str) + N(c.perStolen) * (p.stolen || []).length + Math.min(c.cap || 99, N(c.perBrew) * N(p.brewTot) + N(c.perJack) * N(p.jackTot) + Math.floor(N(c.healedPart) * N(p.healed)));
// 攻撃の回数（before=使う前に数えるとき）
const hitsOf = (p, c, before) => c.perUsed > 0 ? Math.max(1, Math.min(c.perUsed, N(p.used) + (before ? 1 : 0))) : c.hits;
const debuffs = p => (p.burn > 0) + (p.poison > 0) + (p.weak > 0) + (p.vuln > 0);
// 火傷は「つけた回ごとに残りターンが別々」：各スタックは {n: 火傷の数, t: 残りターン}
const burnTotal = p => (p.burnStacks || []).reduce((s, x) => s + x.n, 0);
function shuffle(a) { const l = a.slice(); for (let i = l.length - 1; i > 0; i--) { const j = rand(i + 1); [l[i], l[j]] = [l[j], l[i]]; } return l; }

// 続けて同じ相手を狙えるか（全体・ランダムは制限なし、残り2人なら制限なし）
function targetBlocked(g, attacker, target) {
  if (!g || target < 0 || target !== g.lastTarget) return false;
  return g.players.filter((p, j) => p.alive && isFoe(g, attacker, j)).length > 1;
}
function luckChance(p, c) {
  let ch = N(c.luck);
  if (isP(p, 'luckPlus')) ch += 10;
  if (has(p, 'maneki')) ch += 15;
  if (has(p, 'lucky_coin')) ch += 10;
  if (p.lucky > 0) ch += 30;
  return Math.max(0, Math.min(100, ch));
}
// 袋叩き軽減：攻撃された回数が多いほど受けるダメージが減る（2回目-10%、3回目-20%、4回目以降-30%）。同じ人からの2回目も数える
function gangupRed(att, t) {
  if (!att || !t || att === t || typeof t.hitCount !== 'number') return 0;
  const n = t.hitCount + 1; // 今回の攻撃が何回目か（hitCountは受け終わった攻撃の回数）
  return n > 1 ? Math.min(0.3, 0.1 * (n - 1)) : 0;
}
// 1回の攻撃のダメージ（シールドを引く前）
function hitDamage(att, t, c, base) {
  if (c.ifPoison > 0 && t && t.poison > 0) base *= c.ifPoison;
  let d = base + (att.hp * 2 <= att.maxHp ? N(c.desperate) : 0) + att.str;
  // コンボ：同じターンに攻撃カードを使うたびにダメージアップ（2枚目+30%、3枚目+60%…最大+150%）
  if (att.combo > 1) d = Math.floor(d * (1 + 0.3 * Math.min(att.combo - 1, 5)));
  // デバフ連携：相手の悪い状態が3種類以上ならダメージ1.5倍
  if (t && debuffs(t) >= 3) d = Math.floor(d * 1.5);
  if (t) {
    d += N(c.perDebuff) * debuffs(t);
    d += N(c.perBurn) * t.burn;
    d += Math.floor(N(c.perPoison) * t.poison);
    if (has(att, 'flame_staff') && t.burn > 0) d += 2;
    if (has(att, 'skull_staff') && debuffs(t) > 0) d += 2;
  }
  // 弱体：2スタックごとに与えるダメージが10%減る（弱体1は0%、2〜3は10%、4〜5は20%…）
  if (att.weak > 0) d = Math.floor(d * (1 - 0.1 * Math.floor(att.weak / 2)));
  // 脆弱：受けるダメージが脆弱1スタックにつき+1増える
  if (t && t.vuln > 0) d += t.vuln;
  // 袋叩き軽減：2回目以降の攻撃のダメージを減らす（端数は切り上げ：小さいダメージが0にならないように）
  const gr = gangupRed(att, t);
  if (gr > 0) d = Math.ceil(d * (1 - gr));
  return Math.max(0, d);
}
function roll(p, c, rig) {
  if (c.bodySlam) return p.shield;
  if (c.revenge > 0) return Math.floor(N(p.took) * c.revenge);
  if (c.shieldPart > 0) return Math.floor(p.shield * c.shieldPart);
  if (!(c.rollMax > 0)) return N(c.damage) + dynDamage(p, c);
  const lo = Math.min(N(c.damage) + (has(p, 'gold_dice') ? 2 : 0), c.rollMax);
  return rig ? c.rollMax : lo + rand(c.rollMax - lo + 1);
}

// 平均の威力（CPUの判断用）
const avgBase = (p, c) => c.rollMax > 0 && !c.bodySlam ? Math.floor((N(c.damage) + c.rollMax) / 2) : roll(p, c);
// ダメージの予告：会心・大当たり・回避はふくめない。{min,max} は盾を引いたあとにHPが減る量、raw は盾を引く前
function previewDamage(p, t, c) {
  if (!DB.hits(c)) return null;
  const lo = c.rollMax > 0 && !c.bodySlam ? (p.rigged ? c.rollMax : Math.min(N(c.damage) + (has(p, 'gold_dice') ? 2 : 0), c.rollMax)) : roll(p, c), hi = c.rollMax > 0 && !c.bodySlam ? c.rollMax : lo;
  const att = Object.assign({}, p, { combo: N(p.combo) + 1 }), m = p.doubleNext ? 2 : 1;
  const sum = b => hitDamage(att, t, c, b * m) * hitsOf(p, c, true), a = sum(lo), b = sum(hi);
  if (t.evade > 0) return { min: 0, max: 0, rawMin: 0, rawMax: 0, evade: true };
  return { min: Math.max(0, a - t.shield), max: Math.max(0, b - t.shield), rawMin: a, rawMax: b };
}

class Engine {
  constructor() { this.G = null; this.deadline = 0; this.cpuAt = -1; this.cpuKey = null; }
  get R() { return DB.rules; }
  log(s) { const L = this.G.log; L.push(s); while (L.length > 80) L.shift(); }

  // ---------------- ロビー ----------------
  newLobby(id, name) {
    this.G = { phase: 'lobby', players: [newPlayer(id, name, DB.classes[0].id)], round: 0, rounds: 0, turn: -1, turnNo: 0, deaths: 0, winner: -1,
      lastTarget: -1, shownBy: -1, shownNo: 0, shownCard: '', shownTargets: [], shownHist: [], log: [], timeLeft: 0, version: 0, cpuLevel: 'normal', turnLimit: 0, matchCount: 0, mode: 'solo', winTeam: -1, mvp: -1, stamps: [], stampNo: 0 };
  }
  // 人数の少ないチームに入れる
  autoTeam(p) { const n = t => this.G.players.filter(q => q !== p && q.team === t).length; p.team = n(0) <= n(1) ? 0 : 1; }
  teamsOk() { const G = this.G; return G.mode !== 'team' || (G.players.length >= 4 && G.players.filter(p => p.team === 0).length * 2 === G.players.length); }
  join(id, name) {
    const G = this.G;
    const ex = G.players.find(p => p.id === id);
    if (ex) {
      // 再接続：CPUになっていた席を取り戻す（CPUボットは対象外）
      if (ex.cpu && !ex.id.startsWith('cpu')) { ex.cpu = false; ex.name = ex.name.replace(/（CPU）$/, '') || name; }
      return true;
    }
    if (G.phase !== 'lobby' || G.players.length >= 10) return false;
    const np = newPlayer(id, name, DB.classes[rand(DB.classes.length)].id);
    G.players.push(np); this.autoTeam(np);
    return true;
  }
  leave(id) {
    const G = this.G, i = G.players.findIndex(p => p.id === id);
    if (i < 0) return;
    if (G.phase === 'lobby') { G.players.splice(i, 1); return; }
    // 試合中に抜けた人はCPUが代わりに動かす
    G.players[i].cpu = true; G.players[i].name += '（CPU）';
  }
  addCpu() {
    const G = this.G;
    if (G.phase !== 'lobby' || G.players.length >= 10) return false;
    const used = new Set(G.players.map(p => p.name));
    const n = CPU_NAMES.find(x => !used.has(x)) || 'CPU';
    const np = newPlayer('cpu' + (10000 + rand(89999)), n, DB.classes[rand(DB.classes.length)].id, true);
    G.players.push(np); this.autoTeam(np);
    return true;
  }
  removeCpu() {
    const G = this.G;
    if (G.phase !== 'lobby') return false;
    for (let j = G.players.length - 1; j >= 0; j--) if (G.players[j].cpu) { G.players.splice(j, 1); return true; }
    return false;
  }
  backToLobby() {
    const old = this.G;
    this.newLobby(old.players[0].id, old.players[0].name);
    this.G.players = old.players.filter(q => !q.cpu || q.id.startsWith('cpu')).map(q => Object.assign(newPlayer(q.id, q.name, q.cls, q.cpu), { team: q.team || 0 }));
    Object.assign(this.G, { mode: old.mode || 'solo', cpuLevel: old.cpuLevel, turnLimit: old.turnLimit, matchCount: old.matchCount, stampNo: old.stampNo || 0 });
    this.G.version = old.version;
  }

  // ---------------- 連戦の流れ ----------------
  startRun() {
    const G = this.G;
    if (G.mode === 'team') {
      // 赤と青が交互にターンになるように並べる（先頭の人＝ホストは動かさない）
      const t0 = G.players[0].team, a = G.players.filter(p => p.team === t0), b = G.players.filter(p => p.team !== t0), o = [];
      a.forEach((p, k) => { o.push(p); if (b[k]) o.push(b[k]); }); G.players = o;
    }
    G.round = 1; G.rounds = G.matchCount ? G.matchCount : Math.max(1, this.R.rounds); G.log = [];
    for (const p of G.players) { p.deck = DB.cls(p.cls).starter.filter(id => DB.get(id)); p.relics = []; p.points = 0; p.champBuff = ''; }
    this.log(`ゲーム開始！ 全${G.rounds}戦`);
    this.startDraft();
  }
  // ---------------- ドラフト（第1戦の前だけ） ----------------
  startDraft() {
    const G = this.G;
    G.phase = 'draft';
    for (const p of G.players) { p.draftChoices = DB.rollDraft(p.cls); p.draftPicked = false; }
    this.log('ドラフト：デッキに加えるカードを1枚選ぼう');
    this.deadline = now() + 60;
    this.cpuAt = -1; this.cpuKey = null;
  }
  draft(i, a) {
    const G = this.G, p = G.players[i];
    if (!G || G.phase !== 'draft' || !p || p.draftPicked) return false;
    if (!(a.card >= 0 && a.card < p.draftChoices.length)) return false;
    const c = DB.get(p.draftChoices[a.card]); if (!c) return false;
    p.deck.push(c.id); p.draftPicked = true;
    this.log(`${p.name} はドラフトで「${c.name}」をデッキに加えた`);
    if (G.players.every(q => q.draftPicked)) this.startMatch();
    return true;
  }
  startMatch() {
    const G = this.G, n = G.players.length;
    for (const p of G.players) {
      const k = DB.cls(p.cls);
      // HPは試合ごとに大きくなる：第1戦は元のHP+10（50前後）、以降は職業ごとの増加量（hpGrowth）ずつ増える
      p.maxHp = k.hp + (this.R.hpBonus || 10) + (G.round - 1) * DB.hpGrowthFor(k) + (has(p, 'crown') ? 8 : 0) + (has(p, 'iron_plate') ? 5 : 0) + (has(p, 'vigor_charm') ? 3 : 0); p.hp = p.maxHp;
      p.maxMp = k.mp;
      p.drawN = k.draw + (has(p, 'alarm') ? 1 : 0);
      Object.assign(p, { mp: 0, shield: 0, burn: 0, burnStacks: [], poison: 0, regen: 0, weak: 0, vuln: 0, lucky: 0, rigged: false,
        turnsTaken: 0, diaryUsed: false, saveUsed: false, alive: true, deathOrder: -1, lastGain: 0, rank: 0,
        hand: [], discard: [], exhaust: [], choices: [], relicChoices: [], picked: false, step: '', ap: 0, adds: 0, bonusUpgrade: false, stolen: [], hitCount: 0, evade: 0, bounty: false, took: 0, dmg: 0, bonusPt: 0, apBonus: 0, stances: [], atkCnt: 0, used: 0, brewTurn: 0, healTurn: 0, jackTurn: 0, jackMp: 0, healed: 0, brewTot: 0, jackTot: 0 });
      p.str = (has(p, 'war_vow') ? 1 : 0) + (has(p, 'war_drum') ? 1 : 0) + (p.champBuff === 'champ_str' ? 1 : 0);
      // 倍増の護符：毎試合、最初に使うカードの効果2倍
      p.doubleNext = has(p, 'double_charm');
      p.combo = 0;
      p.thorns = has(p, 'spiky_armor') ? 3 : 0;
      const s = shuffle(p.deck);
      p.pile = s.filter(id => DB.get(id)?.innate).concat(s.filter(id => !DB.get(id)?.innate));
    }
    // 黒い手袋: 相手の山札に迷惑をまぜる
    G.players.forEach((p, i) => { if (has(p, 'black_glove')) G.players.forEach((q, j) => { if (isFoe(G, i, j)) q.pile.splice(rand(q.pile.length + 1), 0, 'junk'); }); });
    Object.assign(G, { deaths: 0, turnNo: 0, shownCard: '', shownTargets: [], shownHist: [], lastTarget: -1 });
    this.log(`―― 第${G.round}戦 開始 ――`);
    this.beginTurn((G.round - 1) % n);
  }
  draw(p, n) {
    for (let k = 0; k < n; k++) {
      if (p.hand.length >= this.R.maxHand) break;
      if (!p.pile.length) { if (!p.discard.length) break; p.pile = shuffle(p.discard); p.discard = []; }
      p.hand.push(p.pile.shift());
    }
  }
  addToHand(p, id) { if (p.hand.length < this.R.maxHand) p.hand.push(id); else p.discard.push(id); }
  // 盗んだカードをそのターンの終わり（または倒れたとき）に持ち主の捨て札に返す
  returnStolen(p) {
    if (!p.stolen || !p.stolen.length) return;
    for (const s of p.stolen) {
      for (const zone of [p.hand, p.discard, p.exhaust]) {
        const at = zone.indexOf(s.id);
        if (at >= 0) { zone.splice(at, 1); break; }
      }
      const owner = this.G.players[s.owner];
      if (owner) owner.discard.push(s.id);
    }
    this.log(`${p.name} は盗んだカードを返した`);
    p.stolen = [];
  }
  brew(p, n) {
    const b = DB.brews(); if (!b.length) return;
    if (has(p, 'glass_pot') && Math.random() < 0.3) { n++; this.log(`${p.name} のガラスの釜で1つ多く作った！`); }
    const made = [];
    const ws = b.map(id => DB.get(id).weight || 1), total = ws.reduce((a, x) => a + x, 0);
    for (let k = 0; k < n; k++) { let r = rand(total), id = b[b.length - 1]; for (let j = 0; j < b.length; j++) { r -= ws[j]; if (r < 0) { id = b[j]; break; } } this.addToHand(p, id); made.push(DB.get(id).name); }
    this.log(`${p.name} は薬を作った（${made.join('・')}）`);
  }
  cleanse(p) { Object.assign(p, { burn: 0, burnStacks: [], poison: 0, weak: 0, vuln: 0 }); }
  // 火傷をつける：つけた回ごとに残りターンが別々のスタックになる（最大火傷数で頭打ち、治すときは全部消える）
  applyBurn(t, amount, forever) {
    const R = this.R, stacks = t.burnStacks || (t.burnStacks = []);
    const add = Math.max(0, Math.min(amount, R.maxBurn - burnTotal(t)));
    if (add > 0) stacks.push({ n: add, t: forever ? 999 : R.burnTurns });
    t.burn = Math.min(R.maxBurn, burnTotal(t));
  }
  // 悪い状態を n 種類だけ治す。治す種類は、ついているものの中からランダムに選ぶ
  cureTypes(p, n) {
    const kinds = [];
    if (p.burn > 0) kinds.push(['burn', '火傷']);
    if (p.poison > 0) kinds.push(['poison', '毒']);
    if (p.weak > 0) kinds.push(['weak', '弱体']);
    if (p.vuln > 0) kinds.push(['vuln', '脆弱']);
    const cured = [];
    for (let k = 0; k < n && kinds.length; k++) {
      const [key, label] = kinds.splice(rand(kinds.length), 1)[0];
      if (key === 'burn') { p.burn = 0; p.burnStacks = []; } else p[key] = 0;
      cured.push(label);
    }
    if (cured.length) this.log(`${p.name} は${cured.join('・')}を治した`);
  }
  healAmount(p, v) { return v + (isP(p, 'healPlus') ? 2 : 0) + (has(p, 'rosary') ? 3 : 0); }
  next(i) { const n = this.G.players.length; for (let s = 1; s <= n; s++) { const j = (i + s) % n; if (this.G.players[j].alive) return j; } return i; }
  afterHpLoss(p) {
    if (p.alive && p.hp > 0 && has(p, 'angry_diary') && !p.diaryUsed && p.hp * 2 <= p.maxHp) { p.diaryUsed = true; p.str += 3; this.log(`${p.name} の怒りの日記！ 筋力+3`); }
  }
  kill(p) {
    if (!p.alive || p.hp > 0) return;
    if (has(p, 'charm_bag') && !p.saveUsed) { p.saveUsed = true; p.hp = 1; this.log(`${p.name} はお守り袋でHP1で耐えた！`); return; }
    this.returnStolen(p);
    p.hp = 0; p.alive = false; p.deathOrder = this.G.deaths++; p.evade = 0;
    p.discard.push(...p.hand); p.hand = []; p.shield = 0; this.cleanse(p); p.regen = 0;
    this.log(`${p.name} は倒れた`);
  }
  checkMatchEnd() {
    const G = this.G, al = G.players.filter(p => p.alive);
    if (G.mode === 'team' ? new Set(al.map(p => p.team)).size > 1 : al.length > 1) return false;
    this.endMatch(); return true;
  }

  // 試合終了までの残りターン数（今のターンを含む。無制限なら-1）
  turnsLeft() {
    const G = this.G;
    if (G.turnLimit === -1) return -1;
    const total = (G.turnLimit || this.R.roundsPerMatch) * G.players.length;
    return Math.max(0, total - G.turnNo + (G.phase === 'turn' ? 1 : 0));
  }

  beginTurn(i, guard = 0) {
    const G = this.G;
    if (guard > G.players.length * 2 + 2) return;
    if (G.turnLimit !== -1 && G.turnNo >= (G.turnLimit || this.R.roundsPerMatch) * G.players.length) { this.log('試合が長引いたので、残りHPで順位を決めます'); this.endMatch(); return; }
    G.turn = i; G.turnNo++; G.lastTarget = -1;
    const p = G.players[i];
    p.combo = 0;
    p.used = p.brewTurn = p.healTurn = p.jackTurn = p.jackMp = 0;
    p.hitCount = 0; // 袋叩き軽減：攻撃された人のターンが来たら、攻撃された回数をリセット（1ターンの間だけ有効）
    p.shield = isP(p, 'shieldKeep') ? Math.floor(p.shield / 3) : 0;
    if (has(p, 'smoke_bomb')) p.shield += 3;
    if (has(p, 'iron_wall')) p.shield += 3;
    if (p.burn > 0) { p.hp -= p.burn; this.log(`${p.name} は火傷で${p.burn}ダメージ`); p.burnStacks = (p.burnStacks || []).map(s => ({ n: s.n, t: s.t - 1 })).filter(s => s.t > 0); p.burn = burnTotal(p); }
    if (p.poison > 0) { p.hp -= p.poison; this.log(`${p.name} は毒で${p.poison}ダメージ`); p.poison--; }
    this.kill(p);
    if (!p.alive) { if (this.checkMatchEnd()) return; this.beginTurn(this.next(i), guard + 1); return; }
    this.afterHpLoss(p);
    if (p.regen > 0) { p.hp = Math.min(p.maxHp, p.hp + p.regen); p.regen--; }
    if (has(p, 'first_aid')) p.hp = Math.min(p.maxHp, p.hp + 2);
    if (has(p, 'herb_pouch')) p.hp = Math.min(p.maxHp, p.hp + 1);
    if (has(p, 'holy_water')) {
      if (p.burn > 0) { p.burn = 0; p.burnStacks = []; } else if (p.poison > 0) p.poison = 0; else if (p.weak > 0) p.weak = 0; else if (p.vuln > 0) p.vuln = 0;
    }
    const first = p.turnsTaken === 0;
    // 泉（勝者の泉・魔力の泉）と魔力の指輪は3ターンに1回だけ：自分の3・6・9ターン目のはじめにMP+1（両方あれば+2）
    const springTurn = (p.turnsTaken + 1) % 3 === 0;
    if (first && has(p, 'knight_crest')) p.shield += 10;
    if (p.champBuff === 'champ_guard' && springTurn) p.shield += 5;
    p.mp = p.maxMp + (first && has(p, 'swift_shoes') ? 2 : 0) + (springTurn && p.champBuff === 'champ_spring' ? 1 : 0) + (springTurn && has(p, 'mana_spring') ? 1 : 0) + (springTurn && has(p, 'mana_ring') ? 1 : 0);
    this.draw(p, p.drawN + (first && has(p, 'bookmark') ? 2 : 0));
    // バフは試合中ずっと保持し、試合終了時（endMatch）で消す。最初のターンだけの効果は first で判定する
    if (first && p.champBuff) { const b = DB.champBuff(p.champBuff); if (b) this.log(`${p.name} の覇者のバフ「${b.name}」が効いている`); }
    if (p.champBuff === 'champ_wisdom') this.draw(p, 1);
    if (has(p, 'lucky_bell') && rand(100) < 25) { this.draw(p, 1); this.log(`${p.name} の福鈴が鳴った（1枚引く）`); }
    if (has(p, 'test_belt') && Math.random() < 0.1) this.brew(p, 1); // 試験管ベルト：毎ターン10%の確率で薬を1つ作る
    const pc = this.R.potionChance * (isP(p, 'potionPlus') ? 2 : 1);
    if (Math.random() < pc && DB.get('potion')) this.addToHand(p, 'potion');
    p.turnsTaken++;
    G.phase = 'turn';
    this.deadline = now() + this.R.turnSeconds;
    this.maybeAutoEnd(i);
  }
  // 手札に使えるカード（MPが足りる・対象がいる）が1枚でもあるか
  canPlayAny(i) {
    const G = this.G, p = G.players[i];
    if (!p || !p.alive) return false;
    const others = G.players.map((q, j) => j).filter(j => isFoe(G, i, j) && G.players[j].alive);
    for (const id of p.hand) {
      const c = DB.get(id);
      if (!c || c.unplayable || c.cost > p.mp) continue;
      if (DB.targeted(c)) { if (others.some(j => !targetBlocked(G, i, j))) return true; continue; }
      if (DB.offensive(c) && (c.target === 'all' || c.target === 'random')) { if (others.length) return true; continue; }
      return true;
    }
    return false;
  }
  // 人間のターンで使えるカードが1枚もなければ自動でターンを終える（CPUは今まで通り自分で判断して終える）
  maybeAutoEnd(i) {
    const G = this.G;
    if (!G || G.phase !== 'turn' || G.turn !== i) return false;
    const p = G.players[i];
    if (!p || p.cpu || !p.alive || this.canPlayAny(i)) return false;
    this.log(`${p.name} は使えるカードがなくなったのでターンを終了した`);
    this.endTurn();
    return true;
  }
  endTurn() {
    const G = this.G, p = G.players[G.turn], keep = [];
    p.took = 0; // 仕返し：自分のターンが終わったら数え直す
    this.returnStolen(p);
    for (const id of p.hand) { const c = DB.get(id); if (c?.retain) keep.push(id); else if (c?.ethereal) p.exhaust.push(id); else p.discard.push(id); }
    p.hand = keep;
    if (p.weak > 0) p.weak--; if (p.vuln > 0) p.vuln--; if (p.lucky > 0) p.lucky--;
    if (this.checkMatchEnd()) return;
    this.beginTurn(this.next(G.turn));
  }
  endMatch() {
    const G = this.G, n = G.players.length;
    if (G.mode === 'team') return this.endTeamMatch();
    const order = [...Array(n).keys()].sort((a, b) => score(G.players[b]) - score(G.players[a]));
    function score(p) { return p.alive ? 1000 + p.hp : p.deathOrder; }
    order.forEach((j, r) => { const p = G.players[j]; p.rank = r + 1; p.lastGain = (n - 1 - r) + (r === 0 ? 1 : 0); p.points += p.lastGain; p.hand = []; p.champBuff = ''; p.readyNext = false; });
    this.log(`第${G.round}戦は ${G.players[order[0]].name} の勝ち！`);
    this.toMatchEnd();
  }
  // チーム戦：残りHPの合計が多いチームの勝ち（相打ちなら最後に倒れた人のチーム）。勝ちチームは全員+1pt
  endTeamMatch() {
    const G = this.G, sum = t => G.players.reduce((s, p) => s + (p.team === t && p.alive ? 1000 + p.hp : 0), 0), last = t => Math.max(...G.players.filter(p => p.team === t).map(p => p.deathOrder));
    const hp = t => G.players.reduce((s, p) => s + (p.team === t && p.alive ? p.hp : 0), 0);
    const a = hp(0) || sum(0), b = hp(1) || sum(1), w = a !== b ? (a > b ? 0 : 1) : (last(0) > last(1) ? 0 : 1);
    G.winTeam = w;
    G.players.forEach(p => { p.rank = p.team === w ? 1 : 2; p.lastGain = p.team === w ? 1 : 0; p.points += p.lastGain; p.hand = []; p.champBuff = ''; p.readyNext = false; });
    G.mvp = G.players.map((p, j) => j).filter(j => G.players[j].team === w).sort((x, y) => N(G.players[y].dmg) - N(G.players[x].dmg))[0];
    this.log(`第${G.round}戦は ${TEAM_NAME[w]} の勝ち！（MVP：${G.players[G.mvp].name}）`);
    this.toMatchEnd();
  }
  // 覇者のバフを選べる人：ふつうは1位、チーム戦では勝ちチームのMVP
  isChamp(j) { const G = this.G; return G.mode === 'team' ? j === G.mvp : G.players[j].rank === 1; }
  toMatchEnd() {
    const G = this.G;
    G.turn = -1;
    // すぐ報酬には入らず、「第○戦 終了！」の確認画面をはさむ（全員がボタンを押すか30秒で次へ）
    G.phase = 'matchend';
    this.deadline = now() + 30;
    this.cpuAt = now() + 1.2;
  }
  // 試合終了の確認画面から次へ進む（最終戦なら最終結果、それ以外は報酬フェーズ）
  proceedFromMatchEnd() {
    const G = this.G, n = G.players.length;
    if (!G || G.phase !== 'matchend') return false;
    if (G.round >= G.rounds) {
      G.phase = 'over';
      G.winner = [...Array(n).keys()].sort((a, b) => G.players[b].points - G.players[a].points || G.players[a].rank - G.players[b].rank)[0];
      if (G.mode === 'team') G.winTeam = G.players[G.winner].team;
      this.log(`優勝は ${G.mode === 'team' ? TEAM_NAME[G.winTeam] : G.players[G.winner].name}！`);
      return true;
    }
    G.phase = 'reward';
    G.rewardRarity = DB.rollRewardRarity(G.round, G.rounds);
    const relicRound = (this.R.relicRounds || []).includes(G.round) && DB.relics.length > 0;
    for (const [j, p] of G.players.entries()) {
      p.choices = DB.rollRewards(p.cls, G.round, G.rounds, this.R.rewardChoices, G.rewardRarity);
      p.relicChoices = relicRound ? DB.rollRelics(p.cls, p.relics, 3) : [];
      p.champBuff = '';
      // 1位だけ覇者のバフを選べる（お守りがある場合はお守り→バフ→カードの順）
      p.step = p.relicChoices.length ? 'relic' : (this.isChamp(j) ? 'champ' : 'card'); p.picked = false; p.ap = (this.R.rewardAp || 3) + N(p.apBonus); p.adds = 0;
      // 最下位のご褒美：カード選択のときに、カードの強化を1回だけ無料でできる
      p.bonusUpgrade = G.mode === 'team' ? p.rank === 2 : p.rank === G.players.length;
    }
    const w = G.players.find((p, j) => this.isChamp(j));
    if (w) this.log(`${w.name} は覇者のバフを選べる！`);
    this.deadline = now() + this.R.rewardSeconds;
    return true;
  }
  reward(i, a) {
    const G = this.G, p = G.players[i];
    if (G.phase !== 'reward' || p.picked) return false;
    if (p.step === 'relic') {
      if (a.kind !== 'relic' || !(a.card >= 0 && a.card < p.relicChoices.length)) return false;
      const r = DB.relic(p.relicChoices[a.card]); if (!r) return false;
      p.relics.push(r.id); this.log(`${p.name} はお守り「${r.name}」を手に入れた`); p.step = this.isChamp(i) ? 'champ' : 'card';
      return true;
    }
    // 覇者のバフ：勝者だけ。行動ポイントは使わない
    if (p.step === 'champ') {
      if (a.kind !== 'champ' || !(a.card >= 0 && a.card < DB.champBuffs.length)) return false;
      const b = DB.champBuffs[a.card]; p.champBuff = b.id; this.log(`${p.name} は覇者のバフ「${b.name}」を選んだ`); p.step = 'card';
      return true;
    }
    // カード追加フェーズ：行動ポイント3回まで行動できる。追加は最大2枚
    if (a.kind === 'skip') { p.step = 'done'; p.picked = true; this.log(`${p.name} は報酬を終えた`); }
    else {
      // 最下位のご褒美：カードの強化を1回だけ無料でできる（行動ポイントは減らない）
      const freeUp = a.kind === 'upgrade' && p.bonusUpgrade;
      if (!freeUp && (p.ap || 0) <= 0) return false;
      if (a.kind === 'addcard') {
        if ((p.adds || 0) >= 2) return false;
        if (!(a.card >= 0 && a.card < p.choices.length)) return false;
        const c = DB.get(p.choices[a.card]); if (!c) return false;
        p.deck.push(c.id); p.choices.splice(a.card, 1); p.adds = (p.adds || 0) + 1;
        this.log(`${p.name} は「${c.name}」をデッキに追加`);
      } else if (a.kind === 'upgrade') {
        if (!(a.card >= 0 && a.card < p.deck.length) || !DB.canUpgrade(p.deck[a.card])) return false;
        const before = DB.get(p.deck[a.card]).name; p.deck[a.card] += '+'; p.bonusUpgrade = false; this.log(`${p.name} は「${before}」を強化した${freeUp ? '（最下位のご褒美・無料）' : ''}`);
      } else if (a.kind === 'remove') {
        if (!(a.card >= 0 && a.card < p.deck.length) || p.deck.length <= this.R.minDeck) return false;
        const c = DB.get(p.deck[a.card]); p.deck.splice(a.card, 1); this.log(`${p.name} は「${c?.name}」をデッキから外した`);
      } else return false;
      if (!freeUp) {
        p.ap = (p.ap || 0) - 1;
        if (p.ap <= 0) { p.step = 'done'; p.picked = true; }
      }
    }
    if (G.players.every(q => q.picked)) { G.round++; this.startMatch(); }
    return true;
  }

  // ---------------- カードを使う ----------------
  hurt(att, t, amount, box) {
    if (att && att !== t && amount > 0) { const dc = (isP(t, 'dodge') ? 15 : 0) + (has(t, 'shadow_cloak') ? 10 : 0); if (dc > 0 && rand(100) < dc) { box.dodged = (box.dodged || 0) + 1; return 0; } }
    const a = Math.min(t.shield, amount);
    t.shield -= a; box.absorbed += a; t.hp -= amount - a;
    if (att && att !== t) { t.took = N(t.took) + amount - a; att.dmg = N(att.dmg) + amount - a; }
    if (t.thorns > 0 && att && att !== t && att.hp > 0) att.hp -= t.thorns;
    return amount - a;
  }
  // 押し付け：自分の悪い状態を1種類（ランダム）、相手に丸ごと移す
  shiftDebuff(p, t) {
    const kinds = ['burn', 'poison', 'weak', 'vuln'].filter(k => p[k] > 0);
    if (!kinds.length) { this.log(`${p.name} には押し付ける悪い状態がなかった`); return; }
    const k = kinds[rand(kinds.length)], label = { burn: '火傷', poison: '毒', weak: '弱体', vuln: '脆弱' }[k];
    if (k === 'burn') { t.burnStacks = (t.burnStacks || []).concat(p.burnStacks || []); t.burn = Math.min(this.R.maxBurn, burnTotal(t)); p.burn = 0; p.burnStacks = []; }
    else { t[k] += p[k]; p[k] = 0; }
    this.log(`${p.name} は${label}を ${t.name} に押し付けた！`);
  }
  stamp1(i, s) {
    const G = this.G, p = G.players[i], t = Date.now();
    if (!STAMPS[s] || t - N(p.stampAt) < 1500) return false;
    p.stampAt = t; G.stampNo = N(G.stampNo) + 1;
    G.stamps = (G.stamps || []).concat({ no: G.stampNo, i, s }).slice(-8);
    return true;
  }
  gainShield(p, v) { if (v > 0) p.shield += v + (has(p, 'big_shield') ? 2 : 0); }

  play(i, a) {
    const G = this.G, p = G.players[i], R = this.R;
    if (!(a.card >= 0 && a.card < p.hand.length) || p.hand[a.card] !== a.cardId) return false;
    const c = DB.get(a.cardId);
    if (!c || c.unplayable || c.cost > p.mp) return false;
    const others = G.players.map((q, j) => j).filter(j => isFoe(G, i, j) && G.players[j].alive);
    const tg = [], single = c.target === 'one' && DB.offensive(c);
    if (DB.offensive(c)) {
      if (c.target === 'all') tg.push(...others);
      else if (c.target === 'random') { if (others.length) tg.push(others[rand(others.length)]); }
      else if (single) { if (!others.includes(a.target) || targetBlocked(G, i, a.target)) return false; tg.push(a.target); }
    }
    // チーム戦：盾や回復のカードは、狙いに味方を選べばその人に使える
    const ally = G.mode === 'team' && a.target >= 0 && a.target !== i && DB.supportable(c) && G.players[a.target]?.alive && !isFoe(G, i, a.target) ? G.players[a.target] : null, rc = ally || p;
    if (ally) tg.length = 0;
    p.hand.splice(a.card, 1);
    const on = condOn(p, c), then = on ? c.then : {}, had = (p.stances || []).slice(), st = s => had.includes(s);
    p.used = N(p.used) + 1;
    (c.exhaust || c.stance ? p.exhaust : p.discard).push(c.id);
    p.mp -= c.cost;
    if (single) G.lastTarget = a.target;
    G.shownBy = i; G.shownCard = c.id; G.shownNo++; G.shownTargets = ally ? [a.target] : tg.slice(); G.fx = [];
    // 使われたカードの履歴（直近8枚）。状態がまとめて届いて表示が飛んでも、画面側で音を取りこぼさないために残す
    G.shownHist = (G.shownHist || []).concat({ no: G.shownNo, id: c.id, by: i }).slice(-8);
    this.log(`${p.name} の「${c.name}」` + (G.shownTargets.length ? ' → ' + G.shownTargets.map(j => G.players[j].name).join('・') : ''));

    // 運まかせ
    const rig = p.rigged && DB.lucky(c);
    if (rig) p.rigged = false;
    const jackpot = N(c.luck) > 0 && (rig || rand(100) < luckChance(p, c));
    if (jackpot) { p.jackTurn = N(p.jackTurn) + 1; p.jackTot = N(p.jackTot) + 1; }
    // 会心：攻撃カードは10%でダメージ2倍（運がいいほど出やすい）
    const critCh = Math.min(50, 10 + (isP(p, 'luckPlus') ? 10 : 0) + Math.floor(N(c.luck) / 2));
    const crit = DB.hits(c) && rand(100) < critCh;
    if (crit) { this.log(`${p.name} の会心！`); G.fx.push({ t: 'crit' }); }
    // 2倍：倍増の秘法カード／倍増の護符で、次に使うカードが2倍（大当たりと重なれば両方かかる）
    let dbl = 1;
    if (p.doubleNext) { dbl = 2; p.doubleNext = false; this.log(`${p.name} の効果2倍！`); }
    const mult = (jackpot ? Math.max(2, N(c.jackpot)) : 1) * dbl;
    // コンボ：このターンに攻撃カードを使うたびにコンボ数が上がる
    if (DB.hits(c)) p.combo = (p.combo || 0) + 1;
    // 倍増の秘法カード：次に使うカードの効果2倍
    if (c.doubleNext) p.doubleNext = true;
    const misfire = !rig && N(c.backfire) > 0 && rand(100) < c.backfire;
    if (jackpot) { this.log(`大当たり！ 効果×${mult}`); G.fx.push({ t: 'jackpot', mult }); }
    if (misfire) { this.log(`ハズレ！ ${p.name} に跳ね返った`); G.fx.push({ t: 'miss' }); }
    if (N(c.selfDamage) > 0) { p.hp -= c.selfDamage; this.afterHpLoss(p); }
    if (N(c.selfVuln) > 0) p.vuln += c.selfVuln;

    // 攻撃力は試合が進んでも変わらない。強くなるのは、報酬でもらうカードや強化、コンボだけ
    if (DB.hits(c)) {
      for (const j of misfire ? [i] : tg) {
        const t = G.players[j], box = { absorbed: 0 }, hpBefore = p.hp;
        let total = 0;
        // 変わり身：次に受ける攻撃カードを1回まるごとかわす
        if (!misfire && t.evade > 0) { t.evade--; this.log(`${t.name} は変わり身でかわした！`); G.fx.push({ t: 'evade', i: j }); continue; }
        const gr = misfire ? 0 : gangupRed(p, t);
        for (let h = 0; h < hitsOf(p, c) && t.hp > 0; h++) total += this.hurt(misfire ? null : p, t, hitDamage(p, misfire ? null : t, c, roll(p, c, rig) * mult * (crit ? 2 : 1)), box);
        if (!misfire) t.hitCount = (t.hitCount || 0) + 1; // 袋叩き軽減：攻撃された回数を+1（1枚のカードで1回。多段ヒットでも1回だけ数える）
        this.log(`${t.name} に${total}ダメージ` + (gr > 0 ? `（袋叩き軽減 -${Math.round(gr * 100)}%）` : '') + (box.absorbed ? `（シールドで${box.absorbed}防いだ）` : ''));
        if (box.dodged) this.log(`${t.name} は攻撃をかわした！`);
        if (!misfire && p.hp < hpBefore) this.log(`${t.name} の棘で ${p.name} に${hpBefore - p.hp}ダメージ`);
        this.afterHpLoss(t);
      }
      this.afterHpLoss(p);
    }
    if (!misfire) for (const j of tg) {
      const t = G.players[j]; if (t.hp <= 0) continue;
      const dp = isP(p, 'debuffPlus') ? 1 : 0, cat = has(p, 'black_cat') ? 1 : 0;
      if (st('hexer')) { const k = (N(c.burn) > 0) + (N(c.poison) > 0) + (N(c.weak) > 0) + (N(c.vuln) > 0); if (k) p.hp = Math.min(p.maxHp, p.hp + k); }
      if (N(c.burn) > 0) { this.applyBurn(t, c.burn * mult + (isP(p, 'burnPlus') ? 1 : 0) + (has(p, 'flint') ? 1 : 0), st('mage')); this.log(`${t.name} は火傷${t.burn}になった`); }
      if (N(c.poison) > 0) { t.poison += c.poison * mult + dp; this.log(`${t.name} は毒${t.poison}になった`); }
      if (N(c.weak) > 0) { t.weak += c.weak * mult + dp + cat; this.log(`${t.name} は弱体${t.weak}になった`); }
      if (N(c.vuln) > 0) { t.vuln += c.vuln * mult + dp + cat; this.log(`${t.name} は脆弱${t.vuln}になった`); }
      if (c.spread) for (const o of others) if (o !== j && G.players[o].hp > 0) {
        const q = G.players[o], half = v => Math.ceil(v / 2);
        if (c.spread === 'burn') this.applyBurn(q, t.burn, st('mage')); else q.poison += half(t.poison);
      }
      if (c.shift > 0) this.shiftDebuff(p, t);
      if (c.bounty) { t.bounty = true; this.log(`${t.name} は賞金首になった！`); }
      if (N(c.junk) > 0) { for (let k = 0; k < c.junk; k++) t.discard.push('junk'); this.log(`${t.name} の捨て札に「迷惑」が${c.junk}枚`); }
      if (N(c.steal) > 0) {
        let got = 0;
        for (let k = 0; k < c.steal * mult; k++) {
          const src = t.pile.length ? t.pile : t.discard; if (!src.length) break;
          const at = src === t.pile ? 0 : rand(src.length);
          const stolenId = src.splice(at, 1)[0];
          if (st('thief')) t.poison += 2; this.addToHand(p, stolenId); (p.stolen || (p.stolen = [])).push({ owner: j, id: stolenId }); got++;
        }
        this.log(got ? `${p.name} は ${t.name} からカードを${got}枚盗んだ` : `${t.name} から盗めるカードがなかった`);
      }
    }
    if (N(c.evade) > 0) p.evade = N(p.evade) + c.evade;
    if (N(c.shieldMax) > 0) { const lo = Math.min(N(c.shield) + (has(p, 'gold_dice') ? 2 : 0), c.shieldMax); this.gainShield(rc, (rig ? c.shieldMax : lo + rand(c.shieldMax - lo + 1)) * mult); }
    else this.gainShield(rc, (N(c.shield) + N(then.shield)) * mult);
    if (N(c.thorns) > 0) p.thorns += c.thorns * mult;
    if (N(c.str) > 0) p.str += c.str * mult;
    // 治療は「悪い状態を cleanseN 種類治す」＋「HP回復」を両方やる（悪い状態がなくても回復する）
    const cureN = N(c.cleanseN) || (c.cleanse ? 99 : 0);
    if (cureN >= 99) this.cleanse(rc);
    else if (cureN > 0) this.cureTypes(rc, cureN);
    const healBase = N(c.heal) + N(c.healPerDeb) * others.reduce((s, j) => s + (G.players[j].hp > 0 ? debuffs(G.players[j]) : 0), 0);
    const healV = healBase > 0 ? this.healAmount(p, healBase * mult) : 0;
    if (healV > 0) { rc.hp = Math.min(rc.maxHp, rc.hp + healV); p.healTurn = N(p.healTurn) + 1; p.healed = N(p.healed) + healV; }
    if (N(c.regen) > 0) rc.regen += c.regen * mult;
    if (N(c.luckBuff) > 0) p.lucky += c.luckBuff;
    if (c.rig) p.rigged = true;
    if (N(c.draw) > 0) this.draw(p, c.draw * mult);
    if (N(then.draw) > 0) this.draw(p, then.draw);
    if (N(c.mp) > 0) p.mp += c.mp * mult;
    if (N(then.mp) > 0) p.mp += then.mp;
    if (jackpot && N(c.mpJackpot) > 0) { p.mp += c.mpJackpot; this.log(`${p.name} は大当たりでMP+${c.mpJackpot}`); }
    if (N(c.createN) > 0) this.brew(p, (c.createN + N(then.createN)) * mult);
    // ---- 構え：使うと試合中ずっと続く。効果は、使ったカードの次のカードから
    if (c.rarity === 'brew') { p.brewTurn = N(p.brewTurn) + 1; p.brewTot = N(p.brewTot) + 1; }
    const foes = () => others.filter(j => G.players[j].hp > 0);
    const zap = (j, v) => { const t = G.players[j], a = Math.min(t.shield, v); t.shield -= a; t.hp -= v - a; t.took = N(t.took) + v - a; p.dmg = N(p.dmg) + v - a; this.log(`${p.name} の構え！ ${t.name} に${v}ダメージ`); this.afterHpLoss(t); };
    const zapOne = v => { const f = foes(); if (f.length && v > 0) zap(f[rand(f.length)], v); };
    if (DB.hits(c)) { p.atkCnt = N(p.atkCnt) + 1; if (st('warrior') && p.atkCnt % 4 === 0) { p.str++; this.log(`${p.name} の構え！ 筋力+1`); } }
    if (st('knight') && (N(c.shield) > 0 || N(c.shieldMax) > 0)) zapOne(4);
    if (st('priest') && healV > 0) zapOne(Math.ceil(healV / 4));
    if (st('alchemist') && c.rarity === 'brew') foes().forEach(j => zap(j, 2));
    if (st('gambler') && jackpot && N(p.jackMp) < 1) { p.jackMp = N(p.jackMp) + 1; p.mp++; }
    if (st('ninja') && c.cost === 0) zapOne(3);
    if (c.stance && !had.includes(c.stance)) { p.stances = had.concat(c.stance); if (c.stance === 'warrior') p.atkCnt = 0; this.log(`${p.name} は「${c.name}」に入った！`); G.fx.push({ t: 'stance' }); }

    for (const j of new Set([...tg, ...others])) {
      const t = G.players[j], was = t.alive;
      this.kill(t);
      if (was && !t.alive && t.bounty) {
        t.bounty = false;
        if (G.mode === 'team') { p.apBonus = N(p.apBonus) + 1; this.log(`${p.name} が賞金首を倒した！ 次の報酬で行動ポイント+1`); }
        else { p.points++; p.bonusPt = N(p.bonusPt) + 1; this.log(`${p.name} が賞金首を倒した！ ポイント+1`); }
        G.fx.push({ t: 'bounty', i });
      }
    }
    this.kill(p);
    if (this.checkMatchEnd()) return true;
    if (!p.alive) { this.beginTurn(this.next(i)); return true; }
    this.maybeAutoEnd(i);
    return true;
  }

  act(i, a) {
    const G = this.G;
    if (!G || !a || i < 0 || i >= G.players.length) return false;
    let ok = false;
    switch (a.kind) {
      case 'difficulty': if (G.phase === 'lobby' && ['easy', 'normal', 'hard'].includes(a.cardId)) { G.cpuLevel = a.cardId; ok = true; } break;
      case 'turnlimit': if (G.phase === 'lobby' && [8, 12, 16, 20, -1].includes(a.card)) { G.turnLimit = a.card; ok = true; } break;
      case 'matchcount': if (G.phase === 'lobby' && Number.isInteger(a.card) && a.card >= 1 && a.card <= 10) { G.matchCount = a.card; ok = true; } break;
      case 'class': if (G.phase === 'lobby' && DB.classes.some(k => k.id === a.cardId)) { G.players[i].cls = a.cardId; ok = true; } break;
      case 'mode': if (G.phase === 'lobby' && i === 0 && ['solo', 'team'].includes(a.cardId)) { G.mode = a.cardId; G.players.forEach((p, j) => { p.team = j % 2; }); ok = true; } break;
      // チームの変更：自分のぶん。ホストは全員ぶん変えられる
      case 'team': { const j = a.target >= 0 && i === 0 ? a.target : i; if (G.phase === 'lobby' && G.mode === 'team' && G.players[j]) { G.players[j].team = G.players[j].team ? 0 : 1; ok = true; } break; }
      case 'stamp': ok = G.phase === 'turn' && this.stamp1(i, a.card); break;
      case 'draft': ok = this.draft(i, a); break;
      case 'relic': case 'champ': case 'addcard': case 'upgrade': case 'remove': case 'skip': ok = this.reward(i, a); break;
      case 'play': ok = G.phase === 'turn' && G.turn === i && G.players[i].alive && this.play(i, a); break;
      case 'end':
        if (G.phase !== 'turn' || G.turn !== i) return false;
        if (a.cardId === 'timeout') this.log(`${G.players[i].name} は時間切れ`);
        this.endTurn(); ok = true; break;
      case 'ready':
        if (G.phase === 'matchend' && !G.players[i].readyNext) {
          G.players[i].readyNext = true;
          if (G.players.every(q => q.readyNext)) this.proceedFromMatchEnd();
          ok = true;
        } break;
    }
    if (ok) G.version++;
    return ok;
  }

  // ---------------- 時間切れ・CPU（毎フレーム呼ぶ。変化があれば true） ----------------
  tick() {
    const G = this.G;
    if (!G || (G.phase !== 'turn' && G.phase !== 'reward' && G.phase !== 'matchend' && G.phase !== 'draft')) return false;
    if (now() >= this.deadline) {
      if (G.phase === 'turn') return this.act(G.turn, { kind: 'end', cardId: 'timeout' });
      if (G.phase === 'matchend') { this.proceedFromMatchEnd(); G.version++; return true; }
      if (G.phase === 'draft') { for (let j = 0; j < G.players.length && G.phase === 'draft'; j++) if (!G.players[j].draftPicked) this.draft(j, { card: rand(Math.max(1, G.players[j].draftChoices.length)) }); G.version++; return true; }
      for (let j = 0; j < G.players.length && G.phase === 'reward'; j++) this.autoReward(j, false);
      G.version++; return true;
    }
    if (G.phase === 'matchend') {
      // CPUは少し待ってから自動で「次へ進む」を押す
      if (this.cpuAt > 0 && now() >= this.cpuAt) {
        let ch = false;
        for (const p of G.players) if (p.cpu && !p.readyNext) { p.readyNext = true; ch = true; }
        this.cpuAt = -1;
        if (G.players.every(q => q.readyNext)) this.proceedFromMatchEnd();
        if (ch) G.version++;
        return ch;
      }
      return false;
    }
    const key = G.phase === 'turn' ? G.turnNo * 2 : -(G.round * 2 + 1);
    if (key !== this.cpuKey) { this.cpuKey = key; this.cpuAt = now() + 1.3 + Math.random() * 0.6; return false; }
    if (this.cpuAt < 0 || now() < this.cpuAt) return false;
    if (G.phase === 'turn' && G.players[G.turn].cpu) { this.cpuAt = now() + 1.2 + Math.random() * 0.6; this.cpuStep(G.turn); return true; }
    this.cpuAt = -1;
    if (G.phase === 'draft') {
      let ch = false;
      for (let j = 0; j < G.players.length && G.phase === 'draft'; j++) if (G.players[j].cpu && !G.players[j].draftPicked) { this.draft(j, { card: rand(G.players[j].draftChoices.length) }); ch = true; }
      if (ch) G.version++;
      return ch;
    }
    if (G.phase === 'reward') {
      let ch = false;
      for (let j = 0; j < G.players.length && G.phase === 'reward'; j++) if (G.players[j].cpu && !G.players[j].picked) { this.autoReward(j, true); ch = true; }
      if (ch) G.version++;
      return ch;
    }
    return false;
  }
  autoReward(j, smart) {
    const G = this.G, p = G.players[j];
    let guard = 0;
    while (G.phase === 'reward' && !p.picked && guard++ < 8) {
      if (p.step === 'relic') { if (!this.reward(j, { kind: 'relic', card: rand(p.relicChoices.length) })) break; continue; }
      if (p.step === 'champ') { if (!this.reward(j, { kind: 'champ', card: rand(DB.champBuffs.length) })) break; continue; }
      // 行動ポイントを使い切る：追加（最大2枚）→強化→（賢いCPUは）弱い初期カードを破棄→終了
      if ((p.adds || 0) < 2 && p.choices.length) {
        const best = smart ? p.choices.map((id, k) => k).sort((a, b) => DB.rarityRank(DB.get(p.choices[b])) - DB.rarityRank(DB.get(p.choices[a])))[0] : rand(p.choices.length);
        if (this.reward(j, { kind: 'addcard', card: best })) continue;
      }
      const up = p.deck.map((id, k) => k).filter(k => DB.canUpgrade(p.deck[k]))
        .sort((a, b) => DB.rarityRank(DB.get(p.deck[b])) - DB.rarityRank(DB.get(p.deck[a])) || N(DB.get(p.deck[b]).damage) - N(DB.get(p.deck[a]).damage));
      if (up.length && this.reward(j, { kind: 'upgrade', card: up[0] })) continue;
      if (smart && p.deck.length > this.R.minDeck) {
        const weak = p.deck.map((id, k) => k).filter(k => DB.get(p.deck[k])?.rarity === 'starter')
          .sort((a, b) => N(DB.get(p.deck[a]).damage) + N(DB.get(p.deck[a]).shield) - N(DB.get(p.deck[b]).damage) - N(DB.get(p.deck[b]).shield))[0];
        if (weak != null && this.reward(j, { kind: 'remove', card: weak })) continue;
      }
      this.reward(j, { kind: 'skip' });
    }
  }
  stamp() { const G = this.G; if (G) G.timeLeft = (G.phase === 'turn' || G.phase === 'reward' || G.phase === 'matchend' || G.phase === 'draft') ? Math.max(0, this.deadline - now()) : 0; }

  cpuStep(i) {
    const G = this.G, p = G.players[i];
    const others = G.players.map((q, j) => j).filter(j => isFoe(G, i, j) && G.players[j].alive);
    if (!others.length) { this.act(i, { kind: 'end' }); return; }
    let allowed = others.filter(j => !targetBlocked(G, i, j));
    if (!allowed.length) allowed = others;
    // 狙う相手：ポイントが一番多い人（＝1位）、同点ならHP＋盾が多い人
    const leader = allowed.slice().sort((a, b) => (G.players[b].points - G.players[a].points) || ((G.players[b].hp + G.players[b].shield) - (G.players[a].hp + G.players[a].shield)))[0];
    const wt = G.players[leader], low = p.hp * 2 <= p.maxHp;
    const lvl = G.cpuLevel || 'normal';
    let best = -1, bestScore = lvl === 'easy' ? 4 : lvl === 'hard' ? 0 : 0.5;
    p.hand.forEach((id, k) => {
      const c = DB.get(id);
      if (!c || c.unplayable || c.cost > p.mp) return;
      const m = c.target === 'all' ? others.length : 1;
      const lm = 1 + (N(c.luck) > 0 ? luckChance(p, c) / 100 * (Math.max(2, N(c.jackpot)) - 1) : 0);
      let s = 0;
      if (DB.hits(c)) { const avg = avgBase(p, c); s += hitDamage(p, wt, c, avg) * hitsOf(p, c, true) * m * lm * (1 - N(c.backfire) / 100 * 2); }
      s += N(c.burn) * 2.5 * m + N(c.poison) * 1.5 * m + N(c.weak) * 1.5 * m + N(c.vuln) * 2 * m + N(c.junk) * 1.5 * m + N(c.steal) * 3;
      if (N(c.shield) > 0 || N(c.shieldMax) > 0) s += (N(c.shield) + N(c.shieldMax)) / (N(c.shieldMax) > 0 ? 2 : 1) * (low ? 1.2 : 0.6) * lm;
      s += N(c.thorns) * 1.5 + N(c.str) * 4;
      if (N(c.heal) > 0) s += Math.min(c.heal, p.maxHp - p.hp) * 1.1;
      const cureN = N(c.cleanseN) || (c.cleanse ? debuffs(p) : 0);
      if (cureN > 0) s += Math.min(cureN, debuffs(p)) * 5;
      s += N(c.regen) * 1.5 + N(c.draw) * 3 + N(c.mp) * 3 + N(c.createN) * 4;
      if (N(c.mpJackpot) > 0) s += N(c.mpJackpot) * 3 * (luckChance(p, c) / 100);
      if (N(c.luckBuff) > 0 || c.rig) s += 4;
      if (N(c.selfDamage) > 0) s -= p.hp <= c.selfDamage + 4 ? 100 : c.selfDamage * 0.6;
      s -= N(c.selfVuln) * 1.5;
      if (c.stance) s = inStance(p, c.stance) ? 0 : 14;
      if (c.spread) s += c.spread === 'burn' ? (wt.burn + 2) * 2 * (others.length - 1) : 2.5 * (others.length - 1);
      if (N(c.healPerDeb) > 0) s += Math.min(c.healPerDeb * others.reduce((x, j) => x + debuffs(G.players[j]), 0), p.maxHp - p.hp) * 1.1;
      if (c.when) { if (condOn(p, c)) s += N(c.then.draw) * 3 + N(c.then.mp) * 3 + N(c.then.shield) * 0.6 + N(c.then.createN) * 4; else s *= 0.6; }
      if (N(c.perUsed) > 0 && p.used < 3) s *= 0.5;
      if (inStance(p, 'thief')) s += N(c.steal) * 3;
      if (inStance(p, 'knight') && (N(c.shield) > 0 || N(c.shieldMax) > 0)) s += 3;
      if (inStance(p, 'priest') && N(c.heal) > 0) s += this.healAmount(p, c.heal) / 2;
      if (inStance(p, 'ninja') && c.cost === 0) s += 2;
      if (inStance(p, 'alchemist') && c.rarity === 'brew') s += 2 * others.length;
      if (c.shift > 0) s += debuffs(p) > 0 ? 7 : 0;
      if (c.bounty) s += wt.bounty ? 0 : 3;
      if (c.evade > 0) s += p.evade > 0 ? 1 : 6;
      if (c.bodySlam && p.shield === 0) s = 0;
      if (c.revenge > 0 && !(p.took > 0)) s = 0;
      s -= c.cost * 0.3;
      if (s > bestScore) { bestScore = s; best = k; }
    });
    if (best < 0) { this.act(i, { kind: 'end' }); return; }
    const cd = DB.get(p.hand[best]);
    let t = -1;
    if (DB.targeted(cd)) {
      // とどめを刺せる相手がいればそちらを優先、なければ1位を狙う
      const avg = avgBase(p, cd);
      t = allowed.find(j => (G.players[j].hp + G.players[j].shield) <= hitDamage(p, G.players[j], cd, avg)) ?? leader;
      const rc = lvl === 'easy' ? 0.6 : lvl === 'hard' ? 0 : 0.3; if (Math.random() < rc) t = allowed[rand(allowed.length)];
    }
    if (!this.act(i, { kind: 'play', card: best, cardId: p.hand[best], target: t })) this.act(i, { kind: 'end' });
  }

  // 他の人には手札などを見せない
  maskFor(id) {
    const g = JSON.parse(JSON.stringify(this.G));
    for (const p of g.players) {
      if (p.id === id) continue;
      for (const k of ['hand', 'pile', 'discard', 'exhaust', 'deck']) p[k] = p[k].map(() => '?');
      p.choices = []; p.relicChoices = []; p.draftChoices = []; p.stolen = [];
    }
    return g;
  }
}

