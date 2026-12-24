// カード・職業・お守りのデータと、説明文などの計算（Unity版 CardDB.cs と同じ内容）
// カードの数値を変えたいときは cards.json を書き換えるだけでOK
const DB = {
  rules: {}, cards: [], classes: [], relics: [], map: {},

  load(data) {
    this.rules = Object.assign({ rounds: 5, turnSeconds: 60, rewardSeconds: 60, rewardChoices: 6, maxHand: 10, burnTurns: 3, maxBurn: 9, roundsPerMatch: 12, minDeck: 10, relicRounds: [2, 4], potionChance: 0.34, rewardAp: 3, hpBonus: 10, hpPerRound: 25 }, data.rules || {});
    this.cards = []; this.map = {};
    for (const c of data.cards || []) {
      if (!c || !c.id || this.map[c.id]) continue;
      const d = Object.assign({ cls: 'neutral', rarity: 'common', target: 'one', cost: 0, hits: 1 }, c);
      if (!(d.hits >= 1)) d.hits = 1;
      this.map[d.id] = d; this.cards.push(d);
    }
    this.classes = (data.classes || []).filter(k => k && k.id);
    this.relics = (data.relics || []).filter(r => r && r.id);
  },

  // 構え：使うとその試合の間ずっと続く。同じ構えは重ならない
  stances: {
    warrior: '攻撃カードを4枚使うたび、筋力+1',
    knight: 'シールドのカードを使うたび、ランダムな相手に4ダメージ',
    thief: 'カードを1枚盗むたび、盗んだ相手に毒2',
    priest: '回復カードを使うたび、回復量の4分の1をランダムな相手にダメージ',
    mage: '自分がつけた火傷は、時間がたっても消えない',
    alchemist: '薬を使うたび、相手全員に2ダメージ',
    hexer: '相手に悪い状態をつけるたび、1種類につきHP1回復',
    gambler: '大当たりすると、MP+1（1ターンに1回）',
    ninja: '0コストのカードを使うたび、ランダムな相手に3ダメージ',
  },
  whenText: { atk: 'このターンに攻撃していたら', shield: 'シールドが残っていたら', heal: 'このターンに回復していたら', brew: 'このターンに薬を使っていたら', jack: 'このターンに大当たりしていたら', used2: 'このターンに2枚以上使っていたら' },

  // 判定まわり
  hits: c => (c.damage > 0) || !!c.bodySlam || (c.rollMax > 0) || (c.perDebuff > 0) || (c.revenge > 0) || (c.shieldPart > 0) || (c.healedPart > 0) || (c.perBurn > 0) || (c.perPoison > 0),
  offensive(c) { return this.hits(c) || c.burn > 0 || c.poison > 0 || c.weak > 0 || c.vuln > 0 || c.junk > 0 || c.steal > 0 || c.shift > 0 || !!c.bounty || !!c.spread; },
  lucky: c => c.luck > 0 || c.rollMax > 0 || c.shieldMax > 0 || c.backfire > 0,
  // チーム戦で味方にも使えるカード（盾・回復・再生・浄化だけのもの）
  supportable(c) { return !!c && c.target === 'self' && !this.offensive(c) && (c.shield > 0 || c.shieldMax > 0 || c.heal > 0 || c.regen > 0 || c.cleanseN > 0 || !!c.cleanse); },
  targeted(c) { return c.target === 'one' && this.offensive(c); },

  // "xxx+" は強化版。初めて使うときに作って覚えておく
  get(id) {
    if (!id) return null;
    if (this.map[id]) return this.map[id];
    if (id.endsWith('+')) {
      const b = this.map[id.slice(0, -1)];
      if (b && this.canUpgradeDef(b)) return (this.map[id] = this.makeUpgrade(b));
    }
    return null;
  },
  canUpgradeDef: c => !!c && !c.upgraded && !c.unplayable && !['status', 'temp', 'brew'].includes(c.rarity),
  canUpgrade(id) { return !!id && !id.endsWith('+') && this.canUpgradeDef(this.get(id)); },
  makeUpgrade(b) {
    const c = JSON.parse(JSON.stringify(b));
    c.id = b.id + '+'; c.name = b.name + '+'; c.upgraded = true; c.text = '';
    let any = false;
    const n = k => c[k] || 0;
    if (n('rollMax') > 0) { c.damage = n('damage') + 1; c.rollMax += c.hits > 1 ? 1 : 3; any = true; }
    else if (n('damage') > 0) { c.damage += c.hits > 1 ? 1 : Math.max(2, Math.round(c.damage * 0.35)); any = true; }
    if (n('perDebuff') > 0) { c.perDebuff++; any = true; }
    if (n('perBurn') > 0) { c.perBurn++; any = true; }
    if (n('perPoison') > 0) { c.perPoison += 0.5; any = true; }
    if (n('mpJackpot') > 0) { c.mpJackpot++; any = true; }
    if (n('shieldMax') > 0) { c.shieldMax += 3; any = true; }
    if (n('poison') > 0) { c.poison += 2; any = true; }
    if (n('regen') > 0) { c.regen += 2; any = true; }
    if (n('steal') > 0) { c.steal++; any = true; }
    if (n('createN') > 0) { c.createN++; any = true; }
    if (n('luck') > 0) { c.luck = Math.min(90, c.luck + 15); any = true; }
    if (n('backfire') > 0) { c.backfire = Math.max(0, c.backfire - 15); any = true; }
    if (n('luckBuff') > 0) { c.luckBuff += 2; any = true; }
    if (c.bodySlam || c.revenge) { c.cost = Math.max(0, c.cost - 1); any = true; }
    if (n('shield') > 0 && !n('shieldMax')) { c.shield += c.cls === 'knight' ? Math.max(2, Math.floor(c.shield * 0.35)) : Math.max(3, Math.round(c.shield * 0.35)); any = true; } // 騎士の盾は強化の伸びを抑える（基本-1・強化版-2に合わせる）
    if (n('burn') > 0) { c.burn++; any = true; }
    if (n('heal') > 0) { c.heal += Math.max(3, Math.floor(c.heal / 3)); any = true; }
    if (n('str') > 0) { c.str++; any = true; }
    if (n('weak') > 0) { c.weak++; any = true; }
    if (n('vuln') > 0) { c.vuln++; any = true; }
    if (n('junk') > 0) { c.junk++; any = true; }
    if (!any) {
      if (n('draw') > 0) c.draw++;
      if (n('mp') > 0) c.mp++;
      if (!n('draw') && !n('mp')) c.cost = Math.max(0, c.cost - 1);
      if (c.rig) c.exhaust = false;
    }
    return c;
  },

  cls(id) { return this.classes.find(k => k.id === id) || this.classes[0]; },
  hpGrowthFor(k) { const g = k && k.hpGrowth; return (typeof g === 'number' && g > 0) ? g : (this.rules.hpPerRound || 25); },
  relic(id) { return this.relics.find(r => r.id === id); },

  // 覇者のバフ：その試合の勝者だけが、報酬フェーズで1つ選べる。次の試合だけ効く
  champBuffs: [
    { id: 'champ_str', name: '勝者の闘志', desc: '次の試合中、攻撃力+1（筋力+1）', icon: 'muscle' },
    { id: 'champ_guard', name: '勝者の守り', desc: '次の試合、3ターンに1回、ターン開始時に盾+5', icon: 'shield' },
    { id: 'champ_wisdom', name: '勝者の知恵', desc: '次の試合、毎ターン、カードを1枚多く引く', icon: 'cards' },
    { id: 'champ_spring', name: '勝者の泉', desc: '次の試合、3ターンに1回MP+1回復', icon: 'drop' },
  ],
  champBuff(id) { return this.champBuffs.find(b => b.id === id) || null; },
  rarityRank: c => !c ? 0 : c.rarity === 'rare' ? 3 : c.rarity === 'uncommon' ? 2 : 1,
  rarityName: c => ({ rare: 'レア', uncommon: 'アンコモン', starter: '初期カード', status: '状態カード', brew: '薬', temp: '支給品' })[c.rarity] || 'コモン',

  // 報酬フェーズ全体で統一するレア度を1回だけ決める（全員・全選択肢が同じレア度）
  rollRewardRarity(round, rounds) {
    if (round === rounds - 1) return 'rare'; // 最終戦前の報酬はレアで統一
    const t = rounds <= 1 ? 1 : Math.min(1, Math.max(0, (round - 1) / (rounds - 1)));
    const pRare = 0.05 + 0.45 * t, pUnc = 0.30 + 0.10 * t;
    const r = Math.random();
    return r < pRare ? 'rare' : r < pRare + pUnc ? 'uncommon' : 'common';
  },
  // 試合後のカード候補。rarity を渡すと全選択肢がそのレア度になる
  rollRewards(cls, round, rounds, count, rarity) {
    const t = rounds <= 1 ? 1 : Math.min(1, Math.max(0, (round - 1) / (rounds - 1)));
    const pRare = 0.05 + 0.45 * t, pUnc = 0.30 + 0.10 * t;
    const pool = this.cards.filter(c => ['common', 'uncommon', 'rare'].includes(c.rarity) && (c.cls === cls || c.cls === 'neutral'));
    const res = [];
    for (let i = 0; i < count * 6 && res.length < count; i++) {
      const r = Math.random();
      const want = rarity || (r < pRare ? 'rare' : r < pRare + pUnc ? 'uncommon' : 'common');
      let cand = pool.filter(c => c.rarity === want && !res.includes(c.id));
      if (!cand.length) { if (rarity) break; cand = pool.filter(c => !res.includes(c.id)); }
      if (!cand.length) break;
      const own = cand.filter(c => c.cls === cls);
      const pick = own.length && Math.random() < 0.85 ? own : cand;
      res.push(pick[rand(pick.length)].id);
    }
    return res;
  },

  // ドラフト（第1戦の前）：自分の職業か共通のコモン／アンコモンから4枚。初期カード（rarity=starter）は含まない
  rollDraft(cls) {
    // 1枚ごとに85%で自分の職業から、残りは共通も含めた全体から選ぶ（同じカードは出ない）
    const pool = this.cards.filter(c => ['common', 'uncommon'].includes(c.rarity) && (c.cls === cls || c.cls === 'neutral'));
    const res = [];
    while (res.length < 4) {
      const cand = pool.filter(c => !res.includes(c.id));
      if (!cand.length) break;
      const own = cand.filter(c => c.cls === cls);
      const from = own.length && Math.random() < 0.85 ? own : cand;
      res.push(from[rand(from.length)].id);
    }
    return res;
  },

  // 職業専用2つ＋共通1つ（足りなければ残りから）
  rollRelics(cls, owned, count) {
    const own = this.relics.filter(r => r.cls === cls && !owned.includes(r.id)).map(r => r.id);
    const shared = this.relics.filter(r => !r.cls && !owned.includes(r.id)).map(r => r.id);
    const res = [];
    const take = (from, n) => { while (n-- > 0 && from.length && res.length < count) res.push(from.splice(rand(from.length), 1)[0]); };
    take(own, count - 1); take(shared, count - res.length); take(own, count - res.length);
    return res;
  },
  brews() { return this.cards.filter(c => c.rarity === 'brew').map(c => c.id); },

  // 表示用の文字
  typeName(c) {
    if (c.unplayable) return '状態';
    if (c.stance) return '構え';
    if (c.spread) return this.hits(c) ? '攻撃' : '妨害';
    if (c.healPerDeb > 0) return '回復';
    if (c.shift > 0 || c.bounty) return '妨害';
    if (c.evade > 0) return '防御';
    if (this.hits(c)) return c.target === 'all' ? '全体攻撃' : '攻撃';
    if (c.burn > 0 || c.poison > 0 || c.weak > 0 || c.vuln > 0 || c.junk > 0 || c.steal > 0) return '妨害';
    if (c.shield > 0 || c.shieldMax > 0 || c.thorns > 0) return '防御';
    if (c.heal > 0 || c.regen > 0 || c.cleanse || c.cleanseN > 0) return '回復';
    if (c.str > 0) return '強化';
    if (c.createN > 0) return '調合';
    return '補助';
  },
  powerText(c) {
    if (c.unplayable) return '×';
    if (c.stance) return '構';
    if (c.shieldPart > 0) return '盾½';
    if (c.healedPart > 0) return '癒';
    if (c.healPerDeb > 0) return '収';
    if (c.perUsed > 0) return `${c.damage}×?`;
    if (c.bodySlam) return '盾';
    if (c.revenge > 0) return '返';
    if (c.shift > 0) return '移';
    if (c.bounty) return '印';
    if (c.evade > 0) return '避';
    if (c.rollMax > 0) return `${c.damage || 0}~${c.rollMax}` + (c.hits > 1 ? `×${c.hits}` : '');
    if (c.perDebuff > 0 && !c.damage) return '呪';
    if (c.perBurn > 0) return '火×' + c.perBurn;
    if (c.perPoison > 0) return '毒×' + c.perPoison;
    if (c.damage > 0) return c.hits > 1 ? `${c.damage}×${c.hits}` : `${c.damage}`;
    if (c.steal > 0) return '盗' + c.steal;
    if (c.poison > 0) return '毒' + c.poison;
    if (c.burn > 0) return '火' + c.burn;
    if (c.shieldMax > 0) return `盾${c.shield || 0}~${c.shieldMax}`;
    if (c.shield > 0) return '盾' + c.shield;
    if (c.createN > 0) return '薬' + c.createN;
    if (c.regen > 0) return '再' + c.regen;
    if (c.luckBuff > 0) return '運' + c.luckBuff;
    if (c.rig) return '必中';
    if (c.doubleNext) return '×2';
    if (c.vuln > 0) return '脆' + c.vuln;
    if (c.weak > 0) return '弱' + c.weak;
    if (c.junk > 0) return '迷' + c.junk;
    if (c.thorns > 0) return '棘' + c.thorns;
    if (c.heal > 0) return '+' + c.heal;
    if (c.cleanse || c.cleanseN > 0) return '浄';
    if (c.str > 0) return '力+' + c.str;
    if (c.draw > 0) return '引' + c.draw;
    if (c.mp > 0) return 'MP+' + c.mp;
    if (c.mpJackpot > 0) return 'MP+' + c.mpJackpot;
    return '★';
  },
  describe(c) {
    if (c.text) return c.text;
    const p = [], who = c.target === 'all' ? '相手全員' : c.target === 'random' ? 'ランダムな相手' : '相手';
    if (c.selfDamage > 0) p.push(`自分に${c.selfDamage}ダメージ`);
    if (c.revenge > 0) p.push('前の自分のターンのあとに受けたダメージを、そのまま相手に返す');
    if (c.shift > 0) p.push('自分の悪い状態を1種類、相手に移す');
    if (c.bounty) p.push('相手に印をつける。カードで倒した人はポイント+1');
    if (c.evade > 0) p.push('次に受ける攻撃カードを1回かわす');
    if (c.stance) p.push('この試合の間ずっと：' + this.stances[c.stance]);
    if (c.shieldPart > 0) p.push(`${who}に自分のシールドの半分のダメージ`);
    if (c.healedPart > 0) p.push(`${who}に、この試合で回復した量の3分の1ダメージ（最大${c.cap}）`);
    if (c.bodySlam) p.push(`${who}に自分のシールドと同じダメージ`);
    if (c.rollMax > 0) p.push(`${who}に${c.damage || 0}〜${c.rollMax}のランダムダメージ` + (c.hits > 1 ? `を${c.hits}回` : ''));
    else if (c.perUsed > 0) p.push(`${who}に${c.damage}ダメージを、このターンに使ったカードの枚数だけ（最大${c.perUsed}回）`);
    else if (c.damage > 0) p.push(`${who}に${c.damage}ダメージ` + (c.hits > 1 ? `を${c.hits}回` : ''));
    if (c.perStr > 0) p.push(`筋力1つにつき、さらに+${c.perStr}`);
    if (c.ifPoison > 0) p.push(`相手が毒なら${c.ifPoison}倍`);
    if (c.perStolen > 0) p.push(`このターンに盗んだカード1枚につき+${c.perStolen}`);
    if (c.perBrew > 0) p.push(`この試合で使った薬1つにつき+${c.perBrew}（最大+${c.cap}）`);
    if (c.perJack > 0) p.push(`この試合の大当たり1回につき+${c.perJack}（最大+${c.cap}）`);
    if (c.perDebuff > 0) p.push(`相手の悪い状態1つにつき+${c.perDebuff}ダメージ`);
    if (c.perBurn > 0) p.push(c.target === 'all' ? `相手全員に、その人の火傷の数×${c.perBurn}ダメージ` : `相手の火傷の数×${c.perBurn}ダメージ`);
    if (c.perPoison > 0) p.push(`相手の毒の数×${c.perPoison}ダメージ`);
    if (c.desperate > 0) p.push(`HP半分以下なら+${c.desperate}`);
    if (c.burn > 0) p.push(`${who}に火傷${c.burn}`);
    if (c.poison > 0) p.push(`${who}に毒${c.poison}`);
    if (c.weak > 0) p.push(`${who}に弱体${c.weak}`);
    if (c.vuln > 0) p.push(`${who}に脆弱${c.vuln}`);
    if (c.junk > 0) p.push(`${who}の捨て札に「迷惑」を${c.junk}枚`);
    if (c.steal > 0) p.push(`${who}の山札の上から${c.steal}枚盗む（ターンの終わりに返す）`);
    if (c.spread) p.push(c.spread === 'burn' ? 'その火傷を、ほかの相手全員にもつける' : 'その毒の半分を、ほかの相手全員にもつける');
    if (c.healPerDeb > 0) p.push(`相手全員についている悪い状態1種類につき、HP${c.healPerDeb}回復`);
    if (c.selfVuln > 0) p.push(`自分も脆弱${c.selfVuln}`);
    if (c.shieldMax > 0) p.push(`シールド${c.shield || 0}〜${c.shieldMax}（ランダム）`);
    else if (c.shield > 0) p.push(`シールド${c.shield}`);
    if (c.thorns > 0) p.push(`棘${c.thorns}`);
    if (c.str > 0) p.push(`筋力+${c.str}`);
    if (c.heal > 0) p.push(`HP${c.heal}回復`);
    if (c.regen > 0) p.push(`再生${c.regen}`);
    if (c.cleanseN > 0) p.push(`自分の悪い状態を${c.cleanseN}種類治す`);
    else if (c.cleanse) p.push('自分の悪い状態を全部治す');
    if (c.createN > 0) p.push(`薬を${c.createN}つ作って手札に`);
    if (c.luckBuff > 0) p.push(`${c.luckBuff}ターンの間 大当たり+30%`);
    if (c.rig) p.push('次の運まかせカードが必ず大当たり');
    if (c.doubleNext) p.push('次に使うカードの効果2倍');
    if (c.draw > 0) p.push(`${c.draw}枚引く`);
    if (c.mp > 0) p.push(`MP+${c.mp}`);
    if (c.mpJackpot > 0) p.push(`大当たりでMP+${c.mpJackpot}`);
    if (c.luck > 0) p.push(`${c.luck}%で大当たり（効果×${Math.max(2, c.jackpot || 0)}）`);
    if (c.backfire > 0) p.push(`${c.backfire}%でハズレ（自分に当たる）`);
    if (c.when) { const t = c.then, x = []; if (t.shield) x.push(`シールドさらに+${t.shield}`); if (t.createN) x.push(`薬をさらに${t.createN}つ作る`); if (t.draw) x.push(`${t.draw}枚引く`); if (t.mp) x.push(`MP+${t.mp}`); p.push(this.whenText[c.when] + '、' + x.join('・')); }
    return p.join('・');
  },
  keywords(c) {
    const k = [];
    if (c.stance) k.push('構え'); if (c.innate) k.push('先手'); if (c.retain) k.push('保留'); if (c.exhaust) k.push('廃棄'); if (c.ethereal) k.push('消滅');
    return k.join('　');
  },
  keywordHelp: '構え: 使うとその試合の間ずっと効く。同じ構えは重ならない／先手: 試合の最初の手札に必ず来る／保留: ターンが終わっても手札に残る／廃棄: 使うとこの試合では消える／消滅: 使わずにターンが終わると消える',
  iconKey(c) {
    if (c.icon) return c.icon;
    if (c.unplayable) return 'junk';
    if (c.stance) return 'star';
    if (c.shieldPart > 0) return 'shield';
    if (c.healedPart > 0) return 'cross';
    if (c.healPerDeb > 0) return 'heart';
    if (c.perUsed > 0) return 'swords';
    if (c.spread === 'curse') return 'skull';
    if (c.revenge > 0) return 'swords';
    if (c.shift > 0) return 'hand';
    if (c.bounty) return 'coin';
    if (c.evade > 0) return 'shoe';
    if (c.bodySlam) return 'shield';
    if (c.steal > 0) return 'hand';
    if (c.createN > 0) return 'potion';
    if (c.rollMax > 0 || c.shieldMax > 0) return 'dice';
    if (c.luck > 0 || c.backfire > 0) return 'coin';
    if (c.perDebuff > 0) return 'skull';
    if (c.perBurn > 0) return 'flame';
    if (c.perPoison > 0) return 'drop';
    if (c.poison > 0 && !this.hits(c)) return 'drop';
    if (c.damage > 0 && c.burn > 0) return 'flame';
    if (c.damage > 0) return c.target === 'all' ? 'burst' : c.target === 'random' ? 'bolt' : c.hits > 1 ? 'swords' : 'sword';
    if (c.burn > 0) return 'flame';
    if (c.junk > 0) return 'mail';
    if (c.weak > 0 || c.vuln > 0) return 'skull';
    if (c.thorns > 0) return 'spikes';
    if (c.shield > 0) return 'shield';
    if (c.heal > 0 || c.cleanse || c.cleanseN > 0) return 'heart';
    if (c.regen > 0) return 'cross';
    if (c.str > 0) return 'muscle';
    if (c.draw > 0) return 'cards';
    return 'star';
  },
  colorOf(c) {
    if (c && c.color) return c.color;
    if (!c || c.cls === 'status') return '#868E96';
    if (c.cls === 'neutral') return '#40C057';
    return this.classColor(c.cls);
  },
  classColor(cls) { const k = this.classes.find(x => x.id === cls); return k && k.color || '#868E96'; },
  metal: c => ({ rare: '#F2C14E', uncommon: '#8DB8FF', brew: '#9BE7A0', temp: '#9BE7A0', status: '#6C6F80' })[c.rarity] || '#C9CDD8',
};
function rand(n) { return Math.floor(Math.random() * n); }

