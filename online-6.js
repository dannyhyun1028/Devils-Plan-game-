(function () {
  let O = {
    room: null,
    you: null,
    pollTimer: null,
    lastVersion: 0,
    tempPlaced: [],
    selectedColor: "C",
    proofPaths: {},
    activeProofColor: null
  };

  function getClientId() {
    let cid = localStorage.getItem("arcade_cid");
    if (!cid) { cid = "u_" + Math.random().toString(36).slice(2, 10); localStorage.setItem("arcade_cid", cid); }
    return cid;
  }
  async function api(method, path, body) {
    const base = window.ARCADE_API_BASE || "";
    if (window.AndroidBridge && !base) {
      alert("먼저 아래 ⚙ 서버 버튼을 눌러 Render 사이트 주소를 입력해 주세요!");
      if (typeof window.AndroidBridge.openServerSettings === "function") {
        window.AndroidBridge.openServerSettings();
      }
      return { ok: false, error: "서버 주소 미설정 (⚙ 서버 버튼에서 입력해 주세요)" };
    }
    const url = base ? (base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "")) : path;
    const opts = { method, headers: { "X-User": getClientId() } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(url, opts);
      return await res.json();
    } catch (e) {
      return { ok: false, error: "서버 연결 실패: " + (e && e.message ? e.message : "네트워크 오류") };
    }
  }

  function myNick() {
    const inp = document.getElementById("mp-nick");
    const v = (inp && inp.value.trim()) || localStorage.getItem("mp_nick") || "도하";
    localStorage.setItem("mp_nick", v);
    return v;
  }

  window.mpCreateRoom = async function (game) {
    alertMsg("⏳ 방 만드는 중... (무료 서버 첫 접속은 20~30초 걸릴 수 있어요)");
    const res = await api("POST", "api/room/create", {
      game,
      name: myNick(),
      max_players: game === "hs" ? 5 : 2
    });
    if (!res.ok) return alertMsg("방 만들기 실패: " + (res.error || ""));
    enterOnlineRoom(res.room, res.you);
  };

  window.mpJoinRoom = async function (codeArg) {
    const inp = document.getElementById("mp-code");
    const code = (codeArg || (inp && inp.value) || "").trim().toUpperCase();
    if (!code) return alertMsg("방 코드를 입력해 주세요.");
    alertMsg("⏳ 방 입장 중...");
    const res = await api("POST", "api/room/join", { code, name: myNick() });
    if (!res.ok) {
      const msg = res.error === "not_found" ? "없는 방 코드입니다." : (res.error === "room_full" ? "방이 가득 찼습니다." : (res.error || "입장할 수 없습니다."));
      return alertMsg(msg);
    }
    enterOnlineRoom(res.room, res.you);
  };

  window.mpLeaveRoom = function () {
    if (O.pollTimer) { clearTimeout(O.pollTimer); clearInterval(O.pollTimer); O.pollTimer = null; }
    O.room = null;
    document.getElementById("online-view").classList.remove("open");
    document.getElementById("hub-wrap").classList.remove("hidden");
    refreshOpenRooms();
  };

  window.refreshOpenRooms = async function () {
    try {
      const res = await api("GET", "api/load");
      if (res.ok) renderOpenRooms(res.rooms || []);
    } catch (e) {}
  };

  window.renderOpenRooms = function (rooms) {
    const el = document.getElementById("mp-rooms-list");
    if (!el) return;
    if (!rooms.length) {
      el.innerHTML = `<div style="font-size:12px;color:var(--muted);text-align:center;padding:6px 0;">열려 있는 대기 방이 없습니다. 방을 만들고 친구에게 코드를 알려주세요!</div>`;
      return;
    }
    const gName = { hs: "🃏 Hit & Stay", hw: "✉️ 히든워드", cl: "🎨 컬러 링크" };
    el.innerHTML = rooms.map(r => `
      <div style="display:flex;justify-content:space-between;align-items:center;background:rgba(255,255,255,0.05);padding:8px 10px;border-radius:10px;font-size:12px;">
        <div>
          <strong style="color:var(--gold);margin-right:6px;">[${r.code}]</strong>
          <span>${gName[r.game] || r.game}</span>
          <span style="color:var(--muted);margin-left:6px;">(${r.players.length}/${r.max_players}명)</span>
        </div>
        <button class="bar-btn" onclick="mpJoinRoom('${r.code}')">${r.status === "waiting" ? "입장" : "진행중"}</button>
      </div>
    `).join("");
  };

  function alertMsg(txt) {
    const el = document.getElementById("mp-msg");
    if (el) { el.textContent = txt; el.style.display = "block"; setTimeout(() => { el.style.display = "none"; }, 2600); }
  }

  function enterOnlineRoom(room, you) {
    O.room = room;
    O.you = you;
    O.lastVersion = room.version;
    O.tempPlaced = [];
    document.getElementById("hub-wrap").classList.add("hidden");
    document.getElementById("online-view").classList.add("open");
    renderOnline();
    if (O.pollTimer) { clearTimeout(O.pollTimer); clearInterval(O.pollTimer); O.pollTimer = null; }
    O.polling = false;
    O.pushing = false;
    schedulePoll();
  }

  function schedulePoll() {
    if (!O.room) return;
    if (O.pollTimer) clearTimeout(O.pollTimer);
    O.pollTimer = setTimeout(pollRoom, 1600);
  }

  async function pollRoom() {
    if (!O.room) return;
    if (O.polling || O.pushing) { schedulePoll(); return; }
    O.polling = true;
    try {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const to = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
      const base = (window.ARCADE_API_BASE || "").replace(/\/+$/, "");
      const url = (base ? base + "/" : "") + `api/room/${O.room.code}`;
      const r = await fetch(url, { headers: { "X-User": O.you }, signal: ctrl ? ctrl.signal : undefined });
      if (to) clearTimeout(to);
      const res = await r.json();
      if (!res.ok && res.error === "not_found") {
        mpLeaveRoom();
        alertMsg("10분 동안 진행이 없어 방이 자동으로 닫혔어요.");
        return;
      }
      if (res.ok && res.room && res.room.version !== O.lastVersion) {
        O.room = res.room;
        O.you = res.you;
        O.lastVersion = res.room.version;
        renderOnline();
      }
    } catch (e) {
    } finally {
      O.polling = false;
      schedulePoll();
    }
  }

  async function pushState(state, status) {
    if (O.pushing) return;
    O.pushing = true;
    try {
      const res = await api("POST", `api/room/${O.room.code}/update`, { state, status: status || O.room.status });
      if (res.ok) {
        O.room = res.room;
        O.lastVersion = res.room.version;
        renderOnline();
      } else {
        alertMsg(res.message || "서버 반영에 실패했어요. 다시 시도해 주세요.");
      }
    } finally {
      O.pushing = false;
    }
  }

  // --- Start Online Games ---
  window.mpStartGame = function () {
    const r = O.room;
    if (!r || r.players.length < 2) return alertMsg("최소 2명이 모여야 시작할 수 있어요!");
    if (r.game === "hs") {
      const st = initOnlineHS(r.players);
      pushState(st, "playing");
    } else if (r.game === "hw") {
      const st = initOnlineHW(r.players);
      pushState(st, "playing");
    } else if (r.game === "cl") {
      const st = initOnlineCL(r.players);
      pushState(st, "playing");
    } else if (r.game === "ip") {
      const st = initOnlineIP(r.players);
      pushState(st, "playing");
    }
  };

  // ================= 1. HIT & STAY ONLINE =================
  const HS_DECK_SPEC = [
    { v: 7, c: 1 }, { v: 6, c: 2 }, { v: 5, c: 3 }, { v: 4, c: 4 },
    { v: 3, c: 5 }, { v: 2, c: 6 }, { v: 1, c: 7 }, { v: -1, c: 7 }
  ];

  function buildHsDeck() {
    const d = [];
    for (const it of HS_DECK_SPEC) for (let i = 0; i < it.c; i++) d.push(it.v);
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  // --- Online Sound Effects (matches offline Hit & Stay) ---
  let _onAudioCtx = null;
  function getOnAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!_onAudioCtx) _onAudioCtx = new Ctx();
    if (_onAudioCtx.state === "suspended") _onAudioCtx.resume().catch(() => {});
    return _onAudioCtx;
  }
  function onPlayCard() {
    try {
      const ctx = getOnAudio(); if (!ctx) return;
      const now = ctx.currentTime;
      const dur = 0.08;
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const flt = ctx.createBiquadFilter(); flt.type = "bandpass"; flt.frequency.value = 1800; flt.Q.value = 1.2;
      const g = ctx.createGain(); g.gain.setValueAtTime(0.18, now); g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(flt); flt.connect(g); g.connect(ctx.destination);
      src.start(now); src.stop(now + dur);
    } catch (e) {}
  }
  function onPlayChip(count = 1) {
    try {
      const ctx = getOnAudio(); if (!ctx) return;
      for (let k = 0; k < count; k++) {
        const t = ctx.currentTime + k * 0.055;
        const dur = 0.03;
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
        const src = ctx.createBufferSource(); src.buffer = buf;
        const flt = ctx.createBiquadFilter(); flt.type = "bandpass"; flt.frequency.value = 3400; flt.Q.value = 2.0;
        const ng = ctx.createGain(); ng.gain.setValueAtTime(0.22, t); ng.gain.exponentialRampToValueAtTime(0.001, t + dur);
        src.connect(flt); flt.connect(ng); ng.connect(ctx.destination);
        src.start(t); src.stop(t + dur);
        [1950, 3150].forEach((freq, idx) => {
          const osc = ctx.createOscillator(); const g = ctx.createGain();
          osc.type = "triangle"; osc.frequency.setValueAtTime(freq, t);
          g.gain.setValueAtTime(idx === 0 ? 0.16 : 0.1, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
          osc.connect(g); g.connect(ctx.destination);
          osc.start(t); osc.stop(t + 0.1);
        });
      }
    } catch (e) {}
  }
  function onPlayAllIn() {
    onPlayChip(4);
    try {
      const ctx = getOnAudio(); if (!ctx) return;
      const now = ctx.currentTime;
      [110, 164.81, 220].forEach(freq => {
        const osc = ctx.createOscillator(); const g = ctx.createGain();
        osc.type = "sawtooth"; osc.frequency.setValueAtTime(freq, now);
        g.gain.setValueAtTime(0.06, now); g.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.45);
      });
    } catch (e) {}
  }
  function onPlayBigRaise() {
    onPlayChip(4);
    try {
      const ctx = getOnAudio(); if (!ctx) return;
      const now = ctx.currentTime;
      [261.63, 329.63, 392.0, 493.88, 587.33].forEach((freq, idx) => {
        const osc = ctx.createOscillator(); const g = ctx.createGain();
        osc.type = idx < 2 ? "triangle" : "sine";
        const s = now + idx * 0.055;
        osc.frequency.setValueAtTime(freq, s);
        g.gain.setValueAtTime(0.085, s); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.45);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(s); osc.stop(s + 0.48);
      });
    } catch (e) {}
  }
  let _onRaiseTimer = null;
  function showOnRaiseBanner(name, by, total, isAllIn = false) {
    let el = document.getElementById("on-raise-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "on-raise-banner";
      document.body.appendChild(el);
    }
    el.style.cssText = isAllIn
      ? "position:fixed;top:18%;left:50%;transform:translate(-50%,0) scale(1);z-index:9998;pointer-events:none;opacity:1;background:linear-gradient(135deg,rgba(127,29,29,0.97),rgba(24,10,14,0.98));border:2px solid #f87171;border-radius:16px;padding:13px 24px;text-align:center;box-shadow:0 14px 36px rgba(220,38,38,0.48),0 0 28px rgba(229,184,75,0.35);transition:opacity 0.18s ease,transform 0.22s ease;min-width:220px;"
      : "position:fixed;top:18%;left:50%;transform:translate(-50%,0) scale(1);z-index:9998;pointer-events:none;opacity:1;background:linear-gradient(135deg,rgba(24,34,48,0.96),rgba(14,24,21,0.96));border:1.5px solid #e5b84b;border-radius:16px;padding:12px 22px;text-align:center;box-shadow:0 10px 28px rgba(0,0,0,0.55),0 0 18px rgba(229,184,75,0.28);transition:opacity 0.18s ease,transform 0.22s ease;min-width:210px;";
    el.innerHTML = isAllIn
      ? `<div style="font-size:10px;font-weight:800;letter-spacing:0.16em;color:#fca5a5;margin-bottom:2px;">🔥 ALL-IN</div><div style="font-size:24px;font-weight:900;color:#fff;line-height:1.1;">전부 올인! (+${by}칩)</div><div style="font-size:12px;color:#fecaca;margin-top:3px;">${name} · 총 ${total}칩 승부</div>`
      : `<div style="font-size:10px;font-weight:800;letter-spacing:0.14em;color:#e5b84b;margin-bottom:2px;">✨ BIG RAISE</div><div style="font-size:24px;font-weight:900;color:#fff;line-height:1.1;">+${by}칩 레이즈</div><div style="font-size:12px;color:#cbd5e1;margin-top:3px;">${name} · 총 ${total}칩</div>`;
    if (_onRaiseTimer) clearTimeout(_onRaiseTimer);
    _onRaiseTimer = setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translate(-50%,-12px) scale(0.92)";
    }, isAllIn ? 1200 : 1000);
  }

  function initOnlineHS(roomPlayers) {
    const players = roomPlayers.map((p, idx) => ({
      id: p.id, name: p.name, idx, chips: 30, out: false, hand: [], folded: false, stayed: false, roundBet: 0, status: ""
    }));
    const st = { round: 0, firstIdx: 0, players, deck: [], limit: 8, pot: 0, roundCap: 30, phase: "reveal", turnIdx: 0, currentBet: 0, acted: [], allInActive: false, winners: [], reason: "", roundHistory: [], log: "" };
    return startHsRound(st);
  }

  function hsNextActiveIdx(st, fromIdx, needChips = false) {
    for (let s = 1; s <= st.players.length; s++) {
      const idx = (fromIdx + s) % st.players.length;
      const c = st.players[idx];
      if (!c.out && !c.folded && (!needChips || c.chips > 0)) return idx;
    }
    return -1;
  }

  function startHsRound(st) {
    const alive = st.players.filter(p => !p.out);
    if (alive.length <= 1) { st.phase = "gameover"; return st; }
    st.round += 1;
    if (st.round > 1) {
      for (let s = 1; s <= st.players.length; s++) {
        const c = (st.firstIdx + s) % st.players.length;
        if (!st.players[c].out) { st.firstIdx = c; break; }
      }
    }
    const sortedChips = alive.map(p => p.chips).sort((a, b) => a - b);
    const minC = sortedChips[0];
    const baseAnte = st.round <= 16 ? 1 + Math.floor((st.round - 1) / 2) : 8 + Math.floor((st.round - 15) / 2) * 5;
    const ante = Math.min(baseAnte, minC);
    const capChips = (sortedChips.length >= 2 && minC <= baseAnte) ? sortedChips[1] : minC;
    st.roundCap = Math.max(ante, capChips);
    st.pot = 0;
    st.allInActive = false;
    st.currentBet = ante;
    st.deck = buildHsDeck();
    st.limit = Math.floor(Math.random() * 8) + 5;
    st.phase = "reveal";
    st.acted = [];
    st.winners = [];
    st.reason = "";
    st.nextAt = null;
    st.raiseEvent = null;
    for (const p of st.players) {
      p.hand = []; p.folded = p.out; p.stayed = false; p.roundBet = 0; p.status = p.out ? "탈락" : "";
      if (!p.out) {
        p.chips -= ante; p.roundBet = ante; st.pot += ante;
        for (let k = 0; k < 3; k++) p.hand.push({ v: st.deck.pop(), pub: false });
      }
    }
    st.log = `R${st.round} 시작 · 한계 숫자 [${st.limit}] · 기본 베팅 ${ante}칩 (상한 ${st.roundCap}칩)`;
    return st;
  }

  function beginHsBetting(st, roundNum) {
    const rem = st.players.filter(x => !x.out && !x.folded);
    if (rem.length <= 1) { resolveHsOnline(st); return; }
    const withChips = rem.filter(x => x.chips > 0);
    if (st.currentBet >= st.roundCap || (withChips.length <= 1 && withChips.every(x => x.roundBet >= st.currentBet))) {
      st.log = `${roundNum}차 베팅 생략 (상한 ${st.roundCap}칩 도달)`;
      if (roundNum === 1) beginHsHitStay(st);
      else resolveHsOnline(st);
      return;
    }
    st.phase = roundNum === 1 ? "bet1" : "bet2";
    st.acted = [];
    const first = st.players[st.firstIdx];
    st.turnIdx = (!first.out && !first.folded && first.chips > 0) ? st.firstIdx : hsNextActiveIdx(st, st.firstIdx, true);
    if (st.turnIdx < 0) {
      if (roundNum === 1) beginHsHitStay(st);
      else resolveHsOnline(st);
    }
  }

  function beginHsHitStay(st) {
    const rem = st.players.filter(x => !x.out && !x.folded);
    if (rem.length <= 1) { resolveHsOnline(st); return; }
    st.phase = "hit_stay";
    for (const p of rem) { p.stayed = false; p.status = ""; }
    const first = st.players[st.firstIdx];
    st.turnIdx = (!first.out && !first.folded) ? st.firstIdx : hsNextActiveIdx(st, st.firstIdx, false);
  }

  window.hsPickReveal = function (cardIdx) {
    const st = structuredClone(O.room.state);
    if (st.phase !== "reveal") return;
    const me = st.players.find(p => p.id === O.you);
    if (!me || me.out || me.hand.some(c => c.pub)) return;
    onPlayCard();
    me.hand[cardIdx].pub = true;
    me.status = "공개 완료";
    const allRevealed = st.players.filter(p => !p.out).every(p => p.hand.some(c => c.pub));
    if (allRevealed) {
      beginHsBetting(st, 1);
    }
    pushState(st);
  };

  window.hsBet = function (action, raiseBy = 1) {
    const st = structuredClone(O.room.state);
    const p = st.players[st.turnIdx];
    if (!p || p.id !== O.you) return;
    if (action === "fold") {
      p.folded = true; p.status = "포기";
      st.log = `${p.name}: 포기`;
    } else if (action === "call") {
      onPlayChip(1);
      const need = Math.min(st.currentBet - p.roundBet, p.chips);
      p.chips -= need; p.roundBet += need; st.pot += need;
      p.status = need === 0 ? "체크" : `콜(${p.roundBet})`;
      st.log = `${p.name}: ${need === 0 ? "체크" : `콜 (${need}칩 추가)`}`;
      if (!st.acted.includes(p.id)) st.acted.push(p.id);
    } else if (action === "raise") {
      const target = Math.min(st.currentBet + raiseBy, st.roundCap);
      const need = Math.min(target - p.roundBet, p.chips);
      const isAllIn = (target === st.roundCap || need === p.chips) && raiseBy > 0;
      const raisedBy = Math.max(0, p.roundBet + need - st.currentBet);
      if (isAllIn) { st.allInActive = true; onPlayAllIn(); }
      else if (raisedBy >= 5) { onPlayBigRaise(); }
      else { onPlayChip(2); }
      p.chips -= need; p.roundBet += need; st.pot += need;
      if (p.roundBet > st.currentBet) {
        st.currentBet = p.roundBet;
        st.acted = [p.id];
        p.status = isAllIn ? `🔥 올인(${p.roundBet})` : (raisedBy >= 5 ? `✨ 레이즈(${p.roundBet})` : `레이즈(${p.roundBet})`);
        st.log = `${p.name}: ${isAllIn ? `🔥 ${p.roundBet}칩 올인!!` : (raisedBy >= 5 ? `✨ +${raisedBy}칩 빅 레이즈 (${p.roundBet}칩)` : `${p.roundBet}칩으로 레이즈!`)}`;
        if (isAllIn || raisedBy >= 5) st.raiseEvent = { id: Date.now(), name: p.name, by: raisedBy, total: p.roundBet, allIn: isAllIn };
      } else {
        p.status = `콜(${p.roundBet})`;
        if (!st.acted.includes(p.id)) st.acted.push(p.id);
      }
    }
    const rem = st.players.filter(x => !x.out && !x.folded);
    if (rem.length <= 1) { resolveHsOnline(st); pushState(st); return; }
    const allMatched = rem.every(x => x.chips === 0 || (st.acted.includes(x.id) && x.roundBet === st.currentBet));
    if (allMatched) {
      if (st.phase === "bet1") beginHsHitStay(st);
      else resolveHsOnline(st);
    } else {
      let nextIdx = -1;
      for (let s = 1; s <= st.players.length; s++) {
        const idx = (st.turnIdx + s) % st.players.length;
        const c = st.players[idx];
        if (!c.out && !c.folded && c.chips > 0 && (!st.acted.includes(c.id) || c.roundBet < st.currentBet)) { nextIdx = idx; break; }
      }
      if (nextIdx >= 0) st.turnIdx = nextIdx;
      else if (st.phase === "bet1") beginHsHitStay(st);
      else resolveHsOnline(st);
    }
    pushState(st);
  };

  window.hsHitStay = function (choice) {
    const st = structuredClone(O.room.state);
    const p = st.players[st.turnIdx];
    if (!p || p.id !== O.you) return;
    if (choice === "hit" && st.deck.length) {
      onPlayCard();
      const card = st.deck.pop();
      p.hand.push({ v: card, pub: true });
      p.status = `HIT(+${card})`;
      st.log = `${p.name}: HIT → [${card}] 공개!`;
    } else {
      p.stayed = true; p.status = "STAY";
      st.log = `${p.name}: STAY`;
    }
    const rem = st.players.filter(x => !x.out && !x.folded);
    if (rem.every(x => x.stayed) || !st.deck.length) {
      beginHsBetting(st, 2);
    } else {
      for (let s = 1; s <= st.players.length; s++) {
        const idx = (st.turnIdx + s) % st.players.length;
        const c = st.players[idx];
        if (!c.out && !c.folded && !c.stayed) { st.turnIdx = idx; break; }
      }
    }
    pushState(st);
  };

  function resolveHsOnline(st) {
    st.phase = "showdown";
    const rem = st.players.filter(x => !x.out && !x.folded);
    for (const p of rem) for (const c of p.hand) c.pub = true;
    const sum = h => h.reduce((a, b) => a + b.v, 0);
    let winners = [];
    let reason = "";
    if (rem.length === 1) {
      winners = [rem[0]];
      reason = "다른 플레이어가 모두 포기해서 단독 생존했습니다.";
    } else {
      const valid = rem.filter(p => sum(p.hand) <= st.limit);
      if (valid.length) {
        const mx = Math.max(...valid.map(p => sum(p.hand)));
        const sb = valid.filter(p => sum(p.hand) === mx);
        const ml = Math.max(...sb.map(p => p.hand.length));
        winners = sb.filter(p => p.hand.length === ml);
        if (sb.length > 1 && winners.length === 1) {
          reason = `합계 ${mx}(한계 ${st.limit})으로 동점이었지만 카드 수(${winners[0].hand.length}장)가 가장 많아 승리했습니다.`;
        } else if (winners.length > 1) {
          reason = `합계(${mx})와 카드 수까지 같아 동점자끼리 팟을 나눴습니다.`;
        } else {
          reason = `한계 숫자(${st.limit})를 넘지 않으면서 합계 ${mx}으로 가장 가까워 승리했습니다.`;
        }
      } else {
        winners = [...rem];
        reason = `남은 플레이어 모두 한계 숫자(${st.limit})를 넘어 무승부로 팟을 나눴습니다.`;
      }
    }
    const ordered = [];
    for (let s = 0; s < st.players.length; s++) {
      const idx = (st.firstIdx + s) % st.players.length;
      if (winners.some(w => w.id === st.players[idx].id)) ordered.push(st.players[idx]);
    }
    const share = Math.floor(st.pot / ordered.length);
    let extra = st.pot % ordered.length;
    for (const w of ordered) { w.chips += share + (extra > 0 ? 1 : 0); if (extra > 0) extra--; }
    st.winners = ordered.map(w => w.id);
    st.reason = reason;
    st.log = `🏆 승자: ${ordered.map(w => w.name).join(", ")} (팟 ${st.pot}칩)`;
    for (const p of st.players) if (!p.out && p.chips <= 0) { p.out = true; p.status = "탈락"; }
    if (!st.roundHistory) st.roundHistory = [];
    st.roundHistory.push({
      round: st.round, limit: st.limit, pot: st.pot,
      winners: ordered.map(w => w.name), reason,
      standings: st.players.map(p => ({ name: p.name, chips: p.chips, out: p.out }))
    });
    if (st.players.filter(p => !p.out).length <= 1) {
      st.phase = "gameover";
    } else {
      st.nextAt = Date.now() + 10000;
    }
  }

  window.hsNextRound = function () {
    const st = structuredClone(O.room.state);
    startHsRound(st);
    pushState(st);
  };

  // ================= 2. HIDDEN WORD ONLINE =================
  function initOnlineHW(roomPlayers) {
    return {
      round: 1,
      setterIdx: 0,
      stage: "set_word", // set_word | set_hints | guess | round_result | gameover
      players: roomPlayers.map(p => ({ id: p.id, name: p.name, score: 0 })),
      targetWord: "",
      hints: [],
      wrongGuesses: [],
      subRound: 1,
      log: "1라운드 시작! 출제자가 숨길 단어를 정합니다."
    };
  }

  window.hwSetWord = function () {
    const w = (document.getElementById("hw-on-word")?.value || "").trim();
    if (!w) return;
    const st = structuredClone(O.room.state);
    st.targetWord = w;
    st.hints = [];
    st.wrongGuesses = [];
    st.subRound = 1;
    st.stage = "set_hints";
    st.log = `${st.players[st.setterIdx].name}님이 히든워드를 정했습니다!`;
    pushState(st);
  };

  window.hwAddHint = function () {
    const w = (document.getElementById("hw-on-hint")?.value || "").trim();
    const sim = parseFloat(document.getElementById("hw-on-sim")?.value || "85");
    if (!w) return;
    const st = structuredClone(O.room.state);
    if (w === st.targetWord) return alertMsg("정답 자체는 힌트로 낼 수 없어요!");
    st.hints.push({ word: w, sim });
    if (sim >= 95 || st.hints.length >= st.subRound * 5) {
      st.stage = "guess";
      st.log = `${st.subRound}차 힌트 종료! 맞히는 쪽이 정답을 입력합니다.`;
    }
    pushState(st);
  };

  window.hwGuessWord = function () {
    const g = (document.getElementById("hw-on-guess")?.value || "").trim();
    if (!g) return;
    const st = structuredClone(O.room.state);
    const setter = st.players[st.setterIdx];
    const guesser = st.players[1 - st.setterIdx];
    const mult = st.round === 2 ? 2 : 1;
    if (g === st.targetWord) {
      const pts = (st.subRound === 1 ? 6 : (st.subRound === 2 ? 3 : 1)) * mult;
      guesser.score += pts;
      st.log = `🎯 ${guesser.name}님 정답('${st.targetWord}')! +${pts}점`;
      st.stage = "round_result";
      st.nextAt = Date.now() + 10000;
    } else {
      const pts = st.subRound * mult;
      setter.score += pts;
      st.wrongGuesses.push({ word: g });
      if (st.subRound < 3) {
        st.subRound += 1;
        st.stage = "set_hints";
        st.log = `❌ 오답('${g}')! ${setter.name} +${pts}점 · ${st.subRound}차 힌트로!`;
      } else {
        st.log = `🛡️ 3차 방어 성공! 정답은 '${st.targetWord}' (${setter.name} +${pts}점)`;
        st.stage = "round_result";
        st.nextAt = Date.now() + 10000;
      }
    }
    pushState(st);
  };

  window.hwNextTurn = function () {
    const st = structuredClone(O.room.state);
    if (st.setterIdx === 0) {
      st.setterIdx = 1;
      st.stage = "set_word";
    } else if (st.round === 1) {
      st.round = 2;
      st.setterIdx = 1;
      st.stage = "set_word";
    } else {
      st.stage = "gameover";
    }
    pushState(st);
  };

  // ================= 3. COLOR LINK ONLINE =================
  const CL_COLS = ["#f87171","#fb923c","#facc15","#a3e635","#34d399","#2dd4bf","#38bdf8","#60a5fa","#818cf8","#c084fc","#f472b6","#fb7185","#e2e8f0","#d97706"];
  const CL_IDS = "ABCDEFGHIJKLMN".split("");

  function initOnlineCL(roomPlayers) {
    const grid = Array.from({ length: 7 }, () => Array(7).fill(null));
    const pool = {};
    for (const id of CL_IDS) pool[id] = 2;
    return {
      round: 1,
      players: roomPlayers.map(p => ({ id: p.id, name: p.name, score: 0 })),
      turnIdx: 0,
      firstMove: true,
      grid,
      pool,
      mode: "place", // place | prove | gameover
      proofPaths: {},
      log: "1라운드 시작! 선공은 말 1개를 놓으세요."
    };
  }

  window.clTapCell = function (r, c) {
    const st = O.room.state;
    if (st.mode === "place") {
      if (st.players[st.turnIdx].id !== O.you) return;
      if (st.grid[r][c] !== null) return;
      const need = st.firstMove ? 1 : 2;
      const col = O.selectedColor;
      if (!col || st.pool[col] <= 0) return;
      if (O.tempPlaced.some(p => p.color === col)) return;
      O.tempPlaced.push({ r, c, color: col });
      if (O.tempPlaced.length >= need) {
        const nextSt = structuredClone(st);
        for (const tp of O.tempPlaced) {
          nextSt.grid[tp.r][tp.c] = tp.color;
          nextSt.pool[tp.color] -= 1;
        }
        O.tempPlaced = [];
        nextSt.firstMove = false;
        nextSt.turnIdx = 1 - nextSt.turnIdx;
        nextSt.log = `${nextSt.players[nextSt.turnIdx].name}님 차례입니다.`;
        pushState(nextSt);
      } else {
        const nextC = CL_IDS.find(id => st.pool[id] > 0 && !O.tempPlaced.some(p => p.color === id));
        if (nextC) O.selectedColor = nextC;
        renderOnline();
      }
    } else if (st.mode === "prove") {
      if (st.players[1 - st.turnIdx].id !== O.you) return; // last placer proves
      const col = O.activeProofColor;
      if (!col) return;
      if (!O.proofPaths[col]) {
        // Find start
        for (let rr = 0; rr < 7; rr++) for (let cc = 0; cc < 7; cc++) if (st.grid[rr][cc] === col && !O.proofPaths[col]) O.proofPaths[col] = [{ r: rr, c: cc }];
      }
      const path = O.proofPaths[col] || [];
      const last = path[path.length - 1];
      if (!last) return;
      if (path.length > 1 && last.r === r && last.c === c) { path.pop(); renderOnline(); return; }
      if (Math.abs(last.r - r) + Math.abs(last.c - c) !== 1) return;
      const cv = st.grid[r][c];
      if (cv !== null && cv !== col) return;
      if (path.some(p => p.r === r && p.c === c)) return;
      path.push({ r, c });
      renderOnline();
    }
  };

  window.clDeclareImpossible = function () {
    const st = structuredClone(O.room.state);
    if (st.players[st.turnIdx].id !== O.you || st.firstMove) return;
    st.mode = "prove";
    st.log = `🚨 ${st.players[st.turnIdx].name}님 불가능 선언! 직전 플레이어가 모든 색을 6칸 이상 이어야 합니다.`;
    O.proofPaths = {};
    pushState(st);
  };

  window.clSubmitProof = function (giveUp) {
    const st = structuredClone(O.room.state);
    const declarer = st.players[st.turnIdx];
    const prover = st.players[1 - st.turnIdx];
    if (giveUp) {
      declarer.score += 1;
      st.log = `🚨 증명 포기! ${declarer.name}님 +1점`;
    } else {
      // Verify all board colors have length >= 6
      const cmap = {};
      for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
        const v = st.grid[r][c];
        if (v) { if (!cmap[v]) cmap[v] = []; cmap[v].push({ r, c }); }
      }
      for (const [col, pts] of Object.entries(cmap)) {
        const path = O.proofPaths[col] || [];
        if (path.length < 6) return alertMsg(`${col} 색 선이 6칸 미만입니다.`);
        const end = path[path.length - 1];
        if (pts.length === 2 && !(end.r === pts[1].r && end.c === pts[1].c)) return alertMsg(`${col} 색 두 말이 이어지지 않았습니다.`);
      }
      prover.score += 1;
      st.log = `✅ 증명 성공! ${prover.name}님 +1점`;
    }
    if (declarer.score >= 3 || prover.score >= 3) {
      st.mode = "gameover";
    } else {
      st.round += 1;
      st.grid = Array.from({ length: 7 }, () => Array(7).fill(null));
      for (const id of CL_IDS) st.pool[id] = 2;
      st.firstMove = true;
      st.mode = "place";
      O.proofPaths = {};
    }
    pushState(st);
  };

  // ================= RENDER ONLINE =================
  function renderOnline() {
    const r = O.room;
    const body = document.getElementById("online-body");
    if (!r || !body) return;

    document.getElementById("on-room-code").textContent = `방 코드: ${r.code}`;
    renderOnlineChat();

    if (r.status === "waiting") {
      const isHost = r.host_id === O.you;
      body.innerHTML = `
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:18px;text-align:center;display:flex;flex-direction:column;gap:12px;">
          <div style="font-size:13px;color:var(--muted);">친구에게 방 코드를 알려주세요!</div>
          <div style="font-family:var(--font-num);font-size:40px;font-weight:800;color:var(--gold);letter-spacing:0.12em;">${r.code}</div>
          <div style="display:flex;flex-direction:column;gap:6px;text-align:left;background:rgba(255,255,255,0.04);padding:10px;border-radius:12px;">
            <div style="font-size:12px;font-weight:700;color:var(--sky);">참가자 (${r.players.length}/${r.max_players}명)</div>
            ${r.players.map((p, i) => `<div style="font-size:13px;">${i === 0 ? "👑 " : "👤 "}${p.name} ${p.id === O.you ? "(나)" : ""}</div>`).join("")}
          </div>
          ${isHost
            ? `<button class="btn" style="background:var(--gold);color:#111;padding:12px;border-radius:12px;font-weight:800;border:none;cursor:pointer;" onclick="mpStartGame()">게임 시작하기</button>`
            : `<div style="font-size:12px;color:var(--muted);">방장이 게임을 시작할 때까지 기다리는 중...</div>`}
        </div>
      `;
      return;
    }

    const st = r.state;
    if (r.game === "hs") renderHsOnline(st, body);
    else if (r.game === "hw") renderHwOnline(st, body);
    else if (r.game === "cl") renderClOnline(st, body);
    else if (r.game === "ip") renderIpOnline(st, body);
  }

  // ================= 4. INDIAN POKER ONLINE =================
  function buildIpDeck() {
    const d = [];
    for (let v = 1; v <= 10; v++) { d.push(v); d.push(v); }
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }

  function initOnlineIP(roomPlayers) {
    const players = roomPlayers.slice(0, 2).map((p, idx) => ({
      id: p.id, name: p.name, idx, chips: 30, card: 1, bet: 0, status: ""
    }));
    const st = {
      round: 0, firstIdx: 0, turnIdx: 0, phase: "bet",
      deck: buildIpDeck(), pot: 0, carryPot: 0, currentBet: 1, roundCap: 30,
      acted: [], players, winners: [], reason: "", raiseEvent: null, log: ""
    };
    return startIpRound(st);
  }

  function startIpRound(st) {
    if (st.players.some(p => p.chips <= 0)) { st.phase = "gameover"; return st; }
    st.round += 1;
    if (st.round > 1) st.firstIdx = 1 - st.firstIdx;
    if (!st.deck || st.deck.length < 2) st.deck = buildIpDeck();
    const ante = 1;
    st.roundCap = Math.min(st.players[0].chips, st.players[1].chips);
    st.pot = st.carryPot || 0;
    st.carryPot = 0;
    for (const p of st.players) {
      p.chips -= ante; p.bet = ante; st.pot += ante;
      p.card = st.deck.pop(); p.status = "기본 베팅 1";
    }
    st.currentBet = ante;
    st.acted = [];
    st.winners = [];
    st.reason = "";
    st.raiseEvent = null;
    st.nextAt = null;
    st.phase = "bet";
    st.turnIdx = st.firstIdx;
    st.log = `R${st.round} 시작 · 팟 ${st.pot}칩 (상한 ${st.roundCap}칩)`;
    if (st.players.some(p => p.chips === 0)) resolveIpOnline(st, -1, false, 0);
    return st;
  }

  window.ipBet = function (action, raiseBy = 0) {
    const st = structuredClone(O.room.state);
    if (st.phase !== "bet") return;
    const p = st.players[st.turnIdx];
    const oppIdx = 1 - st.turnIdx;
    if (!p || p.id !== O.you) return;

    if (action === "fold") {
      p.status = "포기";
      let penalty = 0;
      if (p.card === 10) {
        penalty = Math.min(10, p.chips);
        p.chips -= penalty;
        st.pot += penalty;
      }
      resolveIpOnline(st, oppIdx, true, penalty);
      pushState(st);
      return;
    }

    if (action === "call") {
      onPlayChip(1);
      const need = Math.min(st.currentBet - p.bet, p.chips);
      p.chips -= need; p.bet += need; st.pot += need;
      p.status = need === 0 ? "체크" : `콜(${p.bet})`;
      st.log = `${p.name}: ${need === 0 ? "체크" : `콜 (+${need}칩)`}`;
      if (!st.acted.includes(p.id)) st.acted.push(p.id);
    } else if (action === "raise") {
      const target = Math.min(st.currentBet + raiseBy, st.roundCap);
      const need = Math.min(target - p.bet, p.chips);
      const isAllIn = (target === st.roundCap || need === p.chips) && raiseBy > 0;
      const raisedBy = Math.max(0, p.bet + need - st.currentBet);
      if (isAllIn) onPlayAllIn();
      else if (raisedBy >= 5) onPlayBigRaise();
      else onPlayChip(2);

      p.chips -= need; p.bet += need; st.pot += need;
      if (p.bet > st.currentBet) {
        st.currentBet = p.bet;
        st.acted = [p.id];
        p.status = isAllIn ? `🔥 올인(${p.bet})` : (raisedBy >= 5 ? `✨ 레이즈(${p.bet})` : `레이즈(${p.bet})`);
        st.log = `${p.name}: ${isAllIn ? `🔥 ${p.bet}칩 올인!!` : (raisedBy >= 5 ? `✨ +${raisedBy}칩 빅 레이즈 (${p.bet}칩)` : `${p.bet}칩으로 레이즈!`)}`;
        if (isAllIn || raisedBy >= 5) st.raiseEvent = { id: Date.now(), name: p.name, by: raisedBy, total: p.bet, allIn: isAllIn };
      } else {
        p.status = `콜(${p.bet})`;
        if (!st.acted.includes(p.id)) st.acted.push(p.id);
      }
    }

    const bothMatched = st.players.every(x => x.chips === 0 || (st.acted.includes(x.id) && x.bet === st.currentBet));
    if (bothMatched) {
      resolveIpOnline(st, -1, false, 0);
    } else {
      st.turnIdx = oppIdx;
    }
    pushState(st);
  };

  function resolveIpOnline(st, forcedWinIdx, byFold, penalty) {
    st.phase = "showdown";
    const [p0, p1] = st.players;
    if (byFold && forcedWinIdx >= 0) {
      const w = st.players[forcedWinIdx];
      w.chips += st.pot;
      st.winners = [w.id];
      st.reason = `상대 포기로 ${w.name}님 승리!` + (penalty ? ` (10카드 포기 패널티 +${penalty}칩 포함)` : "");
      st.log = `🏆 ${w.name} 승리! (+${st.pot}칩)`;
    } else if (p0.card === p1.card) {
      st.carryPot = st.pot;
      st.winners = [];
      st.reason = `두 카드가 [${p0.card}]로 같아 무승부! 팟 ${st.pot}칩이 다음 라운드로 이월됩니다.`;
      st.log = `🤝 무승부! 팟 ${st.pot}칩 이월`;
    } else {
      const w = p0.card > p1.card ? p0 : p1;
      w.chips += st.pot;
      st.winners = [w.id];
      st.reason = `${p0.name}[${p0.card}] vs ${p1.name}[${p1.card}] → ${w.name}님 승리!`;
      st.log = `🏆 ${w.name} 승리! (+${st.pot}칩)`;
    }
    if (st.players.some(p => p.chips <= 0)) {
      st.phase = "gameover";
    } else {
      st.nextAt = Date.now() + 10000;
    }
  }

  window.ipNextRound = function () {
    const st = structuredClone(O.room.state);
    startIpRound(st);
    pushState(st);
  };

  function renderIpOnline(st, body) {
    const me = st.players.find(p => p.id === O.you) || st.players[0];
    const opp = st.players.find(p => p.id !== O.you) || st.players[1];
    const curr = st.players[st.turnIdx];
    const myTurn = curr && curr.id === O.you;
    const allInAmt = me ? Math.min(st.roundCap - st.currentBet, Math.max(0, me.chips - (st.currentBet - me.bet))) : 0;

    if (st.raiseEvent && st.raiseEvent.id !== O.lastRaiseEvId) {
      O.lastRaiseEvId = st.raiseEvent.id;
      if (st.raiseEvent.allIn) onPlayAllIn();
      else onPlayBigRaise();
      showOnRaiseBanner(st.raiseEvent.name, st.raiseEvent.by, st.raiseEvent.total, st.raiseEvent.allIn);
    }

    const showMine = st.phase === "showdown" || st.phase === "gameover";
    body.innerHTML = `
      <div style="background:linear-gradient(135deg,rgba(225,29,72,0.22),rgba(17,24,39,0.95));border:1.5px solid var(--gold);border-radius:14px;padding:12px;display:flex;justify-content:space-between;align-items:center;">
        <div><div style="font-size:11px;color:var(--muted);">ROUND ${st.round}</div><div style="font-size:22px;font-weight:900;color:var(--gold);">🪙 POT ${st.pot}칩</div></div>
        <div style="text-align:right;font-size:11px;color:var(--muted);">상한 ${st.roundCap}칩<br/>현재 콜 ${st.currentBet}칩</div>
      </div>
      <div style="font-size:12px;color:var(--gold);font-weight:700;">${st.log}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div style="background:var(--surface);border:1.5px solid ${st.phase==='bet'&&curr.id===opp.id?'var(--gold)':'var(--border-soft)'};border-radius:16px;padding:12px;text-align:center;">
          <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:8px;"><span>${opp.name}</span><span style="color:var(--gold);">${opp.chips}칩</span></div>
          <div style="width:72px;height:98px;margin:0 auto 8px;border-radius:12px;background:#f8f5ee;color:${opp.card===10?'#991b1b':'#111'};border:2px solid var(--gold);display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:900;">${opp.card}</div>
          <div style="font-size:11px;color:var(--muted);">${opp.status}</div>
        </div>
        <div style="background:var(--surface);border:1.5px solid ${st.phase==='bet'&&curr.id===me.id?'var(--gold)':'rgba(60,208,139,0.5)'};border-radius:16px;padding:12px;text-align:center;">
          <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;margin-bottom:8px;"><span>${me.name} (나)</span><span style="color:var(--gold);">${me.chips}칩</span></div>
          <div style="width:72px;height:98px;margin:0 auto 8px;border-radius:12px;background:${showMine?'#f8f5ee':'#2b1420'};color:${showMine?(me.card===10?'#991b1b':'#111'):'var(--gold)'};border:2px solid var(--gold);display:flex;align-items:center;justify-content:center;font-size:40px;font-weight:900;">${showMine ? me.card : "?"}</div>
          <div style="font-size:11px;color:var(--muted);">${me.status}</div>
        </div>
      </div>
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;">
        ${st.phase === "showdown" ? (() => {
          const isHost = O.room.host_id === O.you;
          const sec = Math.max(0, Math.ceil(((st.nextAt || Date.now() + 10000) - Date.now()) / 1000));
          return `
            <div style="font-size:12px;color:#e2e8f0;margin-bottom:10px;background:rgba(255,255,255,0.04);padding:8px 10px;border-radius:8px;">💡 ${st.reason}</div>
            ${isHost
              ? `<button class="bar-btn" style="width:100%;padding:12px;background:var(--gold);color:#111;font-weight:800;" onclick="ipNextRound()">다음 라운드 (<span id="auto-next-cd">${sec}</span>초 뒤 자동)</button>`
              : `<div style="text-align:center;font-size:13px;color:var(--gold);font-weight:700;padding:8px 0;">방장이 다음 라운드 준비 중... (<span id="auto-next-cd">${sec}</span>초 뒤 자동 시작)</div>`}
          `;
        })() : st.phase === "gameover" ? `
          <div style="text-align:center;font-size:17px;font-weight:900;color:var(--gold);margin-bottom:8px;">🏆 최종 우승: ${st.players[0].chips > 0 ? st.players[0].name : st.players[1].name}!</div>
          <div style="font-size:12px;color:var(--muted);text-align:center;margin-bottom:10px;">${st.reason}</div>
          <button class="bar-btn" style="width:100%;padding:11px;background:var(--sky);color:#111;font-weight:800;" onclick="mpLeaveRoom()">🚪 방 나가기</button>
        ` : myTurn ? `
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
            <button class="bar-btn" style="background:#7f1d1d;color:#fecaca;" onclick="ipBet('fold')">포기</button>
            <button class="bar-btn" onclick="ipBet('call')">${st.currentBet - me.bet === 0 ? "체크" : `콜 (+${Math.min(st.currentBet - me.bet, me.chips)})`}</button>
          </div>
          ${st.currentBet < st.roundCap && me.chips > (st.currentBet - me.bet) ? `
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px;">
              <button class="bar-btn" style="background:var(--gold);color:#111;" onclick="ipBet('raise',1)">+1</button>
              <button class="bar-btn" style="background:var(--gold);color:#111;" ${st.currentBet + 3 > st.roundCap ? "disabled" : ""} onclick="ipBet('raise',3)">+3</button>
              <button class="bar-btn" style="background:var(--gold);color:#111;" ${st.currentBet + 5 > st.roundCap ? "disabled" : ""} onclick="ipBet('raise',5)">+5</button>
              <button class="bar-btn" style="background:#dc2626;color:#fff;font-weight:900;" onclick="ipBet('raise',${Math.max(1, allInAmt)})">🔥 올인</button>
            </div>
            ${allInAmt >= 2 ? `<div style="display:flex;align-items:center;gap:8px;background:rgba(255,255,255,0.04);padding:6px 10px;border-radius:10px;">
              <input type="range" id="on-ip-slider" min="1" max="${allInAmt}" value="${Math.min(5, allInAmt)}" style="flex:1;accent-color:var(--gold);" oninput="document.getElementById('on-ip-rbtn').textContent='+'+this.value+' 레이즈';" />
              <button id="on-ip-rbtn" class="bar-btn" style="background:var(--gold);color:#111;padding:7px 12px;font-weight:800;" onclick="const s=document.getElementById('on-ip-slider'); ipBet('raise', s?parseInt(s.value,10):1);">+${Math.min(5, allInAmt)} 레이즈</button>
            </div>` : ""}
          ` : ""}
        ` : `<div style="text-align:center;font-size:12px;color:var(--muted);">⏳ ${curr.name}님 베팅 중...</div>`}
      </div>
    `;
  }

  function renderHsOnline(st, body) {
    const me = st.players.find(p => p.id === O.you);
    const curr = st.players[st.turnIdx];
    const myTurn = curr && curr.id === O.you;
    const sum = h => h.reduce((a, b) => a + b.v, 0);
    const mySum = me ? sum(me.hand) : 0;
    const myBust = me && mySum > st.limit;
    const phaseLabel = { reveal: "카드 공개", bet1: "1차 베팅", hit_stay: "HIT / STAY", bet2: "2차 베팅", showdown: "결과 공개", gameover: "최종 종료" }[st.phase] || st.phase;
    const allInAmt = me ? Math.min(st.roundCap - st.currentBet, Math.max(0, me.chips - (st.currentBet - me.roundBet))) : 0;
    if (st.raiseEvent && st.raiseEvent.id !== O.lastRaiseEvId) {
      O.lastRaiseEvId = st.raiseEvent.id;
      if (st.raiseEvent.allIn) onPlayAllIn();
      else onPlayBigRaise();
      showOnRaiseBanner(st.raiseEvent.name, st.raiseEvent.by, st.raiseEvent.total, st.raiseEvent.allIn);
    }

    body.innerHTML = `
      <div style="background:linear-gradient(135deg,rgba(229,184,75,0.16),rgba(17,24,39,0.95));border:1.5px solid var(--gold);border-radius:14px;padding:12px;display:flex;justify-content:space-between;align-items:center;">
        <div>
          <div style="font-size:11px;color:var(--muted);">ROUND ${st.round} · ${phaseLabel}</div>
          <div style="font-size:22px;font-weight:900;color:var(--gold);">🪙 POT ${st.pot}칩</div>
          ${me ? `<div style="font-size:11px;color:var(--muted);">내 베팅 ${me.roundBet}칩</div>` : ""}
        </div>
        <div style="text-align:center;border:1.5px solid var(--gold);border-radius:12px;padding:4px 14px;background:rgba(0,0,0,0.3);">
          <div style="font-size:10px;color:var(--gold);font-weight:800;">LIMIT</div>
          <div style="font-size:26px;font-weight:900;">${st.limit}</div>
        </div>
        <div style="text-align:right;font-size:11px;color:var(--muted);">상한 ${st.roundCap}칩<br/>현재 콜 ${st.currentBet}칩</div>
      </div>
      <div style="font-size:12px;color:var(--gold);padding:4px 2px;font-weight:700;">${st.log}</div>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
        ${st.players.map(p => {
          const isMe = p.id === O.you;
          const isWin = (st.winners || []).includes(p.id);
          const pSum = sum(p.hand);
          const showSum = isMe || st.phase === "showdown" || st.phase === "gameover";
          return `
          <div style="background:var(--surface);border:1.5px solid ${isWin ? "var(--emerald)" : (st.turnIdx === p.idx && st.phase !== "reveal" && st.phase !== "showdown" ? "var(--gold)" : (isMe ? "rgba(60,208,139,0.5)" : "var(--border-soft)"))};border-radius:12px;padding:9px;opacity:${p.out ? 0.4 : (p.folded ? 0.55 : 1)};">
            <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
              <span>${st.firstIdx === p.idx ? "👑" : ""}${p.name}${isMe ? " (나)" : ""}</span>
              <span style="color:var(--gold);">${p.chips}칩</span>
            </div>
            <div style="display:flex;gap:4px;margin:6px 0;flex-wrap:wrap;">
              ${p.hand.map(c => (c.pub || isMe || st.phase === "showdown" || st.phase === "gameover")
                ? `<span style="background:${c.v < 0 ? "#eef5ff" : "#f8f5ee"};color:${c.v < 0 ? "#1857c7" : "#111"};padding:3px 7px;border-radius:5px;font-weight:800;font-size:13px;border:${c.pub ? "1.5px solid var(--gold)" : "1px solid transparent"};">${c.v}${isMe && !c.pub ? "<sub style='font-size:8px;opacity:0.6'>비</sub>" : ""}</span>`
                : `<span style="background:#263a52;color:#aaa;padding:3px 7px;border-radius:5px;font-size:13px;">?</span>`
              ).join("")}
            </div>
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);">
              <span>${p.status || `베팅 ${p.roundBet}`}</span>
              ${showSum ? `<b style="color:${pSum > st.limit ? "#f87171" : "var(--emerald)"};">합 ${pSum}${pSum > st.limit ? " 버스트" : ""}</b>` : ""}
            </div>
          </div>`;
        }).join("")}
      </div>
      ${me && !me.out ? `<div style="display:flex;justify-content:space-between;align-items:center;background:rgba(255,255,255,0.04);padding:7px 12px;border-radius:10px;font-size:12px;"><span>내 카드 합계</span><b style="color:${myBust ? "#f87171" : "var(--emerald)"};font-size:14px;">${mySum} / 한계 ${st.limit} ${myBust ? "🔥 버스트!" : ""}</b></div>` : ""}
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;">
        ${st.phase === "reveal" && me && !me.out && !me.hand.some(c => c.pub) ? `
          <div style="font-size:13px;font-weight:700;margin-bottom:8px;">공개할 카드 1장을 선택하세요 (나머지 2장은 비공개):</div>
          <div style="display:flex;gap:8px;justify-content:center;">
            ${me.hand.map((c, i) => `<button class="bar-btn" style="padding:12px 18px;font-size:18px;background:${c.v < 0 ? "#eef5ff" : "#f8f5ee"};color:${c.v < 0 ? "#1857c7" : "#111"};font-weight:900;" onclick="hsPickReveal(${i})">${c.v}</button>`).join("")}
          </div>
        ` : st.phase === "reveal" ? `
          <div style="text-align:center;font-size:12px;color:var(--muted);">다른 플레이어가 공개할 카드를 고르는 중...</div>
        ` : st.phase === "showdown" ? (() => {
          const isHost = O.room.host_id === O.you;
          const sec = Math.max(0, Math.ceil(((st.nextAt || Date.now() + 10000) - Date.now()) / 1000));
          return `
            ${st.reason ? `<div style="font-size:12px;color:#e2e8f0;margin-bottom:10px;line-height:1.45;background:rgba(255,255,255,0.04);padding:8px 10px;border-radius:8px;">💡 ${st.reason}</div>` : ""}
            ${isHost
              ? `<button class="bar-btn" style="width:100%;padding:12px;background:var(--gold);color:#111;font-weight:800;" onclick="hsNextRound()">다음 라운드 시작 (<span id="auto-next-cd">${sec}</span>초 뒤 자동)</button>`
              : `<div style="text-align:center;font-size:13px;color:var(--gold);font-weight:700;padding:8px 0;">방장이 다음 라운드 준비 중... (<span id="auto-next-cd">${sec}</span>초 뒤 자동 시작)</div>`}
          `;
        })() : st.phase === "gameover" ? (() => {
          const sorted = [...st.players].sort((a, b) => b.chips - a.chips);
          const champ = sorted[0];
          const hist = st.roundHistory || [];
          return `
            <div style="text-align:center;font-size:18px;font-weight:900;color:var(--gold);margin-bottom:6px;">🏆 최종 우승: ${champ.name} (${champ.chips}칩)</div>
            ${st.reason ? `<div style="font-size:12px;color:var(--muted);text-align:center;margin-bottom:10px;">${st.reason}</div>` : ""}
            ${hist.length ? `<div style="max-height:140px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;margin-bottom:10px;font-size:11px;background:rgba(0,0,0,0.25);padding:8px;border-radius:8px;">
              ${hist.map(h => `<div><b>R${h.round}</b> (한계 ${h.limit} · 팟 ${h.pot}칩) → 🏆 ${h.winners.join(", ")}</div>`).join("")}
            </div>` : ""}
            <button class="bar-btn" style="width:100%;padding:11px;background:var(--sky);color:#111;font-weight:800;" onclick="mpLeaveRoom()">🚪 방 나가기</button>
          `;
        })() : myTurn && (st.phase === "bet1" || st.phase === "bet2") ? `
          <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:8px;">
            <button class="bar-btn" style="background:#7f1d1d;color:#fecaca;" onclick="hsBet('fold')">포기</button>
            <button class="bar-btn" onclick="hsBet('call')">${st.currentBet - me.roundBet === 0 ? "체크" : `콜 (+${Math.min(st.currentBet - me.roundBet, me.chips)})`}</button>
          </div>
          ${st.currentBet < st.roundCap && me.chips > (st.currentBet - me.roundBet) ? `
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px;">
              <button class="bar-btn" style="background:var(--gold);color:#111;" onclick="hsBet('raise',1)">+1</button>
              <button class="bar-btn" style="background:var(--gold);color:#111;" ${st.currentBet + 3 > st.roundCap ? "disabled" : ""} onclick="hsBet('raise',3)">+3</button>
              <button class="bar-btn" style="background:var(--gold);color:#111;" ${st.currentBet + 5 > st.roundCap ? "disabled" : ""} onclick="hsBet('raise',5)">+5</button>
              <button class="bar-btn" style="background:#dc2626;color:#fff;font-weight:900;" onclick="hsBet('raise',${Math.max(1, allInAmt)})">🔥 올인</button>
            </div>
            ${allInAmt >= 2 ? `<div style="display:flex;align-items:center;gap:8px;background:rgba(255,255,255,0.04);padding:6px 10px;border-radius:10px;">
              <input type="range" id="on-hs-slider" min="1" max="${allInAmt}" value="${Math.min(5, allInAmt)}" style="flex:1;accent-color:var(--gold);" oninput="document.getElementById('on-hs-rbtn').textContent='+'+this.value+' 레이즈';" />
              <button id="on-hs-rbtn" class="bar-btn" style="background:var(--gold);color:#111;padding:7px 12px;font-weight:800;" onclick="const s=document.getElementById('on-hs-slider'); hsBet('raise', s?parseInt(s.value,10):1);">+${Math.min(5, allInAmt)} 레이즈</button>
            </div>` : ""}
          ` : ""}
        ` : myTurn && st.phase === "hit_stay" ? `
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <button class="bar-btn" style="background:var(--emerald);color:#111;font-weight:800;" onclick="hsHitStay('hit')">HIT (1장 더)</button>
            <button class="bar-btn" style="font-weight:800;" onclick="hsHitStay('stay')">STAY (멈춤)</button>
          </div>
        ` : `<div style="text-align:center;font-size:12px;color:var(--muted);">⏳ <b>${curr ? curr.name : "상대"}</b>님 차례 진행 중...</div>`}
      </div>
    `;
  }

  function renderHwOnline(st, body) {
    const setter = st.players[st.setterIdx];
    const isSetter = setter.id === O.you;
    body.innerHTML = `
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:12px;display:flex;justify-content:space-between;">
        <div><b>${st.players[0].name}</b>: ${st.players[0].score}점</div>
        <div style="color:var(--violet);font-weight:800;">${st.round}R · ${st.subRound}차</div>
        <div><b>${st.players[1].name}</b>: ${st.players[1].score}점</div>
      </div>
      <div style="font-size:12px;color:var(--gold);">${st.log}</div>
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px;">
        <div style="font-size:12px;color:var(--muted);">공개된 힌트 (${st.hints.length}개)</div>
        ${st.hints.map(h => `<div style="display:flex;justify-content:space-between;background:rgba(255,255,255,0.05);padding:7px 10px;border-radius:8px;"><span>💡 ${h.word}</span><b style="color:var(--gold);">${h.sim}%</b></div>`).join("") || `<div style="font-size:12px;color:var(--muted);">아직 없음</div>`}
        ${st.wrongGuesses.map(w => `<div style="font-size:12px;color:#f87171;">❌ 오답: ${w.word}</div>`).join("")}
      </div>
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;">
        ${st.stage === "set_word" ? (isSetter
          ? `<div style="display:flex;gap:8px;"><input id="hw-on-word" placeholder="숨길 한글 명사 입력" style="flex:1;padding:9px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><button class="bar-btn" style="background:var(--violet);color:#111;" onclick="hwSetWord()">확정</button></div>`
          : `<div style="text-align:center;font-size:12px;color:var(--muted);">${setter.name}님이 숨길 단어를 고르는 중...</div>`)
        : st.stage === "set_hints" ? (isSetter
          ? `<div style="font-size:12px;color:var(--gold);margin-bottom:6px;">내 정답: [${st.targetWord}]</div><div style="display:flex;gap:6px;"><input id="hw-on-hint" placeholder="힌트 단어" style="flex:1;padding:8px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><input id="hw-on-sim" type="number" min="0" max="100" value="85" style="width:64px;padding:8px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><button class="bar-btn" onclick="hwAddHint()">제시</button></div>`
          : `<div style="text-align:center;font-size:12px;color:var(--muted);">${setter.name}님이 힌트를 입력 중...</div>`)
        : st.stage === "guess" ? (!isSetter
          ? `<div style="display:flex;gap:8px;"><input id="hw-on-guess" placeholder="정답 추측 입력" style="flex:1;padding:9px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><button class="bar-btn" style="background:var(--gold);color:#111;" onclick="hwGuessWord()">제출</button></div>`
          : `<div style="text-align:center;font-size:12px;color:var(--muted);">상대가 정답을 추리 중...</div>`)
        : st.stage === "round_result" ? (() => {
          const isHost = O.room.host_id === O.you;
          const sec = Math.max(0, Math.ceil(((st.nextAt || Date.now() + 10000) - Date.now()) / 1000));
          return isHost
            ? `<button class="bar-btn" style="width:100%;padding:11px;background:var(--gold);color:#111;" onclick="hwNextTurn()">다음 차례로 (<span id="auto-next-cd">${sec}</span>초 뒤 자동)</button>`
            : `<div style="text-align:center;font-size:13px;color:var(--gold);font-weight:700;padding:8px 0;">방장이 다음 차례 준비 중... (<span id="auto-next-cd">${sec}</span>초 뒤 자동)</div>`;
        })() : `<div style="text-align:center;font-weight:800;color:var(--gold);margin-bottom:10px;">🏆 게임 종료!</div><button class="bar-btn" style="width:100%;padding:11px;background:var(--sky);color:#111;" onclick="mpLeaveRoom()">🚪 방 나가기</button>`}
      </div>
    `;
  }

  function renderClOnline(st, body) {
    const myTurn = st.players[st.turnIdx].id === O.you;
    const pathCells = {};
    for (const [col, path] of Object.entries(O.proofPaths || {})) {
      for (const pt of path) pathCells[`${pt.r},${pt.c}`] = col;
    }
    const dispGrid = st.grid.map(row => [...row]);
    for (const tp of O.tempPlaced) dispGrid[tp.r][tp.c] = tp.color;

    body.innerHTML = `
      <div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:12px;display:flex;justify-content:space-between;">
        <div><b>${st.players[0].name}</b>: ${st.players[0].score}점</div>
        <div style="color:var(--sky);font-weight:800;">${st.round}라운드 (3점 선승)</div>
        <div><b>${st.players[1].name}</b>: ${st.players[1].score}점</div>
      </div>
      <div style="font-size:12px;color:var(--gold);">${st.log}</div>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;max-width:360px;width:100%;margin:0 auto;aspect-ratio:1/1;">
        ${dispGrid.map((row, r) => row.map((v, c) => {
          const pc = pathCells[`${r},${c}`];
          const bg = v ? CL_COLS[CL_IDS.indexOf(v)] : (pc ? CL_COLS[CL_IDS.indexOf(pc)] + "66" : "#1b2230");
          return `<div onclick="clTapCell(${r},${c})" style="background:${bg};border-radius:7px;display:flex;align-items:center;justify-content:center;font-weight:900;color:#111;cursor:pointer;">${v || ""}</div>`;
        }).join("")).join("")}
      </div>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;">
        ${CL_IDS.map((id, i) => `
          <button onclick="${st.mode === 'prove' ? `O.activeProofColor='${id}'; renderOnline();` : `O.selectedColor='${id}'; renderOnline();`}" style="background:${CL_COLS[i]};color:#111;border:2px solid ${(st.mode==='prove'?O.activeProofColor:O.selectedColor)===id?'#fff':'transparent'};border-radius:7px;padding:5px 0;font-weight:900;font-size:12px;opacity:${st.mode==='place'&&st.pool[id]<=0?0.25:1};">${id}</button>
        `).join("")}
      </div>
      <div style="display:flex;gap:8px;">
        ${st.mode === "place" && myTurn ? `<button class="bar-btn" style="flex:1;background:#7f1d1d;color:#fecaca;" ${st.firstMove ? "disabled" : ""} onclick="clDeclareImpossible()">🚨 불가능 선언</button>` : ""}
        ${st.mode === "prove" && !myTurn ? `<button class="bar-btn" style="flex:1;background:var(--emerald);color:#111;" onclick="clSubmitProof(false)">✅ 증명 제출</button><button class="bar-btn" style="flex:1;background:#7f1d1d;" onclick="clSubmitProof(true)">🏳️ 포기</button>` : ""}
        ${st.mode === "gameover" ? `<button class="bar-btn" style="flex:1;padding:11px;background:var(--sky);color:#111;" onclick="mpLeaveRoom()">🚪 방 나가기</button>` : ""}
      </div>
    `;
  }

  // Auto-advance timer for round transitions (10s host AFK fallback)
  O.autoTimer = setInterval(() => {
    if (!O.room || O.room.status !== "playing") return;
    const st = O.room.state;
    if (!st || !st.nextAt) return;
    const waitingNext = (O.room.game === "hs" && st.phase === "showdown") || (O.room.game === "hw" && st.stage === "round_result") || (O.room.game === "ip" && st.phase === "showdown");
    if (!waitingNext) return;
    const remMs = st.nextAt - Date.now();
    const cdEl = document.getElementById("auto-next-cd");
    if (cdEl) cdEl.textContent = String(Math.max(0, Math.ceil(remMs / 1000)));
    const isHost = O.room.host_id === O.you;
    if ((isHost && remMs <= 0) || (!isHost && remMs <= -1500)) {
      st.nextAt = null;
      if (O.room.game === "hs") hsNextRound();
      else if (O.room.game === "hw") hwNextTurn();
      else if (O.room.game === "ip") ipNextRound();
    }
  }, 1000);
  function renderOnlineChat() {
    const list = document.getElementById("on-chat-list");
    if (!list || !O.room) return;
    const msgs = O.room.chat || [];
    if (!msgs.length) {
      list.innerHTML = `<div style="color:var(--muted);font-size:11px;">아직 대화가 없어요. 먼저 인사해 보세요!</div>`;
      return;
    }
    list.innerHTML = msgs.map(m => {
      const me = m.uid === O.you;
      return `<div><strong style="color:${me ? "var(--gold)" : "var(--sky)"}">${m.name}:</strong> <span>${String(m.text).replace(/</g, "&lt;")}</span></div>`;
    }).join("");
    list.scrollTop = list.scrollHeight;
  }

  window.mpToggleChat = function () {
    const box = document.getElementById("on-chat-box");
    if (!box) return;
    box.style.display = box.style.display === "none" ? "flex" : "none";
  };

  window.mpSendChat = async function (textOpt) {
    if (!O.room) return;
    const inp = document.getElementById("on-chat-input");
    const text = (textOpt !== undefined ? textOpt : (inp ? inp.value : "")).trim();
    if (!text) return;
    if (textOpt === undefined && inp) inp.value = "";
    const res = await api("POST", `api/room/${O.room.code}/chat`, { text });
    if (res.ok) {
      O.room = res.room;
      O.lastVersion = res.room.version;
      renderOnlineChat();
    }
  };
})();
