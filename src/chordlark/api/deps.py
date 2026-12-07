"""Shared dependencies for the API routes."""

from __future__ import annotations

from fastapi import Request

from ..auth import Auth
from ..config import Settings
from ..db import Database
from ..jobs import JobManager
from ..users import User
from ..youtube import Importer


def require_user(request: Request) -> User:
    """Every API route except login and health: logged in, and CSRF-checked if it changes state.
    Returns who is signed in (``user.owner`` limits the songs they can reach)."""
    auth: Auth = request.app.state.auth
    return auth.check(request)


def settings(request: Request) -> Settings:
    return request.app.state.settings


def db(request: Request) -> Database:
    return request.app.state.db


def jobs(request: Request) -> JobManager:
    return request.app.state.jobs


def importer(request: Request) -> Importer:
    return request.app.state.importer
