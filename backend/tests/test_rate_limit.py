"""Rate limiter eviction and cap behaviour."""

from app.rate_limit import RateLimiter


def test_allows_under_limit():
    lim = RateLimiter(3)
    assert lim.allow("a")
    assert lim.allow("a")
    assert lim.allow("a")
    assert not lim.allow("a")


def test_evicts_oldest_when_over_cap():
    lim = RateLimiter(10, max_keys=4)
    for i in range(4):
        assert lim.allow(f"ip-{i}")
    assert lim.tracked_keys() == 4
    # A fifth distinct key must force eviction of the oldest.
    assert lim.allow("ip-new")
    assert lim.tracked_keys() <= 4
    assert "ip-new" in {k for k in lim._hits}


def test_independent_keys():
    lim = RateLimiter(1)
    assert lim.allow("a")
    assert not lim.allow("a")
    assert lim.allow("b")
