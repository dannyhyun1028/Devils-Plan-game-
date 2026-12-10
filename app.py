import hashlib
import json
import math
import os
import random
import re
import sqlite3
import string
import time
import urllib.parse
import urllib.request
from flask import Flask, jsonify, request, send_from_directory

app = Flask(__name__, static_folder=".", static_url_path="")


@app.after_request
def add_cors_headers(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, X-User"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


@app.before_request
def handle_options_preflight():
    if request.method == "OPTIONS":
        return ("", 204)


@app.get("/")
def index():
    return send_from_directory(".", "index.html")


def compute_app_version():
    h = hashlib.sha256()
    for fn in ("index.html", "games.js", "online.js", "app.py"):
        p = os.path.join(os.path.dirname(__file__), fn)
        if os.path.exists(p):
            with open(p, "rb") as f:
                h.update(f.read())
    return h.hexdigest()[:12]


APP_VERSION = compute_app_version()

DB_PATH = os.path.join(os.environ.get("DATA_DIR", "."), "arcade.db")


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=8)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS rooms (
            code TEXT PRIMARY KEY,
            game TEXT NOT NULL,
            host_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'waiting',
            max_players INTEGER NOT NULL DEFAULT 2,
            players_json TEXT NOT NULL,
            state_json TEXT NOT NULL DEFAULT '{}',
            chat_json TEXT NOT NULL DEFAULT '[]',
            version INTEGER NOT NULL DEFAULT 1,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
        """
    )
    try:
        conn.execute("ALTER TABLE rooms ADD COLUMN chat_json TEXT NOT NULL DEFAULT '[]'")
    except sqlite3.OperationalError:
        pass
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS word_cache (
            word TEXT PRIMARY KEY,
            profile_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS sim_cache (
            pair_key TEXT PRIMARY KEY,
            result_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS learned_assoc (
            pair_key TEXT PRIMARY KEY,
            hits INTEGER NOT NULL DEFAULT 1,
            boost REAL NOT NULL DEFAULT 0.0,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
        """
    )
    conn.execute("DELETE FROM rooms WHERE updated_at < strftime('%s','now') - 600")
    conn.commit()
    return conn


def current_user():
    return request.headers.get("X-User", "owner-local")


def serialize_room(row):
    players = json.loads(row["players_json"])
    chat = json.loads(row["chat_json"]) if "chat_json" in row.keys() and row["chat_json"] else []
    return {
        "code": row["code"],
        "game": row["game"],
        "host_id": row["host_id"],
        "status": row["status"],
        "max_players": row["max_players"],
        "players": players,
        "state": json.loads(row["state_json"]),
        "chat": chat,
        "version": row["version"],
    }


@app.get("/api/version")
def get_version():
    return jsonify(ok=True, app_version=APP_VERSION)


@app.get("/api/load")
def load():
    conn = get_db()
    rows = conn.execute(
        "SELECT code, game, host_id, status, max_players, players_json, version "
        "FROM rooms WHERE status IN ('waiting', 'playing') "
        "ORDER BY updated_at DESC LIMIT 20"
    ).fetchall()
    conn.close()
    rooms = []
    for r in rows:
        pl = json.loads(r["players_json"])
        rooms.append(
            {
                "code": r["code"],
                "game": r["game"],
                "status": r["status"],
                "max_players": r["max_players"],
                "players": [{"name": p.get("name", "플레이어")} for p in pl],
                "version": r["version"],
            }
        )
    return jsonify(ok=True, app_version=APP_VERSION, rooms=rooms)


@app.post("/api/room/create")
def create_room():
    data = request.get_json(silent=True) or {}
    game = data.get("game", "hs")
    if game not in ("hs", "hw", "cl", "ip", "tx", "gr"):
        return jsonify(ok=False, error="invalid_game"), 400
    name = (data.get("name") or "플레이어").strip()[:12] or "플레이어"
    default_max = 6 if game == "tx" else (5 if game == "hs" else 2)
    max_p = int(data.get("max_players") or default_max)
    uid = current_user()

    conn = get_db()
    code = ""
    for _ in range(20):
        cand = "".join(random.choices("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", k=4))
        exists = conn.execute("SELECT 1 FROM rooms WHERE code=?", (cand,)).fetchone()
        if not exists:
            code = cand
            break
    if not code:
        conn.close()
        return jsonify(ok=False, error="code_exhausted"), 500

    players = [{"id": uid, "name": name}]
    conn.execute(
        "INSERT INTO rooms (code, game, host_id, status, max_players, players_json, state_json, version) "
        "VALUES (?, ?, ?, 'waiting', ?, ?, '{}', 1)",
        (code, game, uid, max_p, json.dumps(players, ensure_ascii=False)),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    conn.close()
    return jsonify(ok=True, you=uid, room=serialize_room(row))


@app.post("/api/room/join")
def join_room():
    data = request.get_json(silent=True) or {}
    code = (data.get("code") or "").strip().upper()
    name = (data.get("name") or "게스트").strip()[:12] or "게스트"
    uid = current_user()

    conn = get_db()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    if not row:
        conn.close()
        return jsonify(ok=False, error="not_found"), 404

    players = json.loads(row["players_json"])
    existing = next((p for p in players if p["id"] == uid), None)
    if not existing:
        if len(players) >= row["max_players"]:
            conn.close()
            return jsonify(ok=False, error="room_full"), 400
        if row["status"] != "waiting":
            conn.close()
            return jsonify(ok=False, error="already_started"), 400
        players.append({"id": uid, "name": name})
        conn.execute(
            "UPDATE rooms SET players_json=?, version=version+1, updated_at=strftime('%s','now') WHERE code=?",
            (json.dumps(players, ensure_ascii=False), code),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()

    conn.close()
    return jsonify(ok=True, you=uid, room=serialize_room(row))


@app.get("/api/room/<code>")
def get_room(code):
    code = code.strip().upper()
    uid = current_user()
    conn = get_db()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    conn.close()
    if not row:
        return jsonify(ok=False, error="not_found"), 404
    return jsonify(ok=True, you=uid, room=serialize_room(row))


@app.post("/api/room/<code>/update")
def update_room(code):
    code = code.strip().upper()
    data = request.get_json(silent=True) or {}
    uid = current_user()
    conn = get_db()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    if not row:
        conn.close()
        return jsonify(ok=False, error="not_found"), 404

    players = json.loads(row["players_json"])
    if not any(p["id"] == uid for p in players):
        conn.close()
        return jsonify(ok=False, error="not_in_room"), 403

    new_status = data.get("status", row["status"])
    new_state = data.get("state")
    state_str = json.dumps(new_state, ensure_ascii=False) if new_state is not None else row["state_json"]

    conn.execute(
        "UPDATE rooms SET status=?, state_json=?, version=version+1, updated_at=strftime('%s','now') WHERE code=?",
        (new_status, state_str, code),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    conn.close()
    return jsonify(ok=True, you=uid, room=serialize_room(row))


@app.post("/api/room/<code>/chat")
def chat_room(code):
    code = code.strip().upper()
    data = request.get_json(silent=True) or {}
    text = (data.get("text") or "").strip()[:140]
    if not text:
        return jsonify(ok=False, error="empty"), 400
    uid = current_user()
    conn = get_db()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    if not row:
        conn.close()
        return jsonify(ok=False, error="not_found"), 404

    players = json.loads(row["players_json"])
    me = next((p for p in players if p["id"] == uid), None)
    if not me:
        conn.close()
        return jsonify(ok=False, error="not_in_room"), 403

    chat = json.loads(row["chat_json"]) if "chat_json" in row.keys() and row["chat_json"] else []
    chat.append({"uid": uid, "name": me["name"], "text": text})
    chat = chat[-60:]
    conn.execute(
        "UPDATE rooms SET chat_json=?, version=version+1, updated_at=strftime('%s','now') WHERE code=?",
        (json.dumps(chat, ensure_ascii=False), code),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
    conn.close()
    return jsonify(ok=True, you=uid, room=serialize_room(row))


# ── Hidden Word: Live 3-Axis Semantic Similarity AI ─────────────────────────

_WIKI_HEADERS = {"User-Agent": "DevilsPlanHiddenWord/1.0 (https://devils-plan-game-1.onrender.com)"}
_STOPWORDS = {
    "있는", "하는", "한다", "이다", "것을", "있다", "또는", "에서", "으로", "부터",
    "까지", "대한", "위해", "통해", "영어", "한국어", "말한다", "가리킨다", "등이", "된다",
}


def _api_get_json(base_url, params, timeout=4.5):
    url = base_url + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers=_WIKI_HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _ko_tokens(text):
    toks = re.findall(r"[가-힣a-zA-Z0-9]{2,}", (text or "").lower())
    return [t for t in toks if t not in _STOPWORDS]


def _get_word_profile(conn, word):
    now = int(time.time())
    row = conn.execute(
        "SELECT profile_json, updated_at FROM word_cache WHERE word=?", (word,)
    ).fetchone()
    if row and (now - row["updated_at"]) < 86400:
        return json.loads(row["profile_json"])

    profile = {"word": word, "title": word, "extract": "", "cats": [], "links": [], "hits": 0, "wikt": ""}
    try:
        d = _api_get_json(
            "https://ko.wikipedia.org/w/api.php",
            {
                "action": "query",
                "titles": word,
                "prop": "extracts|categories|links",
                "exintro": 1,
                "explaintext": 1,
                "cllimit": 30,
                "pllimit": 50,
                "redirects": 1,
                "format": "json",
            },
        )
        pages = d.get("query", {}).get("pages", {})
        p = next(iter(pages.values()), {})
        if "missing" not in p:
            profile["title"] = p.get("title", word)
            profile["extract"] = (p.get("extract") or "")[:1200]
            profile["cats"] = [
                c["title"].replace("분류:", "")
                for c in p.get("categories", [])
                if not any(
                    x in c["title"]
                    for x in ("토막글", "위키데이터", "인용한", "영어 표기", "문단에", "모든 ", "관리")
                )
            ]
            profile["links"] = [l["title"] for l in p.get("links", [])]
    except Exception:
        pass

    try:
        s = _api_get_json(
            "https://ko.wikipedia.org/w/api.php",
            {
                "action": "query",
                "list": "search",
                "srsearch": f'"{word}"',
                "srlimit": 1,
                "format": "json",
            },
        )
        profile["hits"] = s.get("query", {}).get("searchinfo", {}).get("totalhits", 0)
    except Exception:
        pass

    try:
        w = _api_get_json(
            "https://ko.wiktionary.org/w/api.php",
            {
                "action": "query",
                "titles": word,
                "prop": "extracts",
                "explaintext": 1,
                "redirects": 1,
                "format": "json",
            },
        )
        wpages = w.get("query", {}).get("pages", {})
        wp = next(iter(wpages.values()), {})
        if "missing" not in wp:
            profile["wikt"] = (wp.get("extract") or "")[:900]
    except Exception:
        pass

    conn.execute(
        "INSERT OR REPLACE INTO word_cache (word, profile_json, updated_at) VALUES (?, ?, ?)",
        (word, json.dumps(profile, ensure_ascii=False), now),
    )
    conn.commit()
    return profile


def _compute_live_similarity(target, guess):
    t = (target or "").strip()
    g = (guess or "").strip()
    if not t or not g:
        return {"similarity": 0.0, "source": "live", "breakdown": {"semantic": 0, "cooccurrence": 0, "relational": 0}}
    if t == g:
        return {"similarity": 100.0, "source": "live", "breakdown": {"semantic": 100, "cooccurrence": 100, "relational": 100}}

    pair_key = "|".join(sorted([t, g]))
    conn = get_db()
    now = int(time.time())
    cached = conn.execute(
        "SELECT result_json, updated_at FROM sim_cache WHERE pair_key=?", (pair_key,)
    ).fetchone()
    if cached and (now - cached["updated_at"]) < 86400:
        conn.close()
        return json.loads(cached["result_json"])

    pa = _get_word_profile(conn, t)
    pb = _get_word_profile(conn, g)

    both = 0
    try:
        s = _api_get_json(
            "https://ko.wikipedia.org/w/api.php",
            {
                "action": "query",
                "list": "search",
                "srsearch": f'"{t}" "{g}"',
                "srlimit": 1,
                "format": "json",
            },
        )
        both = s.get("query", {}).get("searchinfo", {}).get("totalhits", 0)
    except Exception:
        pass

    # 1. Semantic Distance (사전적 정의·유의어·범주 겹침)
    ta = set(_ko_tokens(pa["extract"] + " " + pa["wikt"] + " " + " ".join(pa["cats"])))
    tb = set(_ko_tokens(pb["extract"] + " " + pb["wikt"] + " " + " ".join(pb["cats"])))
    jac = len(ta & tb) / max(1.0, math.sqrt(max(1, len(ta)) * max(1, len(tb))))
    cat_ov = len(set(pa["cats"]) & set(pb["cats"]))
    sem = min(1.0, jac * 3.0 + cat_ov * 0.18)

    # 2. Contextual Co-occurrence (실제 문서 공출현 빈도 + 상호 언급)
    ochiai = both / max(1.0, math.sqrt(max(1, pa["hits"]) * max(1, pb["hits"])))
    cooc = min(1.0, math.sqrt(ochiai) * 1.8)
    if t in pb["extract"] or g in pa["extract"] or t in pb["wikt"] or g in pa["wikt"]:
        cooc = max(cooc, 0.85)

    # 3. Relational Structure (상·하위 개념, 리다이렉트, 대립·연결 링크, 포함어)
    rel = 0.0
    if pa["title"] == pb["title"] and pa["extract"] and pb["extract"]:
        rel = 1.0
    elif t in pb["cats"] or g in pa["cats"] or pa["title"] in pb["cats"] or pb["title"] in pa["cats"]:
        rel = 0.92
    elif t in pb["links"] or g in pa["links"] or pa["title"] in pb["links"] or pb["title"] in pa["links"]:
        rel = 0.82
    elif t in g or g in t:
        rel = 0.92
    if t in pb["extract"][:150] or g in pa["extract"][:150]:
        rel = max(rel, 0.88)

    raw = 0.40 * sem + 0.35 * cooc + 0.25 * rel

    # Server-side continuous learning boost from past player hints & guesses
    learned = conn.execute(
        "SELECT hits, boost FROM learned_assoc WHERE pair_key=?", (pair_key,)
    ).fetchone()
    learn_bonus = min(0.14, float(learned["boost"])) if learned else 0.0
    eff_raw = min(1.0, raw + learn_bonus)

    # Calibrated generous curve so strong semantic/co-occurrence/category words cross 95% easily
    if rel >= 0.99:
        sim = 98.5
    elif eff_raw >= 0.48:
        sim = 95.0 + min(3.9, (eff_raw - 0.48) * 10.0)
    elif eff_raw >= 0.32:
        sim = 84.0 + (eff_raw - 0.32) / 0.16 * 10.9
    elif eff_raw >= 0.16:
        sim = 60.0 + (eff_raw - 0.16) / 0.16 * 23.9
    else:
        sim = 28.0 + (eff_raw / 0.16) * 32.0

    # Record & reinforce strong associations in learned_assoc so the server learns continuously
    if source_ok := (bool(pa["extract"] or pb["extract"] or pa["wikt"] or pb["wikt"] or both > 0)):
        if eff_raw >= 0.42:
            new_hits = (learned["hits"] + 1) if learned else 1
            new_boost = min(0.14, (learned["boost"] + 0.015) if learned else 0.015)
            conn.execute(
                "INSERT OR REPLACE INTO learned_assoc (pair_key, hits, boost, updated_at) VALUES (?, ?, ?, ?)",
                (pair_key, new_hits, new_boost, now),
            )

    # If neither Wikipedia nor Wiktionary returned any text, fall back to deterministic hash
    if not source_ok:
        h = int(hashlib.md5(pair_key.encode("utf-8")).hexdigest()[:8], 16)
        sim = 18.0 + (h % 39) + ((h >> 3) % 10) / 10.0
        source = "fallback"
    else:
        source = "live"

    result = {
        "similarity": round(min(98.9, max(5.0, sim)), 1),
        "source": source,
        "breakdown": {
            "semantic": round(sem * 100),
            "cooccurrence": round(cooc * 100),
            "relational": round(rel * 100),
        },
    }
    conn.execute(
        "INSERT OR REPLACE INTO sim_cache (pair_key, result_json, updated_at) VALUES (?, ?, ?)",
        (pair_key, json.dumps(result, ensure_ascii=False), now),
    )
    conn.commit()
    conn.close()
    return result


@app.post("/api/hw/similarity")
def hw_similarity():
    data = request.get_json(silent=True) or {}
    target = (data.get("target") or "").strip()
    guess = (data.get("guess") or "").strip()
    if not target or not guess:
        return jsonify(ok=False, error="missing_words"), 400
    res = _compute_live_similarity(target, guess)
    return jsonify(ok=True, **res)


@app.post("/api/hw/learn")
def hw_learn():
    data = request.get_json(silent=True) or {}
    target = (data.get("target") or "").strip()
    word = (data.get("word") or "").strip()
    if not target or not word or target == word:
        return jsonify(ok=False, error="invalid"), 400
    pair_key = "|".join(sorted([target, word]))
    now = int(time.time())
    conn = get_db()
    row = conn.execute("SELECT hits, boost FROM learned_assoc WHERE pair_key=?", (pair_key,)).fetchone()
    hits = (row["hits"] + 1) if row else 1
    boost = min(0.14, (row["boost"] + 0.025) if row else 0.025)
    conn.execute(
        "INSERT OR REPLACE INTO learned_assoc (pair_key, hits, boost, updated_at) VALUES (?, ?, ?, ?)",
        (pair_key, hits, boost, now),
    )
    conn.execute("DELETE FROM sim_cache WHERE pair_key=?", (pair_key,))
    conn.commit()
    conn.close()
    return jsonify(ok=True, hits=hits, boost=round(boost, 3))
