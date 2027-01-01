"""A route whose answer depends on the person asks who that is, through `require_profile` (ADR 0006)."""
from oneshelf.profiles.current import require_profile
from oneshelf.profiles.registry import ROUTES

from .test_registry import served  # noqa: F401


def _asks(dependant) -> bool:
    return any(d.call is require_profile or _asks(d) for d in dependant.dependencies)


def test_personal_and_mixed_routes_depend_on_the_account_and_shared_ones_do_not(served):  # noqa: F811
    asks = {route for route, item in served.items() if _asks(item.dependant)}
    named = {route for route, rule in ROUTES.items() if rule.kind in ("personal", "mixed")}
    assert named - asks == set(), "their handlers never learn whose rows to use"
    # The other way round, the register would call something the same for everybody that is not.
    accounts = {route for route in asks if route[1].startswith("/api/profiles")}
    assert asks - named - accounts == set(), "say personal or mixed in profiles/registry.py"
