from __future__ import annotations

import hmac

from fastapi import APIRouter, HTTPException, Request, Response

from app.auth import (
    CSRF_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    authenticate_request,
    create_session_token,
    get_client_ip,
    is_secure_request,
    verify_password,
)
from app.models import AuthStatusResponse, LoginRequest

router = APIRouter(prefix="/auth", tags=["auth"])


@router.get("/status", response_model=AuthStatusResponse)
async def get_auth_status(request: Request) -> AuthStatusResponse:
    settings = request.app.state.settings
    if not settings.auth_enabled:
        return AuthStatusResponse(
            auth_enabled=False,
            authenticated=True,
            password_login_enabled=False,
            read_only=settings.read_only,
        )

    authenticated, username, auth_method, csrf_token = authenticate_request(
        request, settings, request.app.state.session_secret
    )
    return AuthStatusResponse(
        auth_enabled=True,
        authenticated=authenticated,
        username=username,
        auth_method=auth_method,
        password_login_enabled=settings.auth_password_configured,
        read_only=settings.read_only,
        csrf_token=csrf_token if auth_method == "session" else None,
    )


@router.post("/login", response_model=AuthStatusResponse)
async def login(payload: LoginRequest, request: Request, response: Response) -> AuthStatusResponse:
    settings = request.app.state.settings
    if not settings.auth_password_configured:
        raise HTTPException(status_code=400, detail="Password login is not enabled")

    limiter = request.app.state.login_rate_limiter
    client_ip = get_client_ip(request)
    if limiter.is_limited(client_ip):
        raise HTTPException(
            status_code=429,
            detail="Too many failed login attempts. Please try again later.",
        )

    username_ok = hmac.compare_digest(
        payload.username.strip().encode("utf-8"),
        settings.auth_username.encode("utf-8"),
    )
    password_ok = verify_password(
        payload.password,
        plain=settings.auth_password,
        password_hash=settings.auth_password_hash,
    )
    if not (username_ok and password_ok):
        limiter.record_failure(client_ip)
        raise HTTPException(status_code=401, detail="Invalid username or password")

    limiter.reset(client_ip)
    session_token, csrf_token = create_session_token(
        username=settings.auth_username,
        secret=request.app.state.session_secret,
        ttl_seconds=settings.auth_session_ttl_seconds,
    )
    secure_cookie = is_secure_request(request, settings.auth_cookie_secure)

    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=session_token,
        httponly=True,
        samesite="lax",
        secure=secure_cookie,
        path="/",
        max_age=settings.auth_session_ttl_seconds,
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        samesite="lax",
        secure=secure_cookie,
        path="/",
        max_age=settings.auth_session_ttl_seconds,
    )

    return AuthStatusResponse(
        auth_enabled=True,
        authenticated=True,
        username=settings.auth_username,
        auth_method="session",
        password_login_enabled=True,
        read_only=settings.read_only,
        csrf_token=csrf_token,
    )


@router.post("/logout")
async def logout(response: Response) -> dict[str, str]:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/")
    return {"status": "ok"}
