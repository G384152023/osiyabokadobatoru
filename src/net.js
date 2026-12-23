// オンライン対戦の通信。部屋コードでつながる
//  ・claude.ai のアーティファクトとして開いたとき → claude の「room」機能（招待した人どうし）
//  ・普通のWebサイト（GitHub Pages など）に置いたとき → PeerJS（ブラウザ同士の直接通信）
// どちらでも同じ使い方: Net.open(code, isHost, onMsg) → Net.send(msg)
const Net = {
  kind: '', ready: false, onMsg: null, isHost: false, code: '',
  _room: null, _peer: null, _conns: [], _conn: null,

  async open(code, isHost, onMsg) {
    this.close();
    this.code = code; this.isHost = isHost; this.onMsg = onMsg;
    // 同じパソコンの別タブどうし（動作確認用: URLの最後に ?local をつける）
    if (location.search.includes('local') && window.BroadcastChannel) {
      this.kind = 'local';
      this._bc = new BroadcastChannel('oshabo-' + code);
      this._bc.onmessage = e => this.onMsg(e.data);
      this.ready = true;
      return true;
    }
    const room = await this._claudeRoom();
    if (room) {
      this.kind = 'room';
      this._room = room.join ? await room.join('oshabo-' + code) : room;
      this._room.on('osb', d => { if (d && d.code === code) this.onMsg(d.m); });
      this.ready = true;
      return true;
    }
    await this._loadPeer();
    if (!window.Peer) throw new Error('通信の部品を読み込めませんでした');
    this.kind = 'peer';
    return new Promise((ok, ng) => {
      const peer = isHost ? new Peer('oshabo-' + code) : new Peer();
      this._peer = peer;
      peer.on('error', e => ng(new Error(e.type === 'unavailable-id' ? 'その部屋コードは使われています' : e.type === 'peer-unavailable' ? '部屋が見つかりません' : '接続できませんでした（' + e.type + '）')));
      peer.on('open', () => {
        if (isHost) {
          peer.on('connection', c => {
            this._conns.push(c);
            c.on('data', m => { if (m && m.t === 'hello') c._pid = m.id; this.onMsg(m); });
            c.on('close', () => { this._conns = this._conns.filter(x => x !== c); if (c._pid) this.onMsg({ t: 'bye', id: c._pid }); });
          });
          this.ready = true; ok(true);
        } else {
          const c = peer.connect('oshabo-' + code, { reliable: true });
          this._conn = c;
          c.on('open', () => { this.ready = true; ok(true); });
          c.on('data', m => this.onMsg(m));
          c.on('close', () => this.onMsg({ t: 'hostgone' }));
          setTimeout(() => { if (!this.ready) ng(new Error('部屋が見つかりません')); }, 9000);
        }
      });
    });
  },

  // ホスト→全員 / 参加者→ホスト
  send(m) {
    if (!this.ready) return;
    if (this.kind === 'local') { this._bc.postMessage(m); return; }
    if (this.kind === 'room') { try { this._room.emit('osb', { code: this.code, m }); } catch (e) { console.warn(e); } return; }
    if (this.isHost) for (const c of this._conns) { if (m.to && c._pid && c._pid !== m.to) continue; try { c.send(m); } catch (e) {} }
    else if (this._conn) this._conn.send(m);
  },
  close() {
    try { this._room && this._room.leave && this._room.leave(); } catch (e) {}
    try { this._peer && this._peer.destroy(); } catch (e) {}
    try { this._bc && this._bc.close(); } catch (e) {} this._bc = null;
    this._room = null; this._peer = null; this._conns = []; this._conn = null; this.ready = false; this.kind = '';
  },

  async _claudeRoom() {
    if (!window.claude || !window.claude.use) return null;
    try { return await Promise.race([window.claude.use('room'), new Promise(r => setTimeout(() => r(null), 4000))]); } catch (e) { return null; }
  },
  async _loadPeer() {
    if (window.Peer) return;
    for (const src of ['https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.5.5/peerjs.min.js', 'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js']) {
      try {
        await new Promise((ok, ng) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = ng; document.head.append(s); });
        if (window.Peer) return;
      } catch (e) {}
    }
  },
};

