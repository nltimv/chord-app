"""SQLite storage (WAL) with a small numbered migration runner (plan §7.2)."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

MIGRATIONS: list[str] = [
    # 1: songs, analyses, edits, timings, settings, sessions
    """
    CREATE TABLE songs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        original_filename TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('audio', 'video')),
        source TEXT NOT NULL DEFAULT 'upload',
        source_url TEXT,
        media_path TEXT NOT NULL,
        audio_path TEXT NOT NULL,
        duration_s REAL NOT NULL,
        size INTEGER NOT NULL,
        video_dropped INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );
    CREATE INDEX songs_created ON songs (created_at DESC, id DESC);

    CREATE TABLE analyses (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
        quality TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage TEXT,
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        sheet TEXT,
        made_with TEXT,
        seconds REAL,
        estimate_s REAL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
    );
    CREATE INDEX analyses_song ON analyses (song_id, created_at);
    CREATE INDEX analyses_state ON analyses (state, created_at);

    CREATE TABLE edits (
        song_id TEXT PRIMARY KEY REFERENCES songs (id) ON DELETE CASCADE,
        sheet TEXT,
        analysis_id TEXT,
        version INTEGER NOT NULL,
        updated_at TEXT NOT NULL
    );

    CREATE TABLE timings (
        quality TEXT PRIMARY KEY,
        seconds_per_song_second REAL NOT NULL,
        runs INTEGER NOT NULL
    );

    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );

    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
    );
    """,
    # 2: experimental YouTube imports
    """
    CREATE TABLE imports (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        song_id TEXT REFERENCES songs (id) ON DELETE SET NULL,
        keep_video INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        finished_at TEXT
    );
    """,
    # 3: songs whose chords the user checked all the way through (for chordlark eval --library)
    """
    ALTER TABLE edits ADD COLUMN checked INTEGER NOT NULL DEFAULT 0;
    """,
    # 4: users (single sign-on). With a password or no login there is one user, 'local', who
    # sees every song. With single sign-on each user has their own songs; the songs from before
    # go to the first user who signs in. Owners are not foreign keys: SQLite can't add one with
    # a default to an existing table, and users are never deleted (yet).
    """
    CREATE TABLE users (
        id TEXT PRIMARY KEY,
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        email TEXT,
        name TEXT,
        created_at TEXT NOT NULL,
        last_login_at TEXT,
        UNIQUE (issuer, subject)
    );
    INSERT INTO users (id, issuer, subject, name, created_at)
        VALUES ('local', 'local', 'local', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    ALTER TABLE songs ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local';
    CREATE INDEX songs_owner ON songs (owner_id, created_at DESC, id DESC);
    ALTER TABLE imports ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local';
    ALTER TABLE sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT 'local';
    """,
    # 5: the Fast level is gone. Analyses still waiting run at Standard; finished ones keep
    # "fast", so the list of earlier results says how they were found.
    """
    UPDATE analyses SET quality = 'standard'
        WHERE quality = 'fast' AND state IN ('queued', 'running');
    DELETE FROM timings WHERE quality = 'fast';
    """,
    # 6: an analysis can find the chords on beats someone corrected by hand (JSON, GivenBeats).
    """
    ALTER TABLE analyses ADD COLUMN beats TEXT;
    """,
    # 7: how loud each song is (EBU R 128), so the player can play songs at about the same
    # volume. NULL until measured (songs from before this are measured in the background).
    """
    ALTER TABLE songs ADD COLUMN loudness_lufs REAL;
    ALTER TABLE songs ADD COLUMN peak_db REAL;
    """,
]


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Database:
    def __init__(self, path: Path):
        self.path = path
        self._local = threading.local()
        self._write_lock = threading.RLock()
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as c:
            c.execute("PRAGMA journal_mode=WAL")
        self.migrate()

    def _new_connection(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.path, timeout=10, isolation_level=None, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA busy_timeout=10000")
        c.execute("PRAGMA synchronous=NORMAL")
        return c

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        """A connection for this thread (reused)."""
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = self._new_connection()
            self._local.conn = conn
        yield conn

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self._write_lock, self.connect() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                yield c
            except BaseException:
                c.execute("ROLLBACK")
                raise
            c.execute("COMMIT")

    def migrate(self) -> None:
        with self.transaction() as c:
            c.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")
            row = c.execute("SELECT version FROM schema_version").fetchone()
            current = row["version"] if row else 0
            if row is None:
                c.execute("INSERT INTO schema_version (version) VALUES (0)")
            for i, sql in enumerate(MIGRATIONS[current:], start=current + 1):
                for stmt in [s.strip() for s in sql.split(";") if s.strip()]:
                    c.execute(stmt)
                c.execute("UPDATE schema_version SET version = ?", (i,))

    def query(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self.connect() as c:
            return c.execute(sql, args).fetchall()

    def one(self, sql: str, args: tuple = ()) -> sqlite3.Row | None:
        with self.connect() as c:
            return c.execute(sql, args).fetchone()

    def execute(self, sql: str, args: tuple = ()) -> int:
        with self.transaction() as c:
            return c.execute(sql, args).rowcount

    def get_setting(self, key: str) -> str | None:
        row = self.one("SELECT value FROM settings WHERE key = ?", (key,))
        return row["value"] if row else None

    def set_setting(self, key: str, value: str) -> None:
        self.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) "
            "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    def close(self) -> None:
        conn = getattr(self._local, "conn", None)
        if conn is not None:
            conn.close()
            self._local.conn = None
