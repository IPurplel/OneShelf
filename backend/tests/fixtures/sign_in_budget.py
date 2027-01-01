"""The budget of sign-ins per device is one for the whole process, so tests that sign in a lot bring their own."""
from contextlib import contextmanager

import pytest

from oneshelf.api.rate_limit import RateLimiter


@contextmanager
def roomy_sign_in_budget():
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("oneshelf.api.rate_limit._auth_limiter", RateLimiter(window_seconds=60, max_requests=10_000))
        yield
