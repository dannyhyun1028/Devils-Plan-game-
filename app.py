import json
import os
import random
import sqlite3
import string
from flask import Flask, jsonify, request, send_from_directory

app = Flask(__name__, static_folder=".", static_url_path="")

@app.get("/")
def index():
    return send_from_directory(".", "index.html")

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
            version INTEGER NOT NULL DEFAULT 1,
            updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
        )
        """
    )
    conn.commit()
    return conn


def current_user():
    return request.headers.get("X-User", "owner-local")


def serialize_room(row):
    players = json.loads(row["players_json"])
    return {
        "code": row["code"],
        "game": row["game"],
        "host_id": row["host_id"],
        "status": row["status"],
        "max_players": row["max_players"],
        "players": players,
        "state": json.loads(row["state_json"]),
        "version": row["version"],
    }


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
    return jsonify(ok=True, rooms=rooms)


@app.post("/api/room/create")
def create_room():
    data = request.get_json(silent=True) or {}
    game = data.get("game", "hs")
    if game not in ("hs", "hw", "cl"):
        return jsonify(ok=False, error="invalid_game"), 400
    name = (data.get("name") or "도하").strip()[:12] or "도하"
    max_p = int(data.get("max_players") or (5 if game == "hs" else 2))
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
