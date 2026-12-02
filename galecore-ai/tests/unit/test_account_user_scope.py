"""BF-0026: the real account is asked with the user's login, never with the API key alone.

Without the user GaleCore answers with its system account, which is the other trader's: the chat showed it as "mi cartera".
"""

import httpx
import pytest

from galecore_ai.application import supervisor
from galecore_ai.capabilities.contracts import KNOWN_CAPABILITIES
from galecore_ai.capabilities.dispatcher import CapabilityDispatcher
from galecore_ai.capabilities.registry import CapabilityRegistry


def _dispatcher(monkeypatch, seen: list, user_auth=None) -> CapabilityDispatcher:
    real = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler)))
    reg = CapabilityRegistry()
    reg.register_many(KNOWN_CAPABILITIES)
    return CapabilityDispatcher(base_url="http://localhost:7001", registry=reg, api_key="k", user_auth=user_auth)


@pytest.mark.asyncio
@pytest.mark.parametrize("cap", ["account.overview", "account.balances", "account.positions", "account.spreads"])
async def test_account_goes_with_the_user_session(monkeypatch, cap):
    seen: list = []
    result = await _dispatcher(monkeypatch, seen, user_auth=lambda: "Bearer user-token").invoke(cap, {})
    assert result.ok
    assert seen[0].headers["Authorization"] == "Bearer user-token"


@pytest.mark.asyncio
async def test_account_without_user_is_not_asked(monkeypatch):
    seen: list = []
    result = await _dispatcher(monkeypatch, seen).invoke("account.positions", {})
    assert not result.ok and "login" in result.error
    assert seen == []


@pytest.mark.asyncio
async def test_account_when_login_fails_is_not_asked(monkeypatch):
    def fails() -> str:
        raise RuntimeError("no credentials")

    seen: list = []
    result = await _dispatcher(monkeypatch, seen, user_auth=fails).invoke("account.overview", {})
    assert not result.ok
    assert seen == []


@pytest.mark.asyncio
async def test_market_data_keeps_the_api_key_only(monkeypatch):
    seen: list = []
    result = await _dispatcher(monkeypatch, seen, user_auth=lambda: "Bearer user-token").invoke(
        "market_data.quote", {"symbol": "SPY"})
    assert result.ok
    assert "Authorization" not in seen[0].headers


def test_api_reader_sends_the_user_on_account_paths(monkeypatch):
    sent: dict = {}

    def fake_get(url, headers, timeout):
        sent[url] = headers
        return httpx.Response(200, json={}, request=httpx.Request("GET", url))

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr("galecore_ai.adapters.galecore_space.user_authorization", lambda *a: "Bearer user-token")
    read = supervisor.api_reader("http://localhost:7001", "k")
    read("/App/GaleCore/Account/Overview")
    read("/App/Runtime/Instances")
    assert sent["http://localhost:7001/App/GaleCore/Account/Overview"]["Authorization"] == "Bearer user-token"
    assert "Authorization" not in sent["http://localhost:7001/App/Runtime/Instances"]


def test_api_reader_without_user_does_not_read_the_account(monkeypatch):
    from galecore_ai.adapters.galecore_space import SpaceError

    def no_user(*a):
        raise SpaceError("no credentials")

    called: list = []
    monkeypatch.setattr(httpx, "get", lambda *a, **kw: called.append(a))
    monkeypatch.setattr("galecore_ai.adapters.galecore_space.user_authorization", no_user)
    with pytest.raises(supervisor.SupervisorError, match="login del usuario"):
        supervisor.api_reader("http://localhost:7001", "k")("/Data/Tastytrade/Account/Positions")
    assert called == []
