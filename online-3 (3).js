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
    const v = (inp && inp.value.trim()) || localStorage.getItem("mp_nick") || "플레이어";
    localStorage.setItem("mp_nick", v);
    return v;
  }

  window.mpCreateRoom = async function (game) {
    alertMsg("⏳ 방 만드는 중... (무료 서버 첫 접속은 20~30초 걸릴 수 있어요)");
    const res = await api("POST", "api/room/create", {
      game,
      name: myNick(),
      max_players: game === "tx" ? 6 : (game === "hs" ? 5 : 2)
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
    stopOnBgm();
    if (O.pollTimer) { clearTimeout(O.pollTimer); clearInterval(O.pollTimer); O.pollTimer = null; }
    O.room = null;
    document.getElementById("online-view").classList.remove("open");
    document.getElementById("hub-wrap").classList.remove("hidden");
    if (typeof window.startHubBgm === "function") window.startHubBgm();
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
    const gName = { hs: "🃏 Hit & Stay", hw: "✉️ 히든워드", cl: "🎨 컬러 링크", ip: "🎭 인디언 포커", tx: "♠️ 텍사스 홀덤", gr: "🌈 그라데이션" };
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
    if (typeof window.stopHubBgm === "function") window.stopHubBgm();
    O.room = room;
    O.you = you;
    O.lastVersion = room.version;
    O.tempPlaced = [];
    document.getElementById("hub-wrap").classList.add("hidden");
    document.getElementById("online-view").classList.add("open");
    updateOnBgmBtn();
    startOnBgm(room.game);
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
    } else if (r.game === "tx") {
      const st = initOnlineTX(r.players);
      pushState(st, "playing");
    } else if (r.game === "gr") {
      const st = initOnlineGR(r.players);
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

  // --- Online Sound Effects & Per-Game BGM ---
  let _onAudioCtx = null;
  let _onBgmTimer = null;
  let _onBgmStep = 0;
  let _onBgmGame = null;
  let onBgmOn = localStorage.getItem("on_bgm") !== "off";

  function updateOnBgmBtn() {
    const b = document.getElementById("on-bgm-btn");
    if (b) b.textContent = onBgmOn ? "🔊 BGM" : "🔇 BGM 끔";
  }

  window.mpToggleBgm = function () {
    onBgmOn = !onBgmOn;
    localStorage.setItem("on_bgm", onBgmOn ? "on" : "off");
    updateOnBgmBtn();
    if (!onBgmOn) stopOnBgm();
    else if (O.room) startOnBgm(O.room.game);
  };

  function stopOnBgm() {
    if (_onBgmTimer) { clearInterval(_onBgmTimer); _onBgmTimer = null; }
  }

  function startOnBgm(game) {
    if (!onBgmOn) return;
    if (_onBgmTimer && _onBgmGame === game) return;
    stopOnBgm();
    _onBgmGame = game;
    _onBgmStep = 0;
    const themes = {
      hs: { ms: 460, bass: [110, 130.81, 146.83, 164.81, 146.83, 130.81, 123.47, 98], lead: [440, 523.25, 659.25, 587.33, 523.25, 493.88, 440, 392], type: "triangle" },
      hw: { ms: 440, bass: [146.83, 146.83, 130.81, 130.81, 116.54, 116.54, 130.81, 138.59], lead: [587.33, 698.46, 523.25, 659.25, 466.16, 587.33, 523.25, 554.37], type: "sine" },
      cl: { ms: 380, bass: [130.81, 130.81, 164.81, 164.81, 146.83, 146.83, 196.0, 174.61], lead: [523.25, 659.25, 783.99, 659.25, 587.33, 739.99, 880.0, 783.99], type: "triangle" },
      ip: { ms: 450, bass: [110, 110, 130.81, 146.83, 123.47, 110, 98, 110], lead: [440, 523.25, 587.33, 659.25, 587.33, 523.25, 493.88, 440], type: "triangle" },
      tx: { ms: 460, bass: [98, 123.47, 146.83, 164.81, 146.83, 123.47, 110, 98], lead: [392, 493.88, 587.33, 659.25, 587.33, 493.88, 440, 392], type: "sine" },
      gr: { ms: 420, bass: [146.83, 146.83, 155.56, 146.83, 130.81, 130.81, 116.54, 130.81], lead: [587.33, 622.25, 698.46, 622.25, 587.33, 523.25, 466.16, 523.25], type: "sine" }
    };
    const th = themes[game] || themes.hs;
    _onBgmTimer = setInterval(() => {
      if (!onBgmOn || !O.room) return;
      const ctx = getOnAudio();
      if (!ctx || ctx.state !== "running") return;
      const t = ctx.currentTime;
      const b = th.bass[_onBgmStep % th.bass.length];
      const l = th.lead[_onBgmStep % th.lead.length];
      const ob = ctx.createOscillator(); const gb = ctx.createGain();
      ob.type = "triangle"; ob.frequency.setValueAtTime(b, t);
      gb.gain.setValueAtTime(0.032, t); gb.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
      ob.connect(gb); gb.connect(ctx.destination);
      ob.start(t); ob.stop(t + 0.36);
      const ol = ctx.createOscillator(); const gl = ctx.createGain();
      ol.type = th.type; ol.frequency.setValueAtTime(l, t + 0.04);
      gl.gain.setValueAtTime(0.016, t + 0.04); gl.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      ol.connect(gl); gl.connect(ctx.destination);
      ol.start(t + 0.04); ol.stop(t + 0.3);
      _onBgmStep++;
    }, th.ms);
  }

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

  async function hwCalcLiveSim(target, guess) {
    const base = (window.ARCADE_API_BASE || (location.protocol.startsWith("http") ? "" : "https://devils-plan-game-1.onrender.com")).replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/api/hw/similarity`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, guess })
      });
      if (res.ok) {
        const d = await res.json();
        if (d && d.ok && typeof d.similarity === "number") return d;
      }
    } catch (e) {}
    return { similarity: 50.0, breakdown: null, source: "fallback" };
  }

  window.hwAddHint = async function () {
    const inp = document.getElementById("hw-on-hint");
    const w = (inp?.value || "").trim();
    if (!w) return;
    const st = structuredClone(O.room.state);
    if (w === st.targetWord) return alertMsg("정답 자체는 힌트로 낼 수 없어요!");
    if (st.hints.some(h => h.word === w)) return alertMsg("이미 나온 힌트예요!");
    if (inp) inp.disabled = true;
    const res = await hwCalcLiveSim(st.targetWord, w);
    if (inp) inp.disabled = false;
    const sim = res.similarity;
    st.hints.push({ word: w, sim, breakdown: res.breakdown || null });
    if (sim >= 95 || st.hints.length >= st.subRound * 5) {
      st.stage = "guess";
      st.log = `${st.subRound}차 힌트 종료! 맞히는 쪽이 정답을 입력합니다.`;
    }
    pushState(st);
  };

  window.hwGuessWord = async function () {
    const inp = document.getElementById("hw-on-guess");
    const g = (inp?.value || "").trim();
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
      if (inp) inp.disabled = true;
      const res = await hwCalcLiveSim(st.targetWord, g);
      if (inp) inp.disabled = false;
      if (res.similarity >= 96.5) {
        const pts = (st.subRound === 1 ? 6 : (st.subRound === 2 ? 3 : 1)) * mult;
        guesser.score += pts;
        st.log = `🎯 ${guesser.name}님 유사 정답 인정('${g}' · ${res.similarity}% ≈ '${st.targetWord}')! +${pts}점`;
        st.stage = "round_result";
        st.nextAt = Date.now() + 10000;
        pushState(st);
        return;
      }
      const pts = st.subRound * mult;
      setter.score += pts;
      st.wrongGuesses.push({ word: g, sim: res.similarity, breakdown: res.breakdown || null });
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
    else if (r.game === "tx") renderTxOnline(st, body);
    else if (r.game === "gr") renderGrOnline(st, body);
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
        ${st.hints.map(h => `<div style="display:flex;justify-content:space-between;background:rgba(255,255,255,0.05);padding:7px 10px;border-radius:8px;"><span>💡 ${h.word}</span><b style="color:${h.sim >= 95 ? "#f87171" : "var(--gold)"};">${h.sim}%</b></div>`).join("") || `<div style="font-size:12px;color:var(--muted);">아직 없음</div>`}
        ${st.wrongGuesses.map(w => `<div style="font-size:12px;color:#f87171;">❌ 오답: ${w.word}${w.sim != null ? ` (${w.sim}%)` : ""}</div>`).join("")}
      </div>
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;">
        ${st.stage === "set_word" ? (isSetter
          ? `<div style="display:flex;gap:8px;"><input id="hw-on-word" placeholder="숨길 한글 명사 입력" style="flex:1;padding:9px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><button class="bar-btn" style="background:var(--violet);color:#111;" onclick="hwSetWord()">확정</button></div>`
          : `<div style="text-align:center;font-size:12px;color:var(--muted);">${setter.name}님이 숨길 단어를 고르는 중...</div>`)
        : st.stage === "set_hints" ? (isSetter
          ? `<div style="font-size:12px;color:var(--gold);margin-bottom:6px;">내 정답: [${st.targetWord}] · 🌐 실시간 AI 유사도 자동 계산</div><div style="display:flex;gap:6px;"><input id="hw-on-hint" placeholder="힌트 단어 입력" style="flex:1;padding:8px;border-radius:8px;background:#090c12;color:#fff;border:1px solid #333;" /><button class="bar-btn" onclick="hwAddHint()">AI 분석 제시</button></div>`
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

  // ================= 5. TEXAS HOLD'EM ONLINE (2~6P) =================
  const TX_SUITS = ["♠", "♥", "♦", "♣"];
  const TX_RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const TX_HANDS = ["하이카드", "원페어", "투페어", "트리플", "스트레이트", "플러시", "풀하우스", "포카드", "스트레이트 플러시", "로얄 스트레이트 플러시"];

  function txFmtRank(r) { return ({ 11: "J", 12: "Q", 13: "K", 14: "A" })[r] || String(r); }
  function txBuildDeck() {
    const d = [];
    for (const s of TX_SUITS) for (const r of TX_RANKS) d.push({ r, s });
    for (let i = d.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d;
  }
  function txEval5(cards) {
    const ranks = cards.map(c => c.r).sort((a, b) => b - a);
    const isFlush = cards.every(c => c.s === cards[0].s);
    const counts = {};
    ranks.forEach(r => { counts[r] = (counts[r] || 0) + 1; });
    const groups = Object.entries(counts).map(([r, c]) => ({ r: Number(r), c })).sort((a, b) => (b.c - a.c) || (b.r - a.r));
    const uniq = [...new Set(ranks)];
    let isSt = false, highSt = ranks[0];
    if (uniq.length === 5) {
      if (uniq[0] - uniq[4] === 4) { isSt = true; highSt = uniq[0]; }
      else if (uniq[0] === 14 && uniq[1] === 5 && uniq[2] === 4 && uniq[3] === 3 && uniq[4] === 2) { isSt = true; highSt = 5; }
    }
    if (isFlush && isSt) return highSt === 14 ? [9, 14] : [8, highSt];
    if (groups[0].c === 4) return [7, groups[0].r, groups[1].r];
    if (groups[0].c === 3 && groups[1].c === 2) return [6, groups[0].r, groups[1].r];
    if (isFlush) return [5, ...ranks];
    if (isSt) return [4, highSt];
    if (groups[0].c === 3) return [3, groups[0].r, groups[1].r, groups[2].r];
    if (groups[0].c === 2 && groups[1].c === 2) return [2, groups[0].r, groups[1].r, groups[2].r];
    if (groups[0].c === 2) return [1, groups[0].r, groups[1].r, groups[2].r, groups[3].r];
    return [0, ...ranks];
  }
  function txCmp(a, b) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) { const d = (a[i] || 0) - (b[i] || 0); if (d !== 0) return d; }
    return 0;
  }
  function txEvalBest(cards) {
    if (cards.length < 5) {
      const rs = cards.map(c => c.r).sort((a, b) => b - a);
      return rs[0] === rs[1] ? { score: [1, rs[0]], name: `${txFmtRank(rs[0])} 원페어` } : { score: [0, ...rs], name: `${txFmtRank(rs[0])} 하이` };
    }
    let best = null;
    const n = cards.length;
    for (let a = 0; a < n - 4; a++)
      for (let b = a + 1; b < n - 3; b++)
        for (let c = b + 1; c < n - 2; c++)
          for (let d = c + 1; d < n - 1; d++)
            for (let e = d + 1; e < n; e++) {
              const sc = txEval5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
              if (!best || txCmp(sc, best) > 0) best = sc;
            }
    return { score: best, name: TX_HANDS[best[0]] };
  }
  function txNextAlive(st, fromIdx) {
    for (let i = 1; i <= st.players.length; i++) {
      const idx = (fromIdx + i) % st.players.length;
      if (!st.players[idx].out) return idx;
    }
    return 0;
  }
  function txNextActor(st, fromIdx) {
    for (let i = 1; i <= st.players.length; i++) {
      const idx = (fromIdx + i) % st.players.length;
      const p = st.players[idx];
      if (!p.out && !p.folded && !p.allIn) return idx;
    }
    return -1;
  }
  function initOnlineTX(roomPlayers) {
    const players = roomPlayers.map((p, idx) => ({
      id: p.id, name: p.name, idx, chips: 60, hand: [], bet: 0, folded: false, allIn: false, out: false, acted: false
    }));
    const st = { round: 0, dealerIdx: 0, players, deck: [], board: [], pot: 0, highBet: 0, street: "preflop", phase: "bet", turnIdx: 0, log: "", winners: [], nextAt: null, raiseEvent: null };
    return startTxRound(st);
  }
  function startTxRound(st) {
    st.players.forEach(p => { if (p.chips <= 0) p.out = true; });
    const alive = st.players.filter(p => !p.out);
    if (alive.length <= 1) { st.phase = "gameover"; st.winners = alive.map(p => p.id); return st; }
    st.round += 1;
    if (st.round > 1) st.dealerIdx = txNextAlive(st, st.dealerIdx);
    st.deck = txBuildDeck();
    st.board = [];
    st.pot = 0;
    st.street = "preflop";
    st.phase = "bet";
    st.winners = [];
    st.nextAt = null;
    st.raiseEvent = null;
    st.players.forEach(p => {
      p.hand = p.out ? [] : [st.deck.pop(), st.deck.pop()];
      p.bet = 0; p.folded = p.out; p.allIn = false; p.acted = false;
    });
    const sbIdx = txNextAlive(st, st.dealerIdx);
    const bbIdx = txNextAlive(st, sbIdx);
    [ [sbIdx, 1], [bbIdx, 2] ].forEach(([idx, amt]) => {
      const pl = st.players[idx];
      const pay = Math.min(pl.chips, amt);
      pl.chips -= pay; pl.bet += pay; st.pot += pay;
      if (pl.chips === 0) pl.allIn = true;
    });
    st.highBet = Math.max(st.players[sbIdx].bet, st.players[bbIdx].bet);
    st.turnIdx = txNextActor(st, bbIdx);
    st.log = `${st.round}라운드 시작! (블라인드 1 / 2칩)`;
    if (st.turnIdx === -1) txAdvanceStreet(st);
    return st;
  }
  function txAdvanceStreet(st) {
    st.players.forEach(p => { p.bet = 0; p.acted = false; });
    st.highBet = 0;
    if (st.street === "preflop") { st.street = "flop"; st.board.push(st.deck.pop(), st.deck.pop(), st.deck.pop()); }
    else if (st.street === "flop") { st.street = "turn"; st.board.push(st.deck.pop()); }
    else if (st.street === "turn") { st.street = "river"; st.board.push(st.deck.pop()); }
    else {
      st.street = "showdown";
      st.phase = "showdown";
      const contenders = st.players.filter(p => !p.out && !p.folded);
      const scored = contenders.map(p => ({ p, ev: txEvalBest([...p.hand, ...st.board]) }));
      scored.sort((a, b) => txCmp(b.ev.score, a.ev.score));
      const best = scored[0].ev.score;
      const wins = scored.filter(x => txCmp(x.ev.score, best) === 0);
      const share = Math.floor(st.pot / wins.length), rem = st.pot % wins.length;
      wins.forEach((w, i) => { w.p.chips += share + (i === 0 ? rem : 0); });
      st.winners = wins.map(w => w.p.id);
      st.nextAt = Date.now() + 10000;
      st.log = `🏆 ${wins.map(w => w.p.name).join(", ")} (${wins[0].ev.name}) 승리! +${st.pot}칩`;
      return;
    }
    const canAct = st.players.filter(p => !p.out && !p.folded && !p.allIn).length;
    if (canAct <= 1) { txAdvanceStreet(st); return; }
    st.turnIdx = txNextActor(st, st.dealerIdx);
    st.log = `${({ flop: "플랍 (3장)", turn: "턴 (4장)", river: "리버 (5장)" })[st.street]} 공개!`;
  }
  window.txBet = function (type, addAmt) {
    const st = O.room.state;
    const p = st.players[st.turnIdx];
    if (!p || p.id !== O.you) return;
    st.raiseEvent = null;
    if (type === "fold") {
      p.folded = true; p.acted = true;
      st.log = `${p.name} 포기(Fold).`;
    } else if (type === "call") {
      const need = Math.min(p.chips, Math.max(0, st.highBet - p.bet));
      p.chips -= need; p.bet += need; st.pot += need; p.acted = true;
      if (p.chips === 0) p.allIn = true;
      st.log = need === 0 ? `${p.name} 체크.` : `${p.name} 콜 (+${need}칩).`;
    } else if (type === "allin") {
      const pay = p.chips;
      p.chips = 0; p.bet += pay; st.pot += pay; p.allIn = true; p.acted = true;
      if (p.bet > st.highBet) {
        st.highBet = p.bet;
        st.players.forEach(o => { if (o.id !== p.id && !o.folded && !o.allIn && !o.out) o.acted = false; });
      }
      st.raiseEvent = { ts: Date.now(), name: p.name, by: pay, total: p.bet, allIn: true };
      st.log = `🔥 ${p.name} 올인! (+${pay}칩)`;
    } else if (type === "raise") {
      const need = Math.max(0, st.highBet - p.bet);
      const pay = Math.min(p.chips, need + (addAmt || 2));
      p.chips -= pay; p.bet += pay; st.pot += pay; p.acted = true;
      if (p.chips === 0) p.allIn = true;
      if (p.bet > st.highBet) {
        st.highBet = p.bet;
        st.players.forEach(o => { if (o.id !== p.id && !o.folded && !o.allIn && !o.out) o.acted = false; });
      }
      if ((addAmt || 0) >= 5) st.raiseEvent = { ts: Date.now(), name: p.name, by: addAmt, total: p.bet, allIn: false };
      st.log = `${p.name} +${addAmt}칩 레이즈!`;
    }
    const contenders = st.players.filter(x => !x.out && !x.folded);
    if (contenders.length === 1) {
      contenders[0].chips += st.pot;
      st.phase = "showdown";
      st.winners = [contenders[0].id];
      st.nextAt = Date.now() + 10000;
      st.log = `🏆 전원 포기! ${contenders[0].name} 승리 (+${st.pot}칩)`;
      pushState(st);
      return;
    }
    const needMore = st.players.some(x => !x.out && !x.folded && !x.allIn && (!x.acted || x.bet < st.highBet));
    if (!needMore) { txAdvanceStreet(st); pushState(st); return; }
    st.turnIdx = txNextActor(st, st.turnIdx);
    if (st.turnIdx === -1) txAdvanceStreet(st);
    pushState(st);
  };
  window.txNextRound = function () {
    const st = startTxRound(O.room.state);
    pushState(st);
  };
  function renderTxOnline(st, body) {
    if (st.raiseEvent && st.raiseEvent.ts && st.raiseEvent.ts !== O.lastRaiseTs) {
      O.lastRaiseTs = st.raiseEvent.ts;
      if (st.raiseEvent.allIn) onPlayAllIn();
      else onPlayBigRaise();
      showOnRaiseBanner(st.raiseEvent.name, st.raiseEvent.by, st.raiseEvent.total, st.raiseEvent.allIn);
    }
    const me = st.players.find(p => p.id === O.you);
    const isMyTurn = st.phase === "bet" && st.players[st.turnIdx] && st.players[st.turnIdx].id === O.you;
    const isHost = O.room.host_id === O.you;
    const boardHtml = [0, 1, 2, 3, 4].map(i => {
      const c = st.board[i];
      if (!c) return `<span style="background:rgba(255,255,255,0.05);border:1px dashed rgba(255,255,255,0.2);border-radius:7px;padding:8px 10px;color:#64748b;font-weight:800;">♠</span>`;
      const red = c.s === "♥" || c.s === "♦";
      return `<span style="background:#f8fafc;color:${red ? "#dc2626" : "#0f172a"};border-radius:7px;padding:8px 10px;font-weight:900;font-size:15px;">${txFmtRank(c.r)}${c.s}</span>`;
    }).join("");

    if (st.phase === "gameover") {
      const sorted = [...st.players].sort((a, b) => b.chips - a.chips);
      body.innerHTML = `<div style="background:var(--surface);border:1.5px solid var(--gold);border-radius:16px;padding:18px;text-align:center;">
        <div style="font-size:24px;font-weight:900;color:var(--gold);">🏆 ${sorted[0].name} 최종 우승!</div>
        <div style="margin:12px 0;font-size:13px;color:var(--muted);">${sorted.map((p, i) => `${i + 1}위 ${p.name} (${p.chips}칩)`).join("<br/>")}</div>
        <button class="bar-btn" style="background:var(--gold);color:#111;padding:10px 18px;font-weight:800;" onclick="mpLeaveRoom()">로비로 나가기</button>
      </div>`;
      return;
    }

    body.innerHTML = `
      <div style="background:linear-gradient(135deg,rgba(16,185,129,0.16),rgba(15,23,42,0.95));border:1.5px solid var(--emerald);border-radius:14px;padding:12px;display:flex;justify-content:space-between;align-items:center;">
        <div><div style="font-size:11px;color:var(--muted);">ROUND ${st.round} · ${st.street.toUpperCase()}</div><div style="font-size:22px;font-weight:900;color:var(--gold);">🪙 POT ${st.pot}칩</div></div>
        <div style="text-align:right;font-size:12px;color:var(--muted);">콜 기준 <b style="color:#fff;">${st.highBet}칩</b></div>
      </div>
      <div style="display:flex;gap:6px;justify-content:center;flex-wrap:wrap;background:rgba(0,0,0,0.28);padding:10px;border-radius:12px;">${boardHtml}</div>
      <div style="font-size:12px;color:var(--gold);font-weight:700;">${st.log}</div>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;">
        ${st.players.map(p => {
          const isMe = p.id === O.you;
          const reveal = isMe || (st.phase === "showdown" && !p.folded && !p.out);
          const cards = p.out ? "" : p.hand.map(c => reveal
            ? `<span style="background:#f8fafc;color:${(c.s === "♥" || c.s === "♦") ? "#dc2626" : "#0f172a"};padding:3px 7px;border-radius:5px;font-weight:900;font-size:13px;">${txFmtRank(c.r)}${c.s}</span>`
            : `<span style="background:#1e293b;color:#fbbf24;padding:3px 7px;border-radius:5px;font-size:13px;">?</span>`).join("");
          const myEval = reveal && !p.folded && !p.out ? txEvalBest([...p.hand, ...st.board]).name : "";
          return `<div style="background:var(--surface);border:1.5px solid ${(st.winners || []).includes(p.id) ? "var(--emerald)" : (st.turnIdx === p.idx && st.phase === "bet" ? "var(--gold)" : "var(--border-soft)")};border-radius:12px;padding:9px;opacity:${p.folded || p.out ? 0.5 : 1};">
            <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
              <span>${st.dealerIdx === p.idx ? "🟡" : ""}${p.name}${isMe ? " (나)" : ""}</span>
              <span style="color:var(--gold);">${p.chips}칩</span>
            </div>
            <div style="display:flex;gap:4px;margin:6px 0;">${cards}</div>
            <div style="font-size:11px;color:var(--muted);">${p.out ? "탈락" : p.folded ? "포기" : p.allIn ? "ALL-IN" : `베팅 ${p.bet}칩`} ${myEval ? `· <b style="color:#6ee7b7;">${myEval}</b>` : ""}</div>
          </div>`;
        }).join("")}
      </div>
      <div style="background:var(--surface);border:1px solid var(--border-soft);border-radius:14px;padding:12px;">
        ${st.phase === "showdown" ? (() => {
          const sec = Math.max(0, Math.ceil(((st.nextAt || Date.now() + 10000) - Date.now()) / 1000));
          return isHost
            ? `<button class="bar-btn" style="width:100%;padding:12px;background:var(--gold);color:#111;font-weight:800;" onclick="txNextRound()">다음 라운드 (<span id="auto-next-cd">${sec}</span>초 뒤 자동)</button>`
            : `<div style="text-align:center;font-size:13px;color:var(--gold);font-weight:700;">다음 라운드 준비 중... (<span id="auto-next-cd">${sec}</span>초)</div>`;
        })() : isMyTurn && me ? (() => {
          const need = Math.max(0, st.highBet - me.bet);
          const canCall = Math.min(need, me.chips);
          return `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;">
            <button class="bar-btn" style="padding:10px;background:#7f1d1d;color:#fecaca;" onclick="txBet('fold')">포기</button>
            <button class="bar-btn" style="padding:10px;background:#1e3a5f;color:#bae6fd;" onclick="txBet('call')">${need === 0 ? "체크" : `콜 (+${canCall})`}</button>
            <button class="bar-btn" style="padding:10px;background:#065f46;color:#6ee7b7;" onclick="txBet('raise',2)">+2 레이즈</button>
            <button class="bar-btn" style="padding:10px;background:var(--gold);color:#111;font-weight:800;" onclick="txBet('raise',5)">✨ +5</button>
            <button class="bar-btn" style="padding:10px;background:var(--gold);color:#111;font-weight:800;" onclick="txBet('raise',10)">✨ +10</button>
            <button class="bar-btn" style="padding:10px;background:#991b1b;color:#fff;font-weight:800;" onclick="txBet('allin')">🔥 올인</button>
          </div>`;
        })() : `<div style="text-align:center;font-size:12px;color:var(--muted);">${st.players[st.turnIdx] ? st.players[st.turnIdx].name : "상대"} 차례 진행 중...</div>`}
      </div>
    `;
  }

  // ================= 6. GRADATION ONLINE (1:1 OFFICIAL RULES) =================
  const GR_SHADE_IDX = [0, 1, 2, 3, 2, 1, 0];
  const GR_BARRELS = [
    { bg: "#111827", fg: "#f8fafc", label: "⬛ 검정" },
    { bg: "#475569", fg: "#f8fafc", label: "🩶 회색" },
    { bg: "#94a3b8", fg: "#0f172a", label: "◽ 밝음" },
    { bg: "#f8fafc", fg: "#0f172a", label: "⬜ 흰색" }
  ];
  let grDraft = [0, 1, 2, 4, 6, 8, 9];

  function grIsValid(arr) {
    if (arr.reduce((a, b) => a + b, 0) > 30) return false;
    const cnt = {};
    for (let i = 0; i < 7; i++) {
      if (arr[i] < 0 || arr[i] > 9) return false;
      if (i < 6 && arr[i] > arr[i + 1]) return false;
      cnt[arr[i]] = (cnt[arr[i]] || 0) + 1;
      if (cnt[arr[i]] > 2) return false;
    }
    return true;
  }
  function initOnlineGR(roomPlayers) {
    return {
      phase: "setup",
      round: 1,
      leadIdx: Math.random() < 0.5 ? 0 : 1,
      players: roomPlayers.slice(0, 2).map((p, idx) => ({
        id: p.id, name: p.name, idx, nums: null, used: [false, false, false, false, false, false, false], pick: null, wins: 0
      })),
      lastDuel: null,
      log: "양쪽 모두 0~9 큐브(각 2개) 7개를 오름차순(합 30 이하)으로 배치해 주세요!"
    };
  }
  window.grDraftAdj = function (idx, d) {
    grDraft[idx] = Math.max(0, Math.min(9, grDraft[idx] + d));
    renderOnline();
  };
  window.grDraftRand = function () {
    const presets = [[0, 1, 2, 3, 7, 8, 9], [1, 1, 2, 2, 7, 8, 9], [0, 1, 1, 3, 8, 8, 9], [0, 0, 1, 3, 8, 9, 9]];
    grDraft = [...presets[Math.floor(Math.random() * presets.length)]];
    renderOnline();
  };
  window.grSubmitSetup = function () {
    if (!grIsValid(grDraft)) return alertMsg("0~9 사이, 같은 숫자 최대 2개, 오름차순, 합계 30 이하를 맞춰 주세요!");
    const st = O.room.state;
    const me = st.players.find(p => p.id === O.you);
    if (!me) return;
    me.nums = [...grDraft];
    if (st.players.every(p => Array.isArray(p.nums))) {
      st.phase = "play";
      st.log = `배치 완료! ${st.players[st.leadIdx].name}님이 1라운드 선입니다.`;
    } else {
      st.log = `${me.name} 배치 완료! 상대를 기다리는 중...`;
    }
    pushState(st);
  };
  window.grPickBarrel = function (idx) {
    const st = O.room.state;
    if (st.phase !== "play") return;
    const me = st.players.find(p => p.id === O.you);
    if (!me || me.used[idx] || me.pick !== null) return;
    const leadP = st.players[st.leadIdx];
    const followP = st.players[1 - st.leadIdx];
    if (leadP.pick === null && me.id !== leadP.id) return alertMsg("선 플레이어가 먼저 통을 낼 때까지 기다려 주세요!");
    me.pick = idx;
    if (leadP.pick !== null && followP.pick !== null) {
      const p0 = st.players[0], p1 = st.players[1];
      const v0 = p0.nums[p0.pick], v1 = p1.nums[p1.pick];
      const sh0 = GR_SHADE_IDX[p0.pick], sh1 = GR_SHADE_IDX[p1.pick];
      p0.used[p0.pick] = true; p1.used[p1.pick] = true;
      let res = "무승부 (선 유지)";
      if (v0 > v1) { p0.wins++; st.leadIdx = 0; res = `${p0.name} 1점! (다음 선)`; }
      else if (v1 > v0) { p1.wins++; st.leadIdx = 1; res = `${p1.name} 1점! (다음 선)`; }
      st.lastDuel = { round: st.round, v0, sh0, v1, sh1, res };
      st.log = `R${st.round}: ${p0.name}(${v0}) vs ${p1.name}(${v1}) → ${res}`;
      p0.pick = null; p1.pick = null;
      const left = 7 - st.round;
      const clinched = Math.abs(p0.wins - p1.wins) > left;
      if (st.round >= 7 || clinched) {
        if (p0.wins === p1.wins) {
          st.phase = "setup"; st.round = 1; st.lastDuel = null;
          p0.nums = null; p1.nums = null; p0.wins = 0; p1.wins = 0;
          p0.used = [false,false,false,false,false,false,false]; p1.used = [false,false,false,false,false,false,false];
          st.log = "🤝 7R 동점! 규정에 따라 새로 배치해 재대결합니다!";
        } else {
          st.phase = "gameover";
        }
      } else {
        st.round += 1;
      }
    } else {
      const sh = GR_BARRELS[GR_SHADE_IDX[idx]].label;
      st.log = `선(${me.name})이 [${sh}] 통을 냈습니다! 상대가 대응할 차례입니다.`;
    }
    pushState(st);
  };
  function renderGrOnline(st, body) {
    const me = st.players.find(p => p.id === O.you);
    const opp = st.players.find(p => p.id !== O.you);
    if (st.phase === "gameover") {
      const w = st.players[0].wins > st.players[1].wins ? `🏆 ${st.players[0].name} 승리!` : `🏆 ${st.players[1].name} 승리!`;
      body.innerHTML = `<div style="background:var(--surface);border:1.5px solid var(--gold);border-radius:16px;padding:18px;text-align:center;">
        <div style="font-size:24px;font-weight:900;color:var(--gold);">${w}</div>
        <div style="margin:10px 0;font-size:14px;">${st.players[0].name} ${st.players[0].wins}점 : ${st.players[1].wins}점 ${st.players[1].name}</div>
        <button class="bar-btn" style="background:var(--gold);color:#111;padding:10px 18px;font-weight:800;" onclick="mpLeaveRoom()">로비로 나가기</button>
      </div>`;
      return;
    }
    if (st.phase === "setup") {
      if (me && Array.isArray(me.nums)) {
        body.innerHTML = `<div style="background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:18px;text-align:center;">
          <div style="font-size:15px;font-weight:800;color:#c7d2fe;">✅ 내 배치 완료!</div>
          <div style="font-size:13px;color:var(--muted);margin-top:6px;">상대방이 숫자를 배치할 때까지 기다리는 중...</div>
        </div>`;
        return;
      }
      const sum = grDraft.reduce((a, b) => a + b, 0);
      const ok = grIsValid(grDraft);
      body.innerHTML = `<div style="background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:14px;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;"><strong style="color:#c7d2fe;">🔢 0~9 큐브 7개 배치 (각 2개)</strong><span style="font-weight:800;color:${sum <= 30 ? "#34d399" : "#f87171"};">합 ${sum} / 30</span></div>
        <div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;">
          ${grDraft.map((v, i) => { const sh = GR_BARRELS[GR_SHADE_IDX[i]]; return `<div style="display:flex;flex-direction:column;align-items:center;gap:3px;">
            <button class="bar-btn" style="width:100%;padding:4px 0;" onclick="grDraftAdj(${i},1)">+</button>
            <div style="width:100%;padding:8px 0;border-radius:8px;background:${sh.bg};color:${sh.fg};text-align:center;font-weight:900;border:1px solid rgba(255,255,255,0.2);">${v}</div>
            <button class="bar-btn" style="width:100%;padding:4px 0;" onclick="grDraftAdj(${i},-1)">-</button>
          </div>`; }).join("")}
        </div>
        <div style="display:flex;gap:8px;">
          <button class="bar-btn" style="flex:1;padding:10px;" onclick="grDraftRand()">🎲 랜덤</button>
          <button class="bar-btn" style="flex:1.5;padding:10px;background:#6366f1;color:#fff;font-weight:800;" ${ok ? "" : "disabled"} onclick="grSubmitSetup()">✅ 배치 완료</button>
        </div>
      </div>`;
      return;
    }
    const leadP = st.players[st.leadIdx];
    const isMyTurn = (leadP.pick === null && me && me.id === leadP.id) || (leadP.pick !== null && me && me.id !== leadP.id && me.pick === null);
    const remByShade = [0, 0, 0, 0];
    if (opp) for (let i = 0; i < 7; i++) if (!opp.used[i]) remByShade[GR_SHADE_IDX[i]]++;
    const d = st.lastDuel;
    body.innerHTML = `
      <div style="background:var(--surface);border:1.5px solid #818cf8;border-radius:14px;padding:12px;display:flex;justify-content:space-between;align-items:center;">
        <div><strong>${me ? me.name : "나"}${leadP.id === O.you ? " (선)" : ""}</strong> <b style="color:#34d399;">${me ? me.wins : 0}점</b></div>
        <div style="font-weight:900;color:#c7d2fe;">ROUND ${st.round} / 7</div>
        <div><strong>${opp ? opp.name : "상대"}${opp && leadP.id === opp.id ? " (선)" : ""}</strong> <b style="color:#fbbf24;">${opp ? opp.wins : 0}점</b></div>
      </div>
      <div style="font-size:12px;color:var(--gold);font-weight:700;">${st.log}</div>
      ${opp ? `<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;">
        ${GR_BARRELS.map((sh, sIdx) => `<div style="padding:7px 4px;border-radius:8px;background:${sh.bg};color:${sh.fg};text-align:center;font-size:11px;font-weight:800;border:1px solid rgba(255,255,255,0.2);">${sh.label}<br/>남음 ${remByShade[sIdx]}</div>`).join("")}
      </div>` : ""}
      ${leadP.pick !== null && opp && leadP.id === opp.id ? `<div style="background:rgba(251,191,36,0.12);border:1.5px solid #fbbf24;border-radius:12px;padding:10px;text-align:center;font-size:13px;">선(${opp.name})이 <b>${GR_BARRELS[GR_SHADE_IDX[leadP.pick]].label}</b> 통을 냈어요! 대응할 통을 고르세요.</div>` : (d ? `<div style="background:rgba(255,255,255,0.05);border-radius:12px;padding:10px;text-align:center;font-size:13px;">직전 R${d.round}: ${st.players[0].name}(<b>${d.v0}</b>) vs ${st.players[1].name}(<b>${d.v1}</b>) → <b style="color:var(--gold);">${d.res}</b></div>` : "")}
      ${me ? `<div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;">
        ${me.nums.map((v, i) => { const sh = GR_BARRELS[GR_SHADE_IDX[i]]; return `<button class="bar-btn" style="padding:10px 2px;border-radius:8px;background:${sh.bg};color:${sh.fg};opacity:${me.used[i] ? 0.25 : 1};border:${me.pick === i ? "2px solid #fbbf24" : "1px solid rgba(255,255,255,0.2)"};font-weight:900;" ${me.used[i] || !isMyTurn ? "disabled" : ""} onclick="grPickBarrel(${i})">${i + 1}통<br/>${v}</button>`; }).join("")}
      </div>` : ""}
    `;
  }

  // Auto-advance timer for round transitions (10s host AFK fallback)
  O.autoTimer = setInterval(() => {
    if (!O.room || O.room.status !== "playing") return;
    const st = O.room.state;
    if (!st || !st.nextAt) return;
    const waitingNext = (O.room.game === "hs" && st.phase === "showdown") || (O.room.game === "hw" && st.stage === "round_result") || (O.room.game === "ip" && st.phase === "showdown") || (O.room.game === "tx" && st.phase === "showdown");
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
      else if (O.room.game === "tx") txNextRound();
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
