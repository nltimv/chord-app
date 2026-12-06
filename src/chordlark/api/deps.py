"""Shared dependencies for the API routes."""

from __future__ import annotations

from fastapi import Request

from ..auth import Auth
from ..config import Settings
from ..db import Database
from ..jobs import JobManager
from ..youtube import Importer


def require_user(request: Request) -> None:
    """Every API route except login and health: logged in, and CSRF-checked if it changes state."""
    auth: Auth = request.app.state.auth
    auth.check(request)


def settings(request: Request) -> Settings:
    return request.app.state.settings


def db(request: Request) -> Database:
    return request.app.state.db


def jobs(request: Request) -> JobManager:
    return request.app.state.jobs


def importer(request: Request) -> Importer:
    return request.app.state.importer
