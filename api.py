import os
import re
import json
import html
import hmac
import hashlib
import base64
import asyncio
import collections
import time
import difflib
from urllib.parse import parse_qsl, urljoin, urlparse
from typing import Optional
from contextlib import asynccontextmanager

import asyncpg
import httpx
from fastapi import FastAPI, Header, HTTPException, Depends, Query, Request, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from dotenv import load_dotenv

load_dotenv()

BOT_TOKEN = os.getenv("BOT_TOKEN", "").strip()
REQUIRED_CHANNEL = "@EvuMusic"
_subscription_cache = {}
_SUBSCRIPTION_CACHE_TTL = 10  # короткий кеш, чтобы не дергать Telegram на каждый запрос
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
ENABLE_MUZOFOND = os.getenv("MUZOFOND", "1") == "1"
ENABLE_YANDEX = os.getenv("YANDEX", "1") == "1"
ENABLE_SOUNDCLOUD = os.getenv("SOUNDCLOUD", "1") == "1"
# Audius read-only API: works without user registration or an API token.
ENABLE_AUDIUS = os.getenv("AUDIUS", "1") == "1"
AUDIUS_API = "https://api.audius.co/v1"
AUDIUS_API_FALLBACK = "https://discoveryprovider.audius.co/v1"
YM_TOKEN = os.getenv("YM_TOKEN", "").strip()
PROXY_SECRET = os.getenv("PROXY_SECRET", "evu-music-proxy-secret").encode()
DEFAULT_SC_CLIENT_ID = "nIjtjiYnjkOhMyh5xrbqEW12DxeJVnic"
SC_CLIENT_ID = (os.getenv("SC_CLIENT_ID", "") or DEFAULT_SC_CLIENT_ID).strip()
SC_API = "https://api-v2.soundcloud.com"
ITUNES_API = "https://itunes.apple.com"
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

pool: Optional[asyncpg.Pool] = None
_http: Optional[httpx.AsyncClient] = None

# Кеши (TTL, автоматическая очистка)
_search_cache = {}
_album_cache = {}
_album_search_cache = {}
_sc_resolve_cache = {}
_sc_resolve_inflight = {}
_SC_RESOLVE_TTL = 300  # SoundCloud CDN URLs may expire; refresh at least every 5 minutes.

def _sc_cache_get(sc_id):
    key = str(sc_id)
    entry = _sc_resolve_cache.get(key)
    if not entry:
        return None
    cached_at = float(entry.get("_cached_at", 0) or 0)
    if not cached_at or time.time() - cached_at > _SC_RESOLVE_TTL:
        _sc_resolve_cache.pop(key, None)
        return None
    return entry
_ym_link_cache = {}

_CACHE_TTL = 900        # 15 минут
_CACHE_MAX = 600        # максимум записей на кеш

def _cache_get(cache, key):
    ent = cache.get(key)
    if not ent: return None
    ts, val = ent
    if time.time() - ts > _CACHE_TTL:
        cache.pop(key, None)
        return None
    return val

def _cache_put(cache, key, val):
    if len(cache) >= _CACHE_MAX:
        # выкидываем ~10% самых старых записей
        stale = sorted(cache.items(), key=lambda kv: kv[1][0])[:max(1, _CACHE_MAX // 10)]
        for k, _ in stale: cache.pop(k, None)
    cache[key] = (time.time(), val)

@asynccontextmanager
async def lifespan(app: FastAPI):
    global pool, _http
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL environment variable is missing")
    pool = await asyncpg.create_pool(DATABASE_URL, min_size=1, max_size=10)
    
    async with pool.acquire() as conn:
        await conn.execute("""
            CREATE TABLE IF NOT EXISTS favorites (
              user_id BIGINT NOT NULL, track_id TEXT NOT NULL, title TEXT NOT NULL,
              artist TEXT, duration TEXT, cover TEXT, source TEXT, preview TEXT,
              added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (user_id, track_id)
            );
            ALTER TABLE favorites ADD COLUMN IF NOT EXISTS preview TEXT;
            ALTER TABLE favorites ADD COLUMN IF NOT EXISTS cover TEXT;
            ALTER TABLE favorites ADD COLUMN IF NOT EXISTS source TEXT;

            CREATE TABLE IF NOT EXISTS library_tracks (
              id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL, track_id TEXT NOT NULL,
              title TEXT NOT NULL, artist TEXT, duration TEXT, cover TEXT, source TEXT, preview TEXT,
              added_at TIMESTAMPTZ DEFAULT now(), UNIQUE (user_id, track_id)
            );
            ALTER TABLE library_tracks ADD COLUMN IF NOT EXISTS preview TEXT;

            CREATE TABLE IF NOT EXISTS playlists (
              id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL, title TEXT NOT NULL,
              created_at TIMESTAMPTZ DEFAULT now()
            );

            CREATE TABLE IF NOT EXISTS playlist_tracks (
              playlist_id BIGINT NOT NULL, track_id TEXT NOT NULL, title TEXT NOT NULL,
              artist TEXT, duration TEXT, cover TEXT, source TEXT, preview TEXT,
              position INT DEFAULT 0, added_at TIMESTAMPTZ DEFAULT now(),
              PRIMARY KEY (playlist_id, track_id)
            );
            ALTER TABLE playlist_tracks ADD COLUMN IF NOT EXISTS preview TEXT;

            CREATE TABLE IF NOT EXISTS community_profiles (
              user_id BIGINT PRIMARY KEY,
              xp INTEGER NOT NULL DEFAULT 0,
              streak INTEGER NOT NULL DEFAULT 0,
              last_active_on DATE,
              created_at TIMESTAMPTZ DEFAULT now(),
              updated_at TIMESTAMPTZ DEFAULT now()
            );

            CREATE TABLE IF NOT EXISTS community_daily_actions (
              user_id BIGINT NOT NULL,
              action_date DATE NOT NULL DEFAULT CURRENT_DATE,
              action_type TEXT NOT NULL,
              payload TEXT,
              created_at TIMESTAMPTZ DEFAULT now(),
              PRIMARY KEY (user_id, action_date, action_type)
            );

            CREATE TABLE IF NOT EXISTS community_xp_log (
              id BIGSERIAL PRIMARY KEY,
              user_id BIGINT NOT NULL,
              amount INTEGER NOT NULL,
              reason TEXT NOT NULL,
              created_at TIMESTAMPTZ DEFAULT now()
            );

            CREATE TABLE IF NOT EXISTS community_referrals (
              referred_user_id BIGINT PRIMARY KEY,
              referrer_user_id BIGINT NOT NULL,
              created_at TIMESTAMPTZ DEFAULT now()
            );

            CREATE INDEX IF NOT EXISTS idx_community_profiles_xp ON community_profiles(xp DESC);
            CREATE INDEX IF NOT EXISTS idx_community_referrals_referrer ON community_referrals(referrer_user_id);
            CREATE INDEX IF NOT EXISTS idx_community_xp_log_user ON community_xp_log(user_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS evu_ai_usage (
              id BIGSERIAL PRIMARY KEY,
              user_id BIGINT NOT NULL,
              created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
            CREATE INDEX IF NOT EXISTS idx_evu_ai_usage_user_time ON evu_ai_usage(user_id, created_at DESC);
        """)
    
    _http = httpx.AsyncClient(
        timeout=httpx.Timeout(10.0, connect=5.0),
        follow_redirects=True,
        headers={"User-Agent": USER_AGENT, "Accept-Language": "ru-RU,ru;q=0.9"},
    )
    print("[API] Connected to Neon DB")
    try:
        yield
    finally:
        if _http: await _http.aclose()
        if pool: await pool.close()

app = FastAPI(title="Evu API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"],
    expose_headers=["Content-Length", "Content-Range", "Accept-Ranges", "Content-Type"],
)

def get_http() -> httpx.AsyncClient:
    global _http
    if _http is None:
        _http = httpx.AsyncClient(
            timeout=httpx.Timeout(10.0, connect=5.0), follow_redirects=True,
            headers={"User-Agent": USER_AGENT, "Accept-Language": "ru-RU,ru;q=0.9"},
        )
    return _http

# ==========================================
# TELEGRAM AUTH
# ==========================================
def verify_telegram_data(init_data: str) -> dict:
    if not init_data: raise HTTPException(status_code=401, detail="No init data")
    if not BOT_TOKEN: raise HTTPException(status_code=500, detail="BOT_TOKEN missing")
    try:
        parsed_data = dict(parse_qsl(init_data))
        received_hash = parsed_data.pop("hash", None)
        if not received_hash: raise HTTPException(status_code=403, detail="Missing hash")
        data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(parsed_data.items()))
        secret_key = hmac.new(b"WebAppData", BOT_TOKEN.encode(), hashlib.sha256).digest()
        calculated_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(calculated_hash, received_hash):
            raise HTTPException(status_code=403, detail="Invalid auth")
        return json.loads(parsed_data.get("user", "{}"))
    except Exception:
        raise HTTPException(status_code=403, detail="Invalid auth")

async def is_channel_subscribed(user_id: int, force: bool = False) -> bool:
    """Проверяет актуальную подписку пользователя на обязательный Telegram-канал."""
    now = time.time()
    cached = _subscription_cache.get(int(user_id))
    if not force and cached and now - cached[0] < _SUBSCRIPTION_CACHE_TTL:
        return bool(cached[1])

    if not BOT_TOKEN:
        raise HTTPException(status_code=503, detail="subscription_check_unavailable")

    try:
        response = await get_http().get(
            f"https://api.telegram.org/bot{BOT_TOKEN}/getChatMember",
            params={"chat_id": REQUIRED_CHANNEL, "user_id": int(user_id)},
            timeout=8.0,
        )
        payload = response.json()
        if response.status_code != 200 or not payload.get("ok"):
            # Не открываем доступ, если Telegram не смог подтвердить статус.
            print("[SUBSCRIPTION] Telegram getChatMember error:", payload)
            raise HTTPException(status_code=503, detail="subscription_check_unavailable")

        member = payload.get("result") or {}
        status = member.get("status")
        subscribed = (
            status in ("creator", "administrator", "member")
            or (status == "restricted" and member.get("is_member") is True)
        )
        _subscription_cache[int(user_id)] = (now, subscribed)
        return subscribed

    except HTTPException:
        raise
    except Exception as error:
        print("[SUBSCRIPTION] Check failed:", error)
        raise HTTPException(status_code=503, detail="subscription_check_unavailable")


@app.get("/api/check-subscription")
async def check_subscription(authorization: Optional[str] = Header(None)):
    # Этот endpoint вызывается при каждом открытии Mini App и всегда проверяет Telegram заново.
    user = verify_telegram_data(authorization)
    try:
        user_id = int(user.get("id"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid Telegram user")

    subscribed = await is_channel_subscribed(user_id, force=True)
    return {
        "subscribed": subscribed,
        "channel": REQUIRED_CHANNEL,
    }


async def get_user_id(authorization: Optional[str] = Header(None)):
    user = verify_telegram_data(authorization)
    try:
        user_id = int(user.get("id"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=401, detail="Invalid Telegram user")

    if not await is_channel_subscribed(user_id):
        raise HTTPException(status_code=403, detail="subscription_required")
    return user_id

# ==========================================
# EVU CLUB: ПРОГРЕСС, ЕЖЕДНЕВНЫЕ МИССИИ И РЕФЕРАЛЫ
# ==========================================
COMMUNITY_MISSIONS = [
    {"id": "mood", "title": "Настрой на день", "description": "Отметь своё настроение — не всё должно быть про музыку.", "icon": "🌿", "reward": 10},
    {"id": "discover", "title": "Открой новое", "description": "Найди хотя бы один трек через поиск.", "icon": "🔎", "reward": 10},
    {"id": "favorite", "title": "Сохрани момент", "description": "Добавь понравившийся трек в любимое.", "icon": "💙", "reward": 15},
    {"id": "playlist", "title": "Собери коллекцию", "description": "Создай собственный плейлист.", "icon": "🎛️", "reward": 20},
    {"id": "listen", "title": "Включи свой вайб", "description": "Запусти любой трек в плеере.", "icon": "🎧", "reward": 5},
]
COMMUNITY_REWARDS = {item["id"]: item["reward"] for item in COMMUNITY_MISSIONS}
COMMUNITY_MOODS = {"energized", "calm", "focused", "dreamy"}
DAILY_PROMPTS = [
    "Сделай одну маленькую вещь, которую давно откладывал.",
    "Найди 10 минут только для себя — без спешки и уведомлений.",
    "Запиши идею, которая сегодня пришла в голову.",
    "Поблагодари человека, который сделал твой день лучше.",
    "Попробуй сегодня новый маршрут, занятие или привычку.",
    "Разгрузи голову: выбери одну задачу и закрой её до конца.",
    "Устрой себе маленькую перезагрузку — ты её заслужил.",
]


def _level_info(xp: int) -> dict:
    xp = max(0, int(xp or 0))
    level = xp // 100 + 1
    titles = ["Искатель", "Исследователь", "Создатель", "Энтузиаст", "Мастер", "Легенда"]
    title = titles[min(level - 1, len(titles) - 1)]
    return {"level": level, "level_title": title, "xp_progress": xp % 100}


async def _award_community_xp(conn, user_id: int, amount: int, reason: str):
    if amount <= 0:
        return
    await conn.execute(
        """INSERT INTO community_profiles (user_id, xp) VALUES ($1,$2)
           ON CONFLICT (user_id) DO UPDATE SET xp=community_profiles.xp + EXCLUDED.xp,
             updated_at=now()""",
        user_id, amount,
    )
    await conn.execute(
        "INSERT INTO community_xp_log (user_id, amount, reason) VALUES ($1,$2,$3)",
        user_id, amount, reason,
    )


async def _register_referral_reward(conn, user_id: int):
    """Credit a referral only once, after the invited user reaches the authenticated app."""
    row = await conn.fetchrow(
        "SELECT invited_by FROM users WHERE telegram_id=$1", user_id
    )
    if not row or not row["invited_by"]:
        return False
    referrer_id = int(row["invited_by"])
    if referrer_id == user_id:
        return False
    referrer_exists = await conn.fetchval(
        "SELECT 1 FROM users WHERE telegram_id=$1", referrer_id
    )
    if not referrer_exists:
        return False
    inserted = await conn.fetchval(
        """INSERT INTO community_referrals (referred_user_id, referrer_user_id)
           VALUES ($1,$2) ON CONFLICT (referred_user_id) DO NOTHING
           RETURNING referred_user_id""",
        user_id, referrer_id,
    )
    if inserted:
        await _award_community_xp(conn, referrer_id, 100, "friend_invited")
        await _award_community_xp(conn, user_id, 25, "welcome_from_friend")
        return True
    return False


async def _touch_community_day(conn, user_id: int):
    await conn.execute(
        "INSERT INTO community_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
        user_id,
    )
    today = await conn.fetchval("SELECT CURRENT_DATE")
    row = await conn.fetchrow(
        "SELECT xp, streak, last_active_on FROM community_profiles WHERE user_id=$1 FOR UPDATE",
        user_id,
    )
    if row["last_active_on"] != today:
        yesterday = await conn.fetchval("SELECT CURRENT_DATE - 1")
        streak = int(row["streak"] or 0) + 1 if row["last_active_on"] == yesterday else 1
        await conn.execute(
            "UPDATE community_profiles SET streak=$2,last_active_on=CURRENT_DATE,updated_at=now() WHERE user_id=$1",
            user_id, streak,
        )
        visit = await conn.fetchval(
            """INSERT INTO community_daily_actions (user_id, action_date, action_type)
               VALUES ($1,CURRENT_DATE,'visit') ON CONFLICT DO NOTHING
               RETURNING action_type""",
            user_id,
        )
        if visit:
            await _award_community_xp(conn, user_id, 5, "daily_visit")
            if streak > 1 and streak % 7 == 0:
                await _award_community_xp(conn, user_id, 25, "weekly_streak")
    await _register_referral_reward(conn, user_id)


async def _community_dashboard(conn, user_id: int):
    profile = await conn.fetchrow(
        "SELECT xp, streak FROM community_profiles WHERE user_id=$1", user_id
    )
    xp = int(profile["xp"] or 0) if profile else 0
    streak = int(profile["streak"] or 0) if profile else 0
    actions = await conn.fetch(
        "SELECT action_type,payload FROM community_daily_actions WHERE user_id=$1 AND action_date=CURRENT_DATE",
        user_id,
    )
    completed = {row["action_type"] for row in actions}
    payloads = {row["action_type"]: row["payload"] for row in actions}
    missions = []
    for item in COMMUNITY_MISSIONS:
        missions.append({**item, "done": item["id"] in completed})
    invited_count = await conn.fetchval(
        "SELECT count(*) FROM community_referrals WHERE referrer_user_id=$1", user_id
    )
    today_xp = await conn.fetchval(
        "SELECT COALESCE(sum(amount),0) FROM community_xp_log WHERE user_id=$1 AND created_at::date=CURRENT_DATE",
        user_id,
    )
    mood = payloads.get("mood")
    today = await conn.fetchval("SELECT CURRENT_DATE")
    prompt_index = today.toordinal() % len(DAILY_PROMPTS)
    leaderboard_rows = await conn.fetch(
        """SELECT p.user_id,p.xp,
                  COALESCE(NULLIF(trim(u.first_name),''),NULLIF(u.username,''),'Участник') AS name
           FROM community_profiles p
           LEFT JOIN users u ON u.telegram_id=p.user_id
           ORDER BY p.xp DESC,p.updated_at ASC LIMIT 5"""
    )
    leaderboard = []
    for index, person in enumerate(leaderboard_rows, 1):
        person_xp = int(person["xp"] or 0)
        info = _level_info(person_xp)
        leaderboard.append({
            "rank": index, "name": person["name"], "xp": person_xp,
            "level": info["level"], "is_me": int(person["user_id"]) == user_id,
        })
    info = _level_info(xp)
    badges = [
        {"icon": "🌱", "title": "Первый шаг", "description": "Открыл Evu Club", "unlocked": streak > 0},
        {"icon": "🔥", "title": "Серия 3", "description": "Три дня подряд", "unlocked": streak >= 3},
        {"icon": "🧭", "title": "Исследователь", "description": "Открой новое", "unlocked": "discover" in completed},
        {"icon": "🤝", "title": "Амбассадор", "description": "Пригласи 3 друзей", "unlocked": int(invited_count or 0) >= 3},
    ]
    return {
        "xp": xp, "streak": streak, "today_xp": today_xp,
        "level": info["level"], "level_title": info["level_title"],
        "xp_progress": info["xp_progress"],
        "missions": missions, "mood_completed": "mood" in completed,
        "today_mood": mood, "daily_prompt": DAILY_PROMPTS[prompt_index],
        "invited_count": int(invited_count or 0),
        "invite_link": f"https://t.me/EvuMusicBot?start=ref_{user_id}",
        "leaderboard": leaderboard, "badges": badges,
    }


@app.get("/api/community")
async def get_community_dashboard(user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        async with conn.transaction():
            await _touch_community_day(conn, user_id)
            return await _community_dashboard(conn, user_id)


class CommunityAction(BaseModel):
    action: str
    mood: Optional[str] = None


@app.post("/api/community/action")
async def community_action(data: CommunityAction, user_id: int = Depends(get_user_id)):
    action = (data.action or "").strip().lower()
    if action not in COMMUNITY_REWARDS:
        raise HTTPException(status_code=400, detail="unknown_community_action")
    if action == "mood" and data.mood not in COMMUNITY_MOODS:
        raise HTTPException(status_code=400, detail="invalid_mood")
    payload = data.mood if action == "mood" else None
    async with pool.acquire() as conn:
        async with conn.transaction():
            await _touch_community_day(conn, user_id)
            inserted = await conn.fetchval(
                """INSERT INTO community_daily_actions (user_id, action_date, action_type, payload)
                   VALUES ($1,CURRENT_DATE,$2,$3) ON CONFLICT DO NOTHING
                   RETURNING action_type""",
                user_id, action, payload,
            )
            if inserted:
                await _award_community_xp(conn, user_id, COMMUNITY_REWARDS[action], f"daily_{action}")
            return await _community_dashboard(conn, user_id)


# ==========================================
# БАЗА ДАННЫХ
# ==========================================
class TrackData(BaseModel):
    id: str
    title: str
    artist: str
    duration: str = ""
    cover: str = ""
    source: str = ""
    preview: str = ""

class PlaylistData(BaseModel):
    title: str

class PlaylistTrackData(TrackData):
    playlist_id: int

@app.get("/api/user_data")
async def get_user_data(user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        favs = await conn.fetch("SELECT track_id AS id, title, artist, duration, cover, source, preview FROM favorites WHERE user_id=$1", user_id)
        lib = await conn.fetch("SELECT track_id AS id, title, artist, duration, cover, source, preview FROM library_tracks WHERE user_id=$1", user_id)
        playlists = await conn.fetch("SELECT id, title AS name FROM playlists WHERE user_id=$1", user_id)
        pls = []
        for pl in playlists:
            tracks = await conn.fetch("SELECT track_id AS id, title, artist, duration, cover, source, preview FROM playlist_tracks WHERE playlist_id=$1 ORDER BY position", pl["id"])
            pls.append({"id": pl["id"], "name": pl["name"], "tracks": [dict(t) for t in tracks], "count": len(tracks)})
    return {"favorites": [dict(f) for f in favs], "library": [dict(l) for l in lib], "playlists": pls}

@app.post("/api/favorites")
async def toggle_favorite(track: TrackData, user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        exists = await conn.fetchval("SELECT 1 FROM favorites WHERE user_id=$1 AND track_id=$2", user_id, track.id)
        if exists:
            await conn.execute("DELETE FROM favorites WHERE user_id=$1 AND track_id=$2", user_id, track.id)
            return {"status": "removed"}
        await conn.execute("INSERT INTO favorites (user_id, track_id, title, artist, duration, cover, source, preview) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", user_id, track.id, track.title, track.artist, track.duration, track.cover, track.source, track.preview)
        return {"status": "added"}

@app.post("/api/update_preview")
async def update_preview(track: TrackData, user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        await conn.execute("UPDATE favorites SET preview=$1 WHERE user_id=$2 AND track_id=$3", track.preview, user_id, track.id)
        await conn.execute("UPDATE library_tracks SET preview=$1 WHERE user_id=$2 AND track_id=$3", track.preview, user_id, track.id)
        await conn.execute("UPDATE playlist_tracks SET preview=$1 WHERE playlist_id IN (SELECT id FROM playlists WHERE user_id=$2) AND track_id=$3", track.preview, user_id, track.id)
    return {"status": "ok"}

@app.post("/api/playlists")
async def create_playlist(data: PlaylistData, user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        pl_id = await conn.fetchval("INSERT INTO playlists (user_id, title) VALUES ($1,$2) RETURNING id", user_id, data.title)
    return {"id": pl_id, "name": data.title, "tracks": [], "count": 0}

@app.delete("/api/playlists/{playlist_id}")
async def delete_playlist(playlist_id: int, user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        owner = await conn.fetchval("SELECT user_id FROM playlists WHERE id=$1", playlist_id)
        if owner != user_id: raise HTTPException(status_code=403, detail="Not yours")
        await conn.execute("DELETE FROM playlists WHERE id=$1", playlist_id)
    return {"status": "ok"}

@app.post("/api/playlists/add_track")
async def add_track_to_playlist(data: PlaylistTrackData, user_id: int = Depends(get_user_id)):
    async with pool.acquire() as conn:
        owner = await conn.fetchval("SELECT user_id FROM playlists WHERE id=$1", data.playlist_id)
        if owner != user_id: raise HTTPException(status_code=403, detail="Not yours")
        await conn.execute("INSERT INTO playlist_tracks (playlist_id, track_id, title, artist, duration, cover, source, preview) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING", data.playlist_id, data.id, data.title, data.artist, data.duration, data.cover, data.source, data.preview)
    return {"status": "ok"}

# ==========================================
# ОТПРАВКА В ЧАТ: ИЩЕМ НЕ-SOUNDCLOUD И ЗАГРУЖАЕМ ФАЙЛ В TELEGRAM
# ==========================================
def _duration_seconds(value: str) -> int:
    value = str(value or '').strip()
    if not value:
        return 0
    if ':' in value:
        parts = value.split(':')
        try:
            return int(parts[-2]) * 60 + int(parts[-1])
        except (ValueError, IndexError):
            return 0
    try:
        return int(float(value))
    except ValueError:
        return 0


async def _find_non_soundcloud_audio(track: TrackData) -> dict:
    # Find the same full track via Yandex, Muzofond or Audius; SoundCloud is never used here.
    title = norm(track.title)
    artist = norm(track.artist)
    if not title:
        raise HTTPException(status_code=400, detail='Track title is required')
    query = (artist + ' ' + title).strip()
    tasks = []
    if ENABLE_YANDEX:
        tasks.append(asyncio.create_task(yandex_search(query, 20)))
    if ENABLE_MUZOFOND:
        tasks.append(asyncio.create_task(muzofond_search(query, 20)))
    if ENABLE_AUDIUS:
        tasks.append(asyncio.create_task(audius_search(query, 20)))
    if not tasks:
        raise HTTPException(status_code=503, detail='No non-SoundCloud audio providers are enabled')

    groups = await asyncio.gather(*tasks, return_exceptions=True)
    wanted_title = _match_text(title)
    wanted_artist = _match_text(artist)
    wanted_duration = _duration_seconds(track.duration)
    candidates = []
    for group in groups:
        if isinstance(group, Exception) or not group:
            continue
        for item in group:
            source = str(item.get('source') or '').lower()
            if source == 'soundcloud' or item.get('full') is False:
                continue
            if source not in ('yandex', 'muzofond', 'audius'):
                continue
            score = _track_match_score(wanted_title, wanted_artist, wanted_duration, item)
            if score is not None:
                candidates.append((score, item))

    candidates.sort(key=lambda pair: pair[0], reverse=True)
    for _, item in candidates:
        if await _track_is_playable(item):
            return item
    raise HTTPException(status_code=404, detail='No matching full audio found outside SoundCloud')


async def _download_candidate_audio(item: dict) -> tuple[bytes, str, str]:
    source = str(item.get('source') or '').lower()
    if source == 'soundcloud':
        raise HTTPException(status_code=400, detail='SoundCloud is not permitted for Telegram delivery')
    if source == 'yandex':
        ym_id = str(item.get('ym_id') or item.get('ext_id') or '')
        direct_url = _cache_get(_ym_link_cache, ym_id)
        if not direct_url:
            direct_url = await asyncio.to_thread(_ym_resolve_link, ym_id)
        if not direct_url:
            raise HTTPException(status_code=502, detail='Yandex audio link unavailable')
        _cache_put(_ym_link_cache, ym_id, direct_url)
    elif source in ('muzofond', 'audius'):
        direct_url = str(item.get('audio_url') or '')
    else:
        raise HTTPException(status_code=400, detail='Unsupported audio provider')
    if not direct_url.startswith(('https://', 'http://')):
        raise HTTPException(status_code=502, detail='Audio source did not return a valid stream')

    data = bytearray()
    async with get_http().stream('GET', direct_url, headers={'Accept': 'audio/*,*/*;q=0.8', 'Accept-Encoding': 'identity'}, timeout=httpx.Timeout(connect=12.0, read=90.0, write=20.0, pool=12.0), follow_redirects=True) as response:
        if response.status_code != 200:
            raise HTTPException(status_code=502, detail=f'Audio provider returned HTTP {response.status_code}')
        content_type = (response.headers.get('content-type') or '').split(';')[0].lower()
        if content_type in ('text/html', 'text/plain', 'application/json', 'application/xml'):
            raise HTTPException(status_code=502, detail='Provider returned a web page instead of audio')
        async for chunk in response.aiter_bytes(128 * 1024):
            if not chunk:
                continue
            data.extend(chunk)
            # Telegram Bot API sendAudio upload limit is 50 MB. Leave headroom.
            if len(data) > 49 * 1024 * 1024:
                raise HTTPException(status_code=413, detail='Audio file exceeds Telegram upload limit')
    if len(data) < 1024:
        raise HTTPException(status_code=502, detail='Audio file is empty or incomplete')
    head = bytes(data[:512]).lstrip().lower()
    if head.startswith((b'<!doctype html', b'<html', b'{"error"', b'{"message"')):
        raise HTTPException(status_code=502, detail='Provider returned an error page instead of audio')
    mime = content_type if content_type.startswith('audio/') else 'audio/mpeg'
    ext = 'm4a' if mime in ('audio/mp4', 'audio/x-m4a') else 'mp3'
    return bytes(data), mime, ext


async def send_audio_task(user_id: int, track: TrackData):
    if not BOT_TOKEN:
        print('[SEND ERROR] BOT_TOKEN is missing')
        return
    try:
        candidate = await _find_non_soundcloud_audio(track)
        audio_bytes, mime, ext = await _download_candidate_audio(candidate)
        tg_url = f'https://api.telegram.org/bot{BOT_TOKEN}/sendAudio'
        caption = f'🎵 {track.title} — {track.artist}\n\n🤖 Скачано через: @EvuMusicBot'
        safe_title = re.sub(r'[\\/:*?"<>|]+', '_', norm(track.title))[:100] or 'Evu'
        safe_artist = norm(track.artist)[:64]
        async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=15.0)) as client:
            response = await client.post(
                tg_url,
                data={'chat_id': str(user_id), 'title': safe_title, 'performer': safe_artist, 'caption': caption},
                files={'audio': (f'{safe_title}.{ext}', audio_bytes, mime)},
            )
            payload = response.json() if response.headers.get('content-type', '').startswith('application/json') else {}
            if response.status_code != 200 or not payload.get('ok'):
                description = (payload.get('description') or response.text[:300] or 'Telegram upload failed')
                raise RuntimeError(description)
        print(f"[SEND OK] user={user_id} source={candidate.get('source')} bytes={len(audio_bytes)}")
    except Exception as error:
        print(f'[SEND ERROR] user={user_id}: {type(error).__name__}: {error}')
        # Never fall back to a URL: no server address or provider link is sent to the chat.
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                await client.post(
                    f'https://api.telegram.org/bot{BOT_TOKEN}/sendMessage',
                    json={'chat_id': user_id, 'text': 'Не удалось найти и отправить аудиофайл для этого трека. Попробуй другой трек позже.'},
                )
        except Exception as notify_error:
            print(f'[SEND NOTIFY ERROR] {notify_error}')


@app.post('/api/send_to_chat')
async def send_to_chat(track: TrackData, background_tasks: BackgroundTasks, user_id: int = Depends(get_user_id)):
    if not norm(track.title):
        raise HTTPException(status_code=400, detail='Track title is required')
    # The background task deliberately resolves a fresh alternative source by
    # title/artist and uploads binary audio to Telegram; preview URLs are ignored.
    background_tasks.add_task(send_audio_task, user_id, track)
    return {'status': 'queued', 'delivery': 'telegram_audio_upload', 'source_policy': 'no_soundcloud'}

# ==========================================
# УТИЛИТЫ
# ==========================================
def sign(url: str) -> str:
    blob = base64.urlsafe_b64encode(url.encode("utf-8")).decode().rstrip("=")
    sig = hmac.new(PROXY_SECRET, blob.encode("ascii"), hashlib.sha256).hexdigest()[:16]
    return blob + "." + sig

def unsign(token: str) -> str:
    blob, _, sig = token.rpartition(".")
    if not blob or not sig: raise HTTPException(status_code=400, detail="Bad token")
    expect = hmac.new(PROXY_SECRET, blob.encode("ascii"), hashlib.sha256).hexdigest()[:16]
    if not hmac.compare_digest(sig, expect): raise HTTPException(status_code=403, detail="Bad signature")
    pad = "=" * (-len(blob) % 4)
    try: return base64.urlsafe_b64decode(blob + pad).decode("utf-8")
    except Exception: raise HTTPException(status_code=400, detail="Bad payload")

def fmt_duration(seconds: int) -> str:
    return "%d:%02d" % (int(seconds or 0) // 60, int(seconds or 0) % 60)

def norm(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()

def pack(t: dict) -> dict:
    full = t.get("full", True)
    if t.get("audio_url"): stream = "/api/stream/" + sign(t["audio_url"])
    elif t.get("source") == "yandex" and t.get("ym_id"): stream = "/api/audio/" + t["ym_id"]
    elif t.get("source") == "soundcloud" and t.get("ext_id"): stream = "/api/sc/" + t["ext_id"]
    else: stream = ""
    cover = t.get("cover") or ""
    if cover: cover = "/api/cover/" + sign(cover)
    return {
        "id": t["source"] + "_" + t["ext_id"], "title": t["title"], "artist": t["artist"],
        "duration": t.get("duration", 0), "dur": fmt_duration(t.get("duration", 0)),
        "cover": cover, "stream_url": stream, "preview_url": stream, "preview": stream,
        "full": full, "source": t["source"],
        "ext_id": str(t.get("ext_id") or ""),
        "ym_id": str(t.get("ym_id") or ""),
    }

def rank(tracks: list, query: str) -> list:
    words = [w for w in re.split(r"\W+", (query or "").lower(), flags=re.U) if len(w) > 1]
    q = (query or "").lower().strip()
    junk_re = re.compile(r"(cover|кавер|кувер|remix|ремикс|remake|караоке|karaoke|instrumental|инструментал|мини-?атюра|миниат|припев|ringtone|рингтон|reaction|реакция|live at|bootleg|\bминус(овка)?\b|\(live\b|\blive\)|radio ?edit)", re.I)
    def score(t):
        title = t.get("title", "").lower(); artist = t.get("artist", "").lower(); hay = title + " " + artist
        s = sum(2 for w in words if w in hay)
        if words and all(w in title for w in words): s += 10
        if q and (title.startswith(q) or hay.startswith(q)): s += 8
        if q and (q == title or q + "?" == title): s += 15
        elif q and q in title: s += 4
        if q and junk_re.search(title) and not junk_re.search(q): s -= 12
        if t.get("full", True): s += 1
        if not t.get("duration"): s -= 3
        return -s
    tracks = [t for t in tracks if t.get("title")]
    tracks.sort(key=score)
    tracks.sort(key=lambda t: (0 if t.get("full", True) else 1))
    return tracks

# ==========================================
# ПОИСКОВИКИ
# ==========================================
_ITEM_SPLIT = re.compile(r'<li class="item" ')
_DL_RE = re.compile(r'class="play" data-id="\d+" data-url="(https://dl[^"]+)"')
_ARTIST_RE = re.compile(r'<span class="artist">(.*?)</span>', re.S)
_TRACK_RE = re.compile(r'<span class="track">(.*?)</span>', re.S)
_IMG_RE = re.compile(r'data-img="([^"]+)"')

def _strip_tags(s: str) -> str:
    return norm(html.unescape(re.sub(r"<[^>]+>", "", s or "")))

def parse_muzofond(html_text: str) -> list:
    out, by_url = [], {}
    for body in _ITEM_SPLIT.split(html_text)[1:]:
        idm = re.match(r'data-id="(\d+)"', body); dm = re.search(r'data-duration="(\d+)"', body); urlm = _DL_RE.search(body)
        if not (idm and urlm): continue
        tm = _TRACK_RE.search(body); am = _ARTIST_RE.search(body)
        title = _strip_tags(tm.group(1)) if tm else ""; artist = _strip_tags(am.group(1)) if am else ""
        if not title: continue
        img = _IMG_RE.search(body); cover = ""
        if img and img.group(1).startswith("/"): cover = "https://muzofond.fm" + img.group(1)
        elif img: cover = img.group(1)
        item = {"ext_id": idm.group(1), "title": title, "artist": artist or "Неизвестен", "duration": int(dm.group(1)) if dm else 0, "cover": cover, "audio_url": urlm.group(1), "source": "muzofond"}
        prev = by_url.get(item["audio_url"])
        if prev is None: by_url[item["audio_url"]] = item
        elif len(item["title"]) < len(prev["title"]): by_url[item["audio_url"]] = item
    return list(by_url.values())

async def muzofond_fetch(url: str) -> list:
    try:
        r = await get_http().get(url)
        return parse_muzofond(r.text) if r.status_code == 200 else []
    except Exception: return []

async def muzofond_search(query: str, limit: int) -> list:
    params_a = httpx.QueryParams({"q": query, "artist": "0"}); params_b = httpx.QueryParams({"q": query, "artist": "1"})
    results = await asyncio.gather(muzofond_fetch("https://muzofond.fm/music?" + str(params_a)), muzofond_fetch("https://muzofond.fm/music?" + str(params_b)), return_exceptions=True)
    merged, by_url = [], {}
    for res in results:
        if isinstance(res, Exception) or not res: continue
        for t in res:
            key = t["audio_url"]; prev = by_url.get(key)
            if prev is None: by_url[key] = t; merged.append(t)
            elif len(t["title"]) < len(prev["title"]): prev.update(t)
    return rank(merged, query)[:limit]

def sc_params(**extra):
    p = {"client_id": SC_CLIENT_ID}; p.update(extra); return p

async def soundcloud_search(query: str, limit: int) -> list:
    if not ENABLE_SOUNDCLOUD: return []
    try:
        r = await get_http().get(SC_API + "/search/tracks", params=sc_params(q=query, limit=min(limit, 50)))
        if r.status_code != 200: return []
        out = []
        for t in r.json().get("collection", [])[:limit]:
            if not t: continue
            artwork = t.get("artwork_url")
            if artwork: artwork = artwork.replace("-large.jpg", "-t500x500.jpg")
            else:
                user = t.get("user") or {}
                artwork = user.get("avatar_url")
                if artwork: artwork = artwork.replace("-large.jpg", "-t500x500.jpg")
            out.append({
                "ext_id": str(t["id"]), "title": norm(t.get("title") or "Без названия"),
                "artist": norm((t.get("user") or {}).get("username") or "Неизвестен"),
                "duration": int((t.get("duration") or 0) / 1000), "cover": artwork or "",
                "track_authorization": t.get("track_authorization") or "",
                "source": "soundcloud", "full": True
            })
        return out
    except Exception: return []

async def audius_search(query: str, limit: int) -> list:
    """Search Audius public catalog and expose its full MP3 stream through our proxy."""
    if not ENABLE_AUDIUS:
        return []
    params = {"query": query, "limit": min(max(int(limit), 1), 50)}
    for base in (AUDIUS_API, AUDIUS_API_FALLBACK):
        try:
            response = await get_http().get(
                base + "/tracks/search", params=params,
                headers={"Accept": "application/json"},
                timeout=httpx.Timeout(connect=7.0, read=15.0, write=8.0, pool=8.0),
            )
            if response.status_code != 200:
                continue
            payload = response.json() or {}
            items = payload.get("data") or payload.get("tracks") or []
            out = []
            for item in items[:limit]:
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                title = norm(item.get("title") or "")
                if not title:
                    continue
                user = item.get("user") or {}
                artist = norm(user.get("name") or item.get("artist") or "Неизвестен")
                artwork = item.get("artwork") or {}
                cover = (artwork.get("150x150") or artwork.get("480x480") or artwork.get("1000x1000") or "") if isinstance(artwork, dict) else ""
                track_id = str(item["id"])
                # Audius stream endpoint redirects to a CDN MP3; our signed proxy
                # preserves Range requests and avoids exposing provider redirects to the client.
                stream = base + "/tracks/" + track_id + "/stream"
                out.append({
                    "ext_id": track_id, "title": title, "artist": artist,
                    "duration": int(item.get("duration") or 0), "cover": cover,
                    "audio_url": stream, "source": "audius", "full": True,
                })
            if out:
                return rank(out, query)[:limit]
        except (httpx.HTTPError, ValueError, TypeError, KeyError) as exc:
            print(f"[AUDIUS SEARCH] {type(exc).__name__}: {exc}")
            continue
    return []


async def _prewarm_sc_impl(sc_id):
    """Resolve SoundCloud to a browser-playable stream, retrying transient API failures."""
    sc_id = str(sc_id)
    if _sc_cache_get(sc_id):
        return

    cli = get_http()
    track = None
    # SoundCloud can intermittently return 429/5xx or an incomplete response.
    for attempt in range(3):
        try:
            response = await cli.get(
                SC_API + "/tracks/" + sc_id,
                params=sc_params(),
                headers={"Accept": "application/json"},
                timeout=httpx.Timeout(connect=8.0, read=18.0, write=10.0, pool=8.0),
            )
            if response.status_code == 200:
                track = response.json()
                if isinstance(track, dict) and (track.get("media") or {}).get("transcodings"):
                    break
                print(f"[SOUNDCLOUD RESOLVE] {sc_id}: incomplete track metadata")
            else:
                print(f"[SOUNDCLOUD RESOLVE] {sc_id}: track endpoint HTTP {response.status_code}: {response.text[:200]}")
                if response.status_code not in (408, 425, 429) and response.status_code < 500:
                    return
        except (httpx.HTTPError, ValueError) as exc:
            print(f"[SOUNDCLOUD RESOLVE] {sc_id}: metadata attempt {attempt + 1} failed: {exc}")
        if attempt < 2:
            await asyncio.sleep(0.35 * (attempt + 1))

    if not isinstance(track, dict):
        return

    trans = (track.get("media") or {}).get("transcodings") or []
    authorization = str(track.get("track_authorization") or "").strip()
    resolve_params = sc_params()
    if authorization:
        resolve_params["track_authorization"] = authorization
    if not trans:
        print(f"[SOUNDCLOUD RESOLVE] {sc_id}: track metadata has no transcodings")
        return

    def mime_of(item):
        return str((item.get("format") or {}).get("mime_type") or "").lower()

    progressive = [x for x in trans if (x.get("format") or {}).get("protocol") == "progressive"]
    def progressive_priority(item):
        mime = mime_of(item)
        if "audio/mpeg" in mime or "audio/mp3" in mime:
            return 0
        if "audio/mp4" in mime or "audio/aac" in mime:
            return 1
        if "audio/ogg" in mime or "opus" in mime:
            return 3
        return 2

    progressive.sort(key=progressive_priority)
    # Try every compatible progressive transcoding, not just the first one.
    for item in progressive:
        mime = mime_of(item)
        if "audio/ogg" in mime or "opus" in mime:
            continue
        endpoint = item.get("url")
        if not endpoint:
            continue
        for attempt in range(2):
            try:
                resolved = await cli.get(endpoint, params=resolve_params)
                if resolved.status_code == 200:
                    direct_url = (resolved.json() or {}).get("url")
                    if direct_url:
                        _sc_resolve_cache[sc_id] = {
                            "type": "direct",
                            "url": direct_url,
                            "mime": mime or "audio/mpeg",
                            "_cached_at": time.time(),
                        }
                        return
                if resolved.status_code not in (408, 425, 429) and resolved.status_code < 500:
                    break
            except (httpx.HTTPError, ValueError, KeyError) as exc:
                print(f"[SOUNDCLOUD RESOLVE] {sc_id}: progressive attempt failed: {exc}")
            if attempt == 0:
                await asyncio.sleep(0.25)

    # HLS is the compatibility fallback for Safari/iOS and tracks without
    # a usable progressive stream. Keep the playlist intact; never fake an MP4.
    hls = [x for x in trans if (x.get("format") or {}).get("protocol") == "hls"]
    for item in hls:
        endpoint = item.get("url")
        if not endpoint:
            continue
        for attempt in range(2):
            try:
                resolved = await cli.get(endpoint, params=resolve_params)
                if resolved.status_code != 200:
                    if resolved.status_code not in (408, 425, 429) and resolved.status_code < 500:
                        break
                    if attempt == 0:
                        await asyncio.sleep(0.25)
                    continue
                loc = (resolved.json() or {}).get("url")
                if not loc:
                    break
                manifest = await cli.get(
                    loc,
                    headers={"Accept": "application/vnd.apple.mpegurl,application/x-mpegURL,*/*"},
                    timeout=httpx.Timeout(connect=8.0, read=25.0, write=10.0, pool=8.0),
                )
                manifest.raise_for_status()
                if manifest.text.lstrip("\\ufeff\\n\\r ").startswith("#EXTM3U"):
                    _sc_resolve_cache[sc_id] = {"type": "hls", "url": str(manifest.url), "_cached_at": time.time()}
                    return
                print(f"[SOUNDCLOUD RESOLVE] {sc_id}: HLS response is not a playlist")
                break
            except (httpx.HTTPError, ValueError, KeyError) as exc:
                print(f"[SOUNDCLOUD RESOLVE] {sc_id}: HLS attempt {attempt + 1} failed: {type(exc).__name__}: {exc}")
                if attempt == 0:
                    await asyncio.sleep(0.25)

    print(f"[SOUNDCLOUD RESOLVE] {sc_id}: no usable progressive or HLS transcoding (count={len(trans)})")

async def prewarm_sc(sc_id):
    """Coalesce simultaneous requests so background warm-up and Play share one resolve."""
    sc_id = str(sc_id)
    if _sc_cache_get(sc_id):
        return
    task = _sc_resolve_inflight.get(sc_id)
    if task is None:
        task = asyncio.create_task(_prewarm_sc_impl(sc_id))
        _sc_resolve_inflight[sc_id] = task
    try:
        await task
    finally:
        if _sc_resolve_inflight.get(sc_id) is task:
            _sc_resolve_inflight.pop(sc_id, None)

async def _proxy_audio_url(url: str, request: Request, default_type: str = "audio/mpeg"):
    cli = get_http()
    if request.method == "OPTIONS":
        return Response(status_code=204, headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
        })

    headers = {"Accept": "audio/*,*/*;q=0.8", "Accept-Encoding": "identity"}
    range_header = request.headers.get("range")
    if range_header:
        headers["Range"] = range_header
    method = "HEAD" if request.method == "HEAD" else "GET"
    try:
        timeout = httpx.Timeout(connect=10.0, read=45.0, write=15.0, pool=10.0)
        upstream = await cli.send(
            cli.build_request(method, url, headers=headers, timeout=timeout),
            stream=(method != "HEAD"),
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Audio upstream error: {exc}")

    if upstream.status_code >= 400:
        status = upstream.status_code
        await upstream.aclose()
        raise HTTPException(status_code=502, detail=f"Audio provider returned HTTP {status}")

    content_type = (upstream.headers.get("content-type") or "").split(";")[0].strip().lower()
    content_type = {
        "audio/mp3": "audio/mpeg",
        "audio/x-mpeg": "audio/mpeg",
        "audio/mpeg3": "audio/mpeg",
        "audio/x-m4a": "audio/mp4",
        "application/mp4": "audio/mp4",
    }.get(content_type, content_type)
    path = urlparse(url).path.lower()
    if not content_type or content_type in ("application/octet-stream", "binary/octet-stream"):
        if path.endswith((".m4a", ".mp4")):
            content_type = "audio/mp4"
        elif path.endswith(".aac"):
            content_type = "audio/aac"
        elif path.endswith(".ogg") or path.endswith(".opus"):
            content_type = "audio/ogg"
        elif path.endswith(".wav"):
            content_type = "audio/wav"
        else:
            content_type = default_type
    if content_type in ("text/html", "text/plain", "application/json"):
        await upstream.aclose()
        raise HTTPException(status_code=502, detail="Audio provider returned a non-audio response")

    out_headers = {
        "Content-Type": content_type,
        "Accept-Ranges": upstream.headers.get("accept-ranges", "bytes"),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
        "Cache-Control": "no-store",
    }
    for name in ("Content-Length", "Content-Range", "Last-Modified", "ETag"):
        value = upstream.headers.get(name)
        # aiter_bytes() transparently decompresses; do not forward a compressed length.
        if value and not (name == "Content-Length" and upstream.headers.get("content-encoding", "identity").lower() not in ("", "identity")):
            out_headers[name] = value
    status_code = upstream.status_code
    if method == "HEAD":
        await upstream.aclose()
        return Response(status_code=status_code, headers=out_headers)

    async def body():
        try:
            async for chunk in upstream.aiter_bytes(64 * 1024):
                if chunk:
                    yield chunk
        finally:
            await upstream.aclose()
    return StreamingResponse(body(), status_code=status_code, headers=out_headers)


@app.api_route("/api/sc/{sc_id}", methods=["GET", "HEAD", "OPTIONS"])
async def soundcloud_audio(sc_id: str, request: Request):
    if not ENABLE_SOUNDCLOUD:
        raise HTTPException(status_code=503, detail="SoundCloud disabled")
    if request.method == "OPTIONS":
        return Response(status_code=204, headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
        })
    if not _sc_cache_get(sc_id):
        await prewarm_sc(sc_id)
    cached = _sc_cache_get(sc_id)
    if not cached:
        raise HTTPException(status_code=415, detail="SoundCloud did not provide a browser-compatible audio stream")
    if cached["type"] == "direct":
        return await _proxy_audio_url(cached["url"], request, cached.get("mime", "audio/mpeg").split(";")[0])
    if cached["type"] == "hls":
        return await _serve_hls_manifest(cached["url"])
    raise HTTPException(status_code=415, detail="Unsupported SoundCloud stream format")

@app.get("/api/sc/resolve/{sc_id}")
async def soundcloud_resolve(sc_id: str, refresh: bool = False):
    """Resolve SoundCloud before Play; refresh retries a stale/transient HLS URL."""
    if not ENABLE_SOUNDCLOUD:
        raise HTTPException(status_code=503, detail="SoundCloud disabled")
    if refresh:
        old_task = _sc_resolve_inflight.get(str(sc_id))
        if old_task is not None:
            try: await old_task
            except Exception: pass
        _sc_resolve_cache.pop(str(sc_id), None)
    if not _sc_cache_get(sc_id):
        await prewarm_sc(sc_id)
    cached = _sc_cache_get(sc_id)
    if not cached:
        raise HTTPException(status_code=415, detail="No compatible SoundCloud stream")
    if cached["type"] == "direct":
        return {"type": "direct", "url": "/api/sc/" + sc_id}
    return {"type": "hls", "url": "/api/hls/" + sign(cached["url"])}

async def _serve_hls_manifest(url: str):
    """Fetch an HLS playlist and rewrite every playlist/key/map/segment URL through this API."""
    try:
        timeout = httpx.Timeout(connect=10.0, read=35.0, write=15.0, pool=10.0)
        response = await get_http().get(url, headers={"Accept-Encoding": "identity"}, timeout=timeout)
        response.raise_for_status()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"HLS manifest fetch failed: {type(exc).__name__}: {exc}")

    body = response.text.lstrip("\ufeff\n\r ")
    if not body.startswith("#EXTM3U"):
        content_type = response.headers.get("content-type", "unknown")
        raise HTTPException(status_code=502, detail=f"Invalid HLS manifest (content-type: {content_type})")

    base = str(response.url)
    output = []

    def proxy_uri(raw: str) -> str:
        target = urljoin(base, raw.strip())
        parsed = urlparse(target)
        if parsed.scheme not in ("http", "https"):
            raise HTTPException(status_code=502, detail="Unsupported HLS resource URL")
        path = (parsed.path or "").lower()
        # A playlist URI may have auth query parameters, so inspect only the path.
        if path.endswith((".m3u8", ".m3u")):
            return "/api/hls/" + sign(target)
        return "/api/stream/" + sign(target)

    uri_attr = re.compile(r'URI=("|\')(.*?)\1', re.IGNORECASE)
    for raw_line in body.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            output.append("")
        elif stripped.startswith("#"):
            # Covers EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, SESSION-KEY, etc.
            output.append(uri_attr.sub(lambda m: "URI=" + m.group(1) + proxy_uri(m.group(2)) + m.group(1), raw_line))
        else:
            output.append(proxy_uri(stripped))

    return Response(
        "\n".join(output) + "\n",
        media_type="application/vnd.apple.mpegurl",
        headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
            "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )

@app.api_route("/api/hls/{token}", methods=["GET", "HEAD", "OPTIONS"])
async def hls_proxy(token: str, request: Request):
    if request.method == "OPTIONS":
        return Response(status_code=204, headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range, Content-Type",
        })
    url = unsign(token)
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    # SoundCloud now serves HLS from playback.media-streaming.soundcloud.cloud.
    allowed = ("sndcdn.com", "soundcloud.com", "scdn.co", "soundcloud.cloud")
    if parsed.scheme != "https" or not any(host == suffix or host.endswith("." + suffix) for suffix in allowed):
        raise HTTPException(status_code=403, detail="HLS host is not allowed")
    return await _serve_hls_manifest(url)

_ym_client = None
def get_ym():
    global _ym_client
    if _ym_client is None:
        try:
            from yandex_music import Client
            _ym_client = Client(YM_TOKEN) if YM_TOKEN else Client(); _ym_client.init()
        except Exception: return None
    return _ym_client

def yandex_search_sync(query: str, limit: int) -> list:
    client = get_ym()
    if not client: return []
    res = client.search(query)
    if not res or not res.tracks: return []
    out, full = [], bool(YM_TOKEN)
    for t in res.tracks.results[:limit]:
        artist = t.artists[0].name if t.artists else "Неизвестен"
        cover = "https://" + t.cover_uri.replace("%%", "400x400") if t.cover_uri else ""
        out.append({"ext_id": str(t.id), "title": norm(t.title or "Без названия"), "artist": artist, "duration": (t.duration_ms or 0) // 1000, "cover": cover, "audio_url": None, "ym_id": str(t.id), "source": "yandex", "full": full})
    return out

async def yandex_search(query: str, limit: int) -> list:
    if not ENABLE_YANDEX: return []
    try:
        res = await asyncio.to_thread(yandex_search_sync, query, limit + 10)
        return rank(res, query)[:limit]
    except Exception: return []

def _ym_resolve_link(ym_id: str) -> Optional[str]:
    client = get_ym()
    if not client: return None
    tracks = client.tracks([ym_id])
    if not tracks: return None
    info = tracks[0].get_download_info()
    if not info: return None
    # Prefer MP3 for maximum compatibility with mobile WebViews.
    mp3 = [x for x in info if str(getattr(x, "codec", "")).lower() == "mp3"]
    aac = [x for x in info if str(getattr(x, "codec", "")).lower() in ("aac", "m4a")]
    candidates = mp3 or aac or info
    candidates = sorted(candidates, key=lambda x: x.bitrate_in_kbps or 0, reverse=True)
    return candidates[0].get_direct_link()

async def prewarm_ym(ym_id: str):
    """Заранее резолвит прямую ссылку Яндекс.Музыки, чтобы play стартовал мгновенно."""
    if not ym_id or _cache_get(_ym_link_cache, ym_id): return
    try:
        link = await asyncio.to_thread(_ym_resolve_link, ym_id)
        if link: _cache_put(_ym_link_cache, ym_id, link)
    except Exception: pass

# ==========================================
# ПРОВЕРКА РЕАЛЬНОЙ ДОСТУПНОСТИ АУДИО И FALLBACK ИСТОЧНИКОВ
# ==========================================
_track_probe_cache = {}
_track_probe_inflight = {}
_track_probe_semaphore = asyncio.Semaphore(8)
_TRACK_PROBE_TTL = 180


def _probe_cache_get(key):
    entry = _track_probe_cache.get(key)
    if not entry:
        return None
    ts, ok = entry
    if time.time() - ts > _TRACK_PROBE_TTL:
        _track_probe_cache.pop(key, None)
        return None
    return ok


def _probe_cache_put(key, ok):
    if len(_track_probe_cache) > 3000:
        cutoff = time.time() - _TRACK_PROBE_TTL
        for old_key, (ts, _) in list(_track_probe_cache.items()):
            if ts < cutoff:
                _track_probe_cache.pop(old_key, None)
    _track_probe_cache[key] = (time.time(), bool(ok))


async def _probe_audio_url(url: str) -> bool:
    """Fetch only the first bytes; reject dead links and HTML/error pages."""
    if not url or not str(url).startswith(('https://', 'http://')):
        return False
    try:
        cli = get_http()
        async with cli.stream(
            'GET', str(url),
            headers={'Range': 'bytes=0-4095', 'User-Agent': USER_AGENT, 'Accept': '*/*'},
            timeout=httpx.Timeout(connect=7.0, read=10.0, write=7.0, pool=7.0),
            follow_redirects=True,
        ) as response:
            if response.status_code not in (200, 206):
                return False
            ctype = (response.headers.get('content-type') or '').lower()
            if any(x in ctype for x in ('text/html', 'text/plain', 'application/json', 'application/xml')):
                return False
            iterator = response.aiter_bytes()
            try:
                first = await iterator.__anext__()
            except StopAsyncIteration:
                return False
            if not first or len(first) < 16:
                return False
            head = first[:512].lstrip().lower()
            if head.startswith((b'<!doctype html', b'<html', b'{"error"', b'{"message"', b'<?xml')):
                return False
            # A non-empty binary response with a non-error HTTP status is a usable
            # probe. Full decode is deliberately left to the playback client.
            return True
    except (httpx.HTTPError, OSError, ValueError) as exc:
        print(f'[TRACK PROBE] audio URL failed: {type(exc).__name__}: {exc}')
        return False
    except Exception as exc:
        print(f'[TRACK PROBE] unexpected audio probe error: {type(exc).__name__}: {exc}')
        return False


async def _probe_hls_url(url: str, depth: int = 0) -> bool:
    """Validate an HLS playlist and at least one child playlist/segment."""
    if not url or depth > 2:
        return False
    try:
        cli = get_http()
        response = await cli.get(
            url,
            headers={'Accept': 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*', 'User-Agent': USER_AGENT},
            timeout=httpx.Timeout(connect=7.0, read=12.0, write=7.0, pool=7.0),
            follow_redirects=True,
        )
        if response.status_code != 200:
            return False
        body = response.text.lstrip('\ufeff\n\r ')
        if not body.startswith('#EXTM3U'):
            return False
        child = next((line.strip() for line in body.splitlines() if line.strip() and not line.lstrip().startswith('#')), None)
        if not child:
            # A valid live playlist may temporarily have no segments.
            return '#EXT-X-ENDLIST' not in body
        child_url = urljoin(str(response.url), child)
        path = urlparse(child_url).path.lower()
        if path.endswith(('.m3u8', '.m3u')):
            return await _probe_hls_url(child_url, depth + 1)
        return await _probe_audio_url(child_url)
    except (httpx.HTTPError, OSError, ValueError) as exc:
        print(f'[TRACK PROBE] HLS failed: {type(exc).__name__}: {exc}')
        return False
    except Exception as exc:
        print(f'[TRACK PROBE] unexpected HLS probe error: {type(exc).__name__}: {exc}')
        return False


async def _track_is_playable(track: dict) -> bool:
    """Resolve the provider and verify that its actual stream responds with audio."""
    source = str(track.get('source') or '')
    ext_id = str(track.get('ext_id') or track.get('ym_id') or '')
    cache_key = (source, ext_id, str(track.get('audio_url') or ''))
    cached = _probe_cache_get(cache_key)
    if cached is not None:
        return cached
    pending = _track_probe_inflight.get(cache_key)
    if pending:
        return await pending

    async def run_probe():
        async with _track_probe_semaphore:
            try:
                if source == 'soundcloud':
                    if not ext_id:
                        return False
                    await prewarm_sc(ext_id)
                    resolved = _sc_cache_get(ext_id)
                    if not resolved:
                        return False
                    if resolved.get('type') == 'hls':
                        ok = await _probe_hls_url(resolved.get('url', ''))
                    elif resolved.get('type') == 'direct':
                        ok = await _probe_audio_url(resolved.get('url', ''))
                    else:
                        ok = False
                elif source == 'yandex':
                    if not ext_id:
                        return False
                    await prewarm_ym(ext_id)
                    link = _cache_get(_ym_link_cache, ext_id)
                    ok = await _probe_audio_url(link) if link else False
                elif source in ('muzofond', 'audius'):
                    ok = await _probe_audio_url(track.get('audio_url') or '')
                else:
                    ok = False
                _probe_cache_put(cache_key, ok)
                return ok
            except Exception as exc:
                print(f'[TRACK PROBE] {source}/{ext_id}: {type(exc).__name__}: {exc}')
                _probe_cache_put(cache_key, False)
                return False

    task = asyncio.create_task(run_probe())
    _track_probe_inflight[cache_key] = task
    try:
        return await task
    finally:
        if _track_probe_inflight.get(cache_key) is task:
            _track_probe_inflight.pop(cache_key, None)


def _track_match_score(wanted_title: str, wanted_artist: str, wanted_duration: int, item: dict):
    got_title = _match_text(item.get('title', ''))
    title_score = difflib.SequenceMatcher(None, wanted_title, got_title).ratio()
    got_artist = _match_text(item.get('artist', ''))
    artist_score = difflib.SequenceMatcher(None, wanted_artist, got_artist).ratio() if wanted_artist else 1.0
    got_duration = int(item.get('duration') or 0)
    duration_ok = not wanted_duration or not got_duration or abs(wanted_duration - got_duration) <= max(20, int(wanted_duration * 0.12))
    if title_score < 0.84 or not duration_ok:
        return None
    if wanted_artist and artist_score < 0.35 and title_score < 0.96:
        return None
    return title_score * 0.78 + artist_score * 0.17 + (0.05 if duration_ok else 0)


async def _fallback_candidates(track: dict) -> list:
    """Search other enabled providers for the same title/artist if the first stream is dead."""
    title = norm(track.get('title') or '')
    artist = norm(track.get('artist') or '')
    if not title:
        return []
    query = (artist + ' ' + title).strip()
    original_source = str(track.get('source') or '')
    tasks = []
    if ENABLE_MUZOFOND and original_source != 'muzofond':
        tasks.append(asyncio.create_task(muzofond_search(query, 10)))
    if ENABLE_YANDEX and original_source != 'yandex':
        tasks.append(asyncio.create_task(yandex_search(query, 10)))
    if ENABLE_SOUNDCLOUD and original_source != 'soundcloud':
        tasks.append(asyncio.create_task(soundcloud_search(query, 10)))
    if ENABLE_AUDIUS and original_source != 'audius':
        tasks.append(asyncio.create_task(audius_search(query, 10)))
    if not tasks:
        return []
    results = await asyncio.gather(*tasks, return_exceptions=True)
    wt, wa, wd = _match_text(title), _match_text(artist), int(track.get('duration') or 0)
    candidates = []
    for group in results:
        if isinstance(group, Exception) or not group:
            continue
        for item in group:
            if item.get('full') is False or item.get('source') in ('itunes', 'deezer'):
                continue
            score = _track_match_score(wt, wa, wd, item)
            if score is not None:
                candidates.append((score, item))
    candidates.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in candidates[:12]]


async def _packed_track_is_playable(track: dict) -> bool:
    source = str(track.get('source') or '')
    ext_id = str(track.get('ext_id') or track.get('ym_id') or '')
    if source == 'soundcloud':
        await prewarm_sc(ext_id)
        resolved = _sc_cache_get(ext_id)
        if not resolved:
            return False
        if resolved.get('type') == 'hls':
            return await _probe_hls_url(resolved.get('url', ''))
        return await _probe_audio_url(resolved.get('url', '')) if resolved.get('type') == 'direct' else False
    if source == 'yandex':
        await prewarm_ym(ext_id)
        link = _cache_get(_ym_link_cache, ext_id)
        return await _probe_audio_url(link) if link else False
    if source in ('muzofond', 'audius'):
        stream = str(track.get('stream_url') or track.get('preview_url') or '')
        token = stream.rsplit('/api/stream/', 1)[-1] if '/api/stream/' in stream else ''
        if not token:
            return False
        try:
            return await _probe_audio_url(unsign(token))
        except HTTPException:
            return False
    return False


async def _verified_search_tracks(candidates: list, term: str, limit: int) -> list:
    """Keep only playable tracks; try another provider for a failed result."""
    ranked = rank(candidates, term)
    # Probe extra candidates so broken providers do not leave the user with an empty list.
    ranked = ranked[:max(limit * 3, 30)]
    groups = {}
    for item in ranked:
        key = (_match_text(item.get('title', '')), _match_text(item.get('artist', '')))
        groups.setdefault(key, []).append(item)

    async def choose(group):
        for item in group:
            if await _track_is_playable(item):
                return item
        # No candidate from the initial search worked. Query alternate APIs for
        # this exact song, then accept only a close title/artist/duration match.
        seed = group[0] if group else None
        if not seed:
            return None
        for item in await _fallback_candidates(seed):
            if await _track_is_playable(item):
                return item
        return None

    selected = await asyncio.gather(*(choose(group) for group in groups.values()), return_exceptions=True)
    out = []
    for item in selected:
        if isinstance(item, Exception) or not item:
            continue
        out.append(item)
        if len(out) >= limit:
            break
    return rank(out, term)[:limit]

# ==========================================
# ЭНДПОИНТЫ ПОИСКА (С КЕШЕМ)
# ==========================================
@app.get("/api/search")
async def search(q: Optional[str] = Query(None), query: Optional[str] = Query(None), limit: int = Query(30, ge=1, le=100)):
    try:
        term = norm(q or query or "")
        if not term: return {"tracks": []}
        
        cache_key = f"{term}_{limit}"
        cached = _cache_get(_search_cache, cache_key)
        if cached is not None:
            cached_tracks = cached.get('tracks') or []
            checks = await asyncio.gather(*(_packed_track_is_playable(t) for t in cached_tracks), return_exceptions=True)
            if cached_tracks and all(result is True for result in checks):
                return cached
            # Cached stream may have expired upstream; rebuild the result and
            # search alternative providers instead of returning a dead item.
            _search_cache.pop(cache_key, None)

        tasks = []
        if ENABLE_MUZOFOND: tasks.append(asyncio.create_task(muzofond_search(term, limit)))
        if ENABLE_YANDEX: tasks.append(asyncio.create_task(yandex_search(term, limit)))
        if ENABLE_SOUNDCLOUD: tasks.append(asyncio.create_task(soundcloud_search(term, limit)))
        if ENABLE_AUDIUS: tasks.append(asyncio.create_task(audius_search(term, limit)))

        if not tasks: return {"tracks": []}

        merged, seen = [], set()

        def _usable(t):
            return t.get("full") is not False and t.get("source") not in ("itunes", "deezer")

        def _collect(chunk):
            # Фильтруем сразу: ранний выход должен опираться только на
            # треки, которые реально дойдут до пользователя.
            for task in chunk:
                try:
                    if task.cancelled(): continue
                    res = task.result()
                    if not res: continue
                    for t in res:
                        if not _usable(t): continue
                        key = (str(t.get("source") or ""), str(t.get("ext_id") or t.get("ym_id") or t.get("audio_url") or ""))
                        if key in seen: continue
                        seen.add(key); merged.append(t)
                except BaseException: continue

        # Отдаём результат сразу, как только есть что показать.
        # Медленные источники (Yandex 2-4с) догоняют в фоне и дополняют кеш.
        start = time.monotonic()
        soft_deadline = start + 1.6   # уже есть что показать — не ждём медленных
        hard_deadline = start + 5.0   # пустой результат ждём дольше, чтобы не показывать ложное «не найдено»
        pending = set(tasks)
        while pending and len(merged) < limit:
            now = time.monotonic()
            if len(merged) >= 6 and (now - start) >= 0.4: break   # быстрый ответ
            ceiling = soft_deadline if merged else hard_deadline
            if now >= ceiling: break
            done, pending = await asyncio.wait(pending, timeout=ceiling - now, return_when=asyncio.FIRST_COMPLETED)
            _collect(done)
        leftovers = set(pending)   # НЕ отменяем — их дособерёт _finish_search

        # Проверяем фактическую доступность потока до показа результата.
        # Если один API не отдаёт аудио, _verified_search_tracks пробует другой.
        merged = await _verified_search_tracks(merged, term, limit)
        result_tracks = [pack(t) for t in merged]
        response_data = {"tracks": result_tracks}

        # Пустой результат не кешируем, чтобы повторный поиск не залипал в "ничего не найдено"
        if result_tracks:
            _cache_put(_search_cache, cache_key, response_data)

        # Фоновое уточнение: дособираем медленные источники и обновим кеш,
        # чтобы повторный запрос того же трека вернул полный список.
        if leftovers:
            asyncio.create_task(_finish_search(cache_key, leftovers, merged, seen, term, limit))

        # Заранее резолвим ссылки, чтобы воспроизведение стартовало мгновенно
        for t in merged:
            if t.get("source") == "soundcloud" and t.get("ext_id"):
                asyncio.create_task(prewarm_sc(t["ext_id"]))
            elif t.get("source") == "yandex" and t.get("ym_id"):
                asyncio.create_task(prewarm_ym(t["ym_id"]))

        return response_data
    except Exception: return {"tracks": []}


async def _finish_search(cache_key, pending, merged, seen, term, limit):
    """Дособирает источники, которые не успели, и дополняет кеш."""
    if not pending: return
    try:
        done, pending = await asyncio.wait(pending, timeout=3.0)
        for task in done:
            try:
                if task.cancelled(): continue
                res = task.result()
                if not res: continue
                for t in res:
                    if t.get("full") is False or t.get("source") in ("itunes", "deezer"): continue
                    key = (str(t.get("source") or ""), str(t.get("ext_id") or t.get("ym_id") or t.get("audio_url") or ""))
                    if key in seen: continue
                    seen.add(key); merged.append(t)
            except BaseException: continue
        for task in pending: task.cancel()
        full = await _verified_search_tracks(merged, term, limit)
        packed = []
        for t in full:
            try: packed.append(pack(t))
            except Exception: continue
        if not packed: return
        _cache_put(_search_cache, cache_key, {"tracks": packed})
        for t in full:
            try:
                if t.get("source") == "soundcloud" and t.get("ext_id"):
                    asyncio.create_task(prewarm_sc(t["ext_id"]))
                elif t.get("source") == "yandex" and t.get("ym_id"):
                    asyncio.create_task(prewarm_ym(t["ym_id"]))
            except Exception: continue
    except BaseException: pass

# ==========================================
# ПОЛНЫЙ ТРЕК ПО НАЗВАНИЮ (ДЛЯ ПЕСЕН ИЗ ITUNES-АЛЬБОМОВ)
# ==========================================
_track_resolve_cache = {}

def _match_text(value: str) -> str:
    value = norm(value).lower()
    value = re.sub(r"\([^)]*(?:remaster|deluxe|bonus|explicit|clean)[^)]*\)", " ", value, flags=re.I)
    return re.sub(r"[^\w\s]", " ", value, flags=re.U)

@app.get("/api/track/resolve")
async def resolve_full_track(title: str = Query(...), artist: str = Query(""), duration: int = Query(0, ge=0), exclude_source: str = Query("")):
    title, artist = norm(title), norm(artist)
    if not title:
        raise HTTPException(status_code=400, detail="Track title is required")
    cache_key = (_match_text(title), _match_text(artist))
    cached = _cache_get(_track_resolve_cache, cache_key)
    if cached is not None and exclude_source and str(cached.get('source') or '').lower() == exclude_source.lower():
        cached = None
    if cached is not None:
        # Do not trust an old cached match if its stream has since expired.
        if cached.get('source') == 'soundcloud':
            source_id = str(cached.get('ext_id') or '')
            await prewarm_sc(source_id)
            resolved = _sc_cache_get(source_id)
            if resolved and (await (_probe_hls_url(resolved.get('url', '')) if resolved.get('type') == 'hls' else _probe_audio_url(resolved.get('url', '')))):
                return cached
        elif cached.get('source') == 'yandex':
            await prewarm_ym(str(cached.get('ym_id') or cached.get('ext_id') or ''))
            link = _cache_get(_ym_link_cache, str(cached.get('ym_id') or cached.get('ext_id') or ''))
            if link and await _probe_audio_url(link):
                return cached
        elif cached.get('source') == 'muzofond':
            # Packed Muzofond results use a signed proxy URL; re-search below to
            # refresh the source URL instead of probing the stale proxy token.
            pass

    query = (artist + " " + title).strip()
    tasks = []
    if ENABLE_MUZOFOND: tasks.append(asyncio.create_task(muzofond_search(query, 15)))
    if ENABLE_YANDEX: tasks.append(asyncio.create_task(yandex_search(query, 15)))
    if ENABLE_SOUNDCLOUD: tasks.append(asyncio.create_task(soundcloud_search(query, 15)))
    if ENABLE_AUDIUS: tasks.append(asyncio.create_task(audius_search(query, 15)))
    if not tasks:
        raise HTTPException(status_code=404, detail="No full-track sources enabled")

    results = await asyncio.gather(*tasks, return_exceptions=True)
    wanted_title = _match_text(title)
    wanted_artist = _match_text(artist)
    candidates = []
    for group in results:
        if isinstance(group, Exception) or not group:
            continue
        for item in group:
            if item.get("full") is False or item.get("source") in ("itunes", "deezer"):
                continue
            if exclude_source and str(item.get('source') or '').lower() == exclude_source.lower():
                continue
            if not (item.get("audio_url") or item.get("ym_id") or (item.get("source") == "soundcloud" and item.get("ext_id"))):
                continue
            score = _track_match_score(wanted_title, wanted_artist, duration, item)
            if score is not None:
                candidates.append((score, item))

    candidates.sort(key=lambda pair: pair[0], reverse=True)
    for _, chosen in candidates:
        if await _track_is_playable(chosen):
            packed = pack(chosen)
            if not packed.get("preview"):
                continue
            _cache_put(_track_resolve_cache, cache_key, packed)
            return packed

    raise HTTPException(status_code=404, detail="Full playable version not found for this album track")

# ==========================================
# АЛЬБОМЫ (С КЕШЕМ)
# ==========================================
@app.get("/api/search/albums")
async def search_albums(q: Optional[str] = Query(None), query: Optional[str] = Query(None), limit: int = Query(30, ge=1, le=50)):
    term = norm(q or query or "")
    if not term: return {"albums": []}
    try:
        cache_key = f"{term}_{limit}"
        cached = _cache_get(_album_search_cache, cache_key)
        if cached is not None: return cached
        r = await get_http().get(ITUNES_API + "/search", params={"term": term, "entity": "album", "limit": limit})
        if r.status_code != 200: return {"albums": []}
        data = r.json()
        albums = []
        for album in data.get("results", []):
            cover = album.get("artworkUrl100", "").replace("100x100bb", "600x600bb")
            albums.append({
                "id": str(album.get("collectionId", "")), "title": album.get("collectionName", ""),
                "artist": album.get("artistName", "Неизвестен"), "cover": cover,
                "track_count": album.get("trackCount", 0), "release_date": (album.get("releaseDate") or "")[:10], "source": "itunes",
            })
        resp = {"albums": albums}
        _cache_put(_album_search_cache, cache_key, resp)
        return resp
    except Exception: return {"albums": []}

@app.get("/api/itunes/album/{album_id}")
async def get_album(album_id: str):
    if not album_id.isdigit(): raise HTTPException(status_code=400, detail="Invalid ID")
    
    cached = _cache_get(_album_cache, album_id)
    if cached is not None:
        return cached

    try:
        r = await get_http().get(ITUNES_API + "/lookup", params={"id": album_id, "entity": "song"})
        data = r.json().get("results", [])
        if not data: raise HTTPException(status_code=404, detail="Not found")
        album_info = data[0]
        tracks = []
        for t in data[1:]:
            cover = t.get("artworkUrl100", "").replace("100x100bb", "600x600bb")
            tracks.append({
                "id": str(t.get("trackId", "")), "title": t.get("trackName", ""), "artist": t.get("artistName", "Неизвестен"),
                "duration": (t.get("trackTimeMillis") or 0) // 1000, "dur": fmt_duration((t.get("trackTimeMillis") or 0) // 1000),
                "cover": cover, "preview": t.get("previewUrl", ""), "preview_url": t.get("previewUrl", ""), "stream_url": t.get("previewUrl", ""),
                "source": "itunes", "full": False,
            })
        result = {"album": {"id": str(album_info.get("collectionId", "")), "title": album_info.get("collectionName", ""), "artist": album_info.get("artistName", ""), "cover": album_info.get("artworkUrl100", "").replace("100x100bb", "600x600bb")}, "tracks": tracks}
        
        _cache_put(_album_cache, album_id, result)
        return result
    except Exception: raise HTTPException(status_code=502, detail="Error")

@app.get("/api/track-cover")
async def get_track_cover(title: str = Query(...), artist: str = Query("")):
    title, artist = norm(title), norm(artist)
    if not title: return {"cover": ""}
    search_query = f"{artist} {title}".strip()
    try:
        r = await get_http().get(ITUNES_API + "/search", params={"term": search_query, "entity": "song", "limit": 1})
        if r.status_code == 200:
            tracks = r.json().get("results", [])
            if tracks:
                cover_url = tracks[0].get("artworkUrl100", "").replace("100x100bb", "600x600bb")
                if cover_url: return {"cover": cover_url}
    except Exception: pass
    return {"cover": ""}

# ==========================================
# EVU AI + MEMES: внешние источники без пользовательских API-ключей
# ==========================================
AI_HORDE_BASE = "https://oai.aihorde.net/v1"
AI_HORDE_ANONYMOUS_KEY = "0000000000"  # официальный общий анонимный ключ AI Horde, не чужой секрет
AI_HORDE_CLIENT = "Evu:1.0.0:public-mini-app"
_AI_MODELS_CACHE = {"at": 0.0, "items": []}
_MEME_CACHE = {}
_MEME_SUBREDDITS = {"memes", "wholesomememes", "ProgrammerHumor", "MinecraftMemes", "dankmemes"}
_MEME_IMAGE_HOSTS = {"i.redd.it", "preview.redd.it", "external-preview.redd.it", "i.imgur.com", "imgur.com"}


class EvuAIMessage(BaseModel):
    role: str
    content: str


class EvuAIRequest(BaseModel):
    messages: list[EvuAIMessage]


async def _ai_horde_models():
    global _AI_MODELS_CACHE
    if _AI_MODELS_CACHE["items"] and time.time() - _AI_MODELS_CACHE["at"] < 180:
        return _AI_MODELS_CACHE["items"]
    try:
        response = await get_http().get(
            f"{AI_HORDE_BASE}/models",
            timeout=httpx.Timeout(12.0, connect=5.0),
        )
        response.raise_for_status()
        payload = response.json()
        models = payload.get("data", []) if isinstance(payload, dict) else []
        usable = []
        for model in models:
            if not isinstance(model, dict) or not model.get("id"):
                continue
            architecture = model.get("architecture") or {}
            if "text" not in str(architecture.get("modality", "text->text")):
                continue
            horde = model.get("x_horde") or {}
            workers = int(horde.get("workers", 0) or 0)
            queued = float(horde.get("queued", 0) or 0)
            provider_limits = model.get("top_provider") or {}
            max_completion_tokens = int(provider_limits.get("max_completion_tokens", 320) or 320)
            if max_completion_tokens < 64:
                continue
            usable.append({
                "id": model["id"],
                "workers": workers,
                "queued": queued,
                "max_tokens": max(64, min(450, max_completion_tokens)),
            })
        usable.sort(key=lambda item: (item["workers"] <= 0, item["queued"] / max(1, item["workers"]), item["id"]))
        if usable:
            _AI_MODELS_CACHE = {"at": time.time(), "items": usable}
        return usable
    except Exception as error:
        print("[EVU AI] model discovery failed:", error)
        return _AI_MODELS_CACHE["items"]


@app.get("/api/ai/status")
async def evu_ai_status(user_id: int = Depends(get_user_id)):
    models = await _ai_horde_models()
    available = [item for item in models if item["workers"] > 0]
    return {
        "provider": "AI Horde",
        "anonymous": True,
        "available": bool(available),
        "workers": sum(item["workers"] for item in available),
        "queue": sum(item["queued"] for item in available),
        "model": available[0]["id"] if available else (models[0]["id"] if models else None),
        "daily_limit": 12,
    }


@app.post("/api/ai/chat")
async def evu_ai_chat(data: EvuAIRequest, user_id: int = Depends(get_user_id)):
    messages = data.messages or []
    if not messages or len(messages) > 12:
        raise HTTPException(status_code=400, detail="Передай от 1 до 12 сообщений")
    safe_messages = []
    for item in messages:
        role = (item.role or "").strip().lower()
        content = (item.content or "").strip()
        if role not in {"user", "assistant"} or not content or len(content) > 1500:
            raise HTTPException(status_code=400, detail="Некорректное сообщение")
        safe_messages.append({"role": role, "content": content})
    if safe_messages[-1]["role"] != "user":
        raise HTTPException(status_code=400, detail="Последнее сообщение должно быть от пользователя")

    models = await _ai_horde_models()
    available = [item for item in models if item["workers"] > 0]
    if not available:
        raise HTTPException(status_code=503, detail="Сейчас нет свободных ИИ-воркеров. Попробуй ещё раз чуть позже.")
    selected_model = available[0]
    model = selected_model["id"]
    # Keep the first item a user message: some providers reject a history beginning with assistant.
    while safe_messages and safe_messages[0]["role"] == "assistant":
        safe_messages.pop(0)
    if not safe_messages:
        raise HTTPException(status_code=400, detail="Добавь сообщение пользователя")

    # Reserve a daily request only after a live model is found; concurrent requests are serialized per user.
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock($1::bigint)", int(user_id))
            await conn.execute("DELETE FROM evu_ai_usage WHERE created_at < now() - interval '2 days'")
            used = await conn.fetchval(
                "SELECT count(*) FROM evu_ai_usage WHERE user_id=$1 AND created_at > now() - interval '24 hours'",
                user_id,
            )
            if int(used or 0) >= 12:
                raise HTTPException(status_code=429, detail="Лимит бесплатного ИИ: 12 запросов за 24 часа. Попробуй позже.")
            await conn.execute("INSERT INTO evu_ai_usage (user_id) VALUES ($1)", user_id)

    system_prompt = (
        "Ты Evu AI — дружелюбный русскоязычный помощник внутри приложения Evu. "
        "Отвечай по делу, понятно и структурированно. Помогай с идеями, программированием, "
        "обучением, музыкой, играми и планированием. Не выдумывай факты; если не уверен — скажи. "
        "Не называй себя врачом и не ставь диагнозы. Не проси пароли, токены или платёжные данные. "
        "Пиши на языке пользователя, по умолчанию на русском."
    )
    request_messages = [{"role": "system", "content": system_prompt}] + safe_messages
    try:
        response = await get_http().post(
            f"{AI_HORDE_BASE}/chat/completions",
            headers={
                "Authorization": f"Bearer {AI_HORDE_ANONYMOUS_KEY}",
                "Content-Type": "application/json",
                "Client-Agent": AI_HORDE_CLIENT,
            },
            json={
                "model": model,
                "messages": request_messages,
                "max_tokens": selected_model.get("max_tokens", 320),
                "temperature": 0.7,
            },
            timeout=httpx.Timeout(110.0, connect=8.0),
        )
        if response.status_code == 429:
            raise HTTPException(status_code=503, detail="Анонимная очередь ИИ перегружена. Подожди немного и повтори.")
        if response.status_code in (401, 402):
            raise HTTPException(status_code=503, detail="Публичный доступ ИИ временно ограничен провайдером.")
        response.raise_for_status()
        payload = response.json()
        reply = (((payload.get("choices") or [{}])[0]).get("message") or {}).get("content")
        if not isinstance(reply, str) or not reply.strip():
            raise HTTPException(status_code=503, detail="Модель не вернула ответ. Попробуй ещё раз.")
        return {"reply": reply.strip(), "provider": "AI Horde", "model": model, "anonymous": True}
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="ИИ слишком долго ждёт свободный компьютер. Попробуй ещё раз.")
    except Exception as error:
        print("[EVU AI] completion failed:", error)
        raise HTTPException(status_code=502, detail="Не удалось связаться с открытой моделью. Попробуй позже.")


@app.get("/api/memes")
async def evu_memes(category: str = Query("memes"), user_id: int = Depends(get_user_id)):
    category = category if category in _MEME_SUBREDDITS else "memes"
    cached = _MEME_CACHE.get(category)
    if cached and time.time() - cached[0] < 90:
        return {"memes": cached[1], "cached": True, "source": "Meme API / Reddit"}
    try:
        response = await get_http().get(
            f"https://meme-api.com/gimme/{category}/15",
            headers={"Accept": "application/json"},
            timeout=httpx.Timeout(18.0, connect=6.0),
        )
        response.raise_for_status()
        payload = response.json()
        entries = payload.get("memes", []) if isinstance(payload, dict) and isinstance(payload.get("memes"), list) else ([payload] if isinstance(payload, dict) else [])
        safe = []
        seen = set()
        for item in entries:
            if not isinstance(item, dict) or item.get("nsfw") or item.get("spoiler"):
                continue
            url = str(item.get("url") or "")
            post_link = str(item.get("postLink") or "")
            try:
                parsed = urlparse(url)
                post_parsed = urlparse(post_link)
            except Exception:
                continue
            if parsed.scheme != "https" or parsed.hostname not in _MEME_IMAGE_HOSTS:
                continue
            if post_parsed.scheme != "https" or post_parsed.hostname not in {"reddit.com", "www.reddit.com", "redd.it"}:
                continue
            if url in seen:
                continue
            seen.add(url)
            safe.append({
                "url": url,
                "postLink": post_link,
                "title": str(item.get("title") or "Мем")[:220],
                "subreddit": str(item.get("subreddit") or category)[:60],
                "ups": max(0, int(item.get("ups") or 0)),
            })
            if len(safe) >= 12:
                break
        _MEME_CACHE[category] = (time.time(), safe)
        return {"memes": safe, "cached": False, "source": "Meme API / Reddit"}
    except Exception as error:
        print("[EVU MEMES] fetch failed:", error)
        if cached:
            return {"memes": cached[1], "cached": True, "source": "Meme API / Reddit"}
        raise HTTPException(status_code=502, detail="Мемная лента временно недоступна")


@app.api_route("/api/stream/{token}", methods=["GET", "HEAD", "OPTIONS"])
async def stream(token: str, request: Request):
    return await _proxy_audio_url(unsign(token), request, "audio/mpeg")

@app.api_route("/api/audio/{ym_id}", methods=["GET", "HEAD", "OPTIONS"])
async def yandex_audio(ym_id: str, request: Request):
    link = _cache_get(_ym_link_cache, ym_id)
    if not link:
        try:
            link = await asyncio.to_thread(_ym_resolve_link, ym_id)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"Yandex link resolve failed: {e}")
        if not link:
            raise HTTPException(status_code=404, detail="Yandex audio link is unavailable")
        _cache_put(_ym_link_cache, ym_id, link)
    return await _proxy_audio_url(link, request, "audio/mpeg")

@app.api_route("/api/cover/{token}", methods=["GET", "OPTIONS"])
async def cover(token: str):
    url = unsign(token)
    try: r = await get_http().get(url)
    except Exception: raise HTTPException(status_code=502, detail="Cover fetch failed")
    if r.status_code != 200: raise HTTPException(status_code=502, detail="Cover upstream error")
    return Response(content=r.content, media_type=r.headers.get("content-type", "image/jpeg"), headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=86400"})

app.mount("/", StaticFiles(directory=".", html=True), name="static")
