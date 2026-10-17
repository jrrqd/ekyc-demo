"""In-memory per-IP token bucket. Enough for a single-process demo.

Buckets are bounded: empty keys are dropped, and the map is capped so IP churn
cannot grow memory without bound.
"""

from __future__ import annotations

import time
from collections import OrderedDict
from threading import Lock


class RateLimiter:
    def __init__(self, per_minute: int, *, max_keys: int = 4096) -> None:
        self.per_minute = max(1, per_minute)
        self.max_keys = max(1, max_keys)
        # OrderedDict: most recently touched keys move to the end.
        self._hits: OrderedDict[str, list[float]] = OrderedDict()
        self._lock = Lock()

    def allow(self, key: str) -> bool:
        now = time.time()
        window = 60.0
        with self._lock:
            bucket = self._hits.get(key)
            if bucket is None:
                self._evict_if_needed()
                bucket = []
                self._hits[key] = bucket
            else:
                self._hits.move_to_end(key)

            cutoff = now - window
            while bucket and bucket[0] < cutoff:
                bucket.pop(0)

            if len(bucket) >= self.per_minute:
                return False
            bucket.append(now)
            return True

    def _evict_if_needed(self) -> None:
        """Drop empty buckets, then oldest keys if still over the cap."""
        empty = [k for k, v in self._hits.items() if not v]
        for k in empty:
            del self._hits[k]
        while len(self._hits) >= self.max_keys:
            self._hits.popitem(last=False)

    def tracked_keys(self) -> int:
        """Test helper: number of IP keys currently retained."""
        with self._lock:
            return len(self._hits)
