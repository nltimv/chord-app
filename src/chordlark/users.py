"""Users: one built-in user with a password or no login; one per person with single sign-on.

With ``AUTH=password`` or ``AUTH=none`` everyone who gets in is the built-in user ``local``, who
sees every song. With ``AUTH=oidc`` each person who signs in is a user of their own (known by
the identity provider's issuer and subject), with their own songs. The songs added before single
sign-on was turned on belong to ``local``; the first person to sign in takes them over.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from .db import Database, now
from .models import new_id

log = logging.getLogger("chordlark")

LOCAL_ID = "local"


@dataclass(frozen=True)
class User:
    id: str
    email: str | None = None
    name: str | None = None
    sees_all: bool = False  # the one user of a password or no-login setup

    @property
    def owner(self) -> str | None:
        """The owner to limit songs to, or None to see every song."""
        return None if self.sees_all else self.id

    def public(self) -> dict:
        return {"name": self.name, "email": self.email}


LOCAL = User(LOCAL_ID, sees_all=True)


def get_user(db: Database, user_id: str) -> User | None:
    if user_id == LOCAL_ID:
        return LOCAL
    row = db.one("SELECT id, email, name FROM users WHERE id = ?", (user_id,))
    return User(row["id"], row["email"], row["name"]) if row else None


def sign_in(db: Database, issuer: str, subject: str, email: str | None, name: str | None) -> User:
    """The user for this identity, added on their first sign-in (with their email and name
    updated each time). The first user ever takes over the songs from before single sign-on."""
    t = now()
    with db.transaction() as c:
        row = c.execute("SELECT id FROM users WHERE issuer = ? AND subject = ?",
                        (issuer, subject)).fetchone()  # fmt: skip
        if row:
            uid = row["id"]
            c.execute("UPDATE users SET email = ?, name = ?, last_login_at = ? WHERE id = ?",
                      (email, name, t, uid))  # fmt: skip
        else:
            uid = new_id()
            first = c.execute("SELECT COUNT(*) AS n FROM users WHERE id != ?",
                              (LOCAL_ID,)).fetchone()["n"] == 0  # fmt: skip
            c.execute(
                "INSERT INTO users (id, issuer, subject, email, name, created_at, last_login_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (uid, issuer, subject, email, name, t, t),
            )
            if first:
                n = c.execute("UPDATE songs SET owner_id = ? WHERE owner_id = ?",
                              (uid, LOCAL_ID)).rowcount  # fmt: skip
                c.execute("UPDATE imports SET owner_id = ? WHERE owner_id = ?", (uid, LOCAL_ID))
                if n:
                    log.info("%s is the first to sign in and takes over the %d songs from "
                             "before single sign-on", email or subject, n)  # fmt: skip
    return User(uid, email, name)


def list_users(db: Database) -> list[dict]:
    """Every user with how many songs they have (``local`` holds songs nobody has taken over)."""
    rows = db.query(
        "SELECT u.id, u.email, u.name, u.created_at, u.last_login_at, "
        "(SELECT COUNT(*) FROM songs s WHERE s.owner_id = u.id) AS songs "
        "FROM users u ORDER BY u.created_at, u.id"
    )
    return [dict(r) for r in rows]


def find_user(db: Database, who: str) -> str:
    """A user id from an id, an email address (case ignored) or ``local``. ValueError if there
    is no such user, or more than one with that email address."""
    if db.one("SELECT id FROM users WHERE id = ?", (who,)):
        return who
    rows = db.query("SELECT id FROM users WHERE lower(email) = lower(?)", (who,))
    if not rows:
        raise ValueError(f"No user {who!r}. `chordlark users` lists them.")
    if len(rows) > 1:
        raise ValueError(f"More than one user has the email address {who}: give the user's id "
                         "(`chordlark users` lists them).")
    return rows[0]["id"]


def move_songs(db: Database, from_id: str, to_id: str) -> int:
    """Give all of one user's songs (and imports) to another. Returns how many songs moved."""
    with db.transaction() as c:
        n = c.execute("UPDATE songs SET owner_id = ? WHERE owner_id = ?", (to_id, from_id)).rowcount
        c.execute("UPDATE imports SET owner_id = ? WHERE owner_id = ?", (to_id, from_id))
    return n
