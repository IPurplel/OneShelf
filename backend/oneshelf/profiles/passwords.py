"""Account passwords: what is accepted, and how one is stored and checked (ADR 0006).

Argon2id with 64 MiB and 3 passes takes about a tenth of a second and a real amount of memory, which is the
point of it. It therefore runs in a thread, never on the event loop, and one at a time: a burst of sign-ins
waits in line instead of taking the machine's memory.
"""
from __future__ import annotations

import asyncio
import os
import unicodedata

from cryptography.exceptions import InvalidKey
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

MIN_LENGTH = 6
MAX_LENGTH = 200
MEMORY_KIB = 64 * 1024
PASSES = 3
LANES = 1


class PasswordRejected(ValueError):
    """The text cannot be a password. The message never repeats it."""


def _prepared(password: object) -> bytes:
    if not isinstance(password, str):
        raise PasswordRejected("A password must be text.")
    # The same word typed on two keyboards can arrive composed or decomposed; both must open the account.
    text = unicodedata.normalize("NFC", password)
    if not MIN_LENGTH <= len(text) <= MAX_LENGTH:
        raise PasswordRejected(f"A password needs {MIN_LENGTH} to {MAX_LENGTH} characters.")
    try:
        return text.encode("utf-8")
    except UnicodeEncodeError:
        raise PasswordRejected("This password contains a character that cannot be stored.") from None


def _hash(prepared: bytes) -> str:
    return Argon2id(salt=os.urandom(16), length=32, iterations=PASSES, lanes=LANES,
                    memory_cost=MEMORY_KIB).derive_phc_encoded(prepared)


def _matches(prepared: bytes, phc: str) -> bool:
    try:
        Argon2id.verify_phc_encoded(prepared, phc)
    except InvalidKey:
        return False
    return True


class Passwords:
    """One password at a time. Whoever reads a stored hash and then acts on it holds `turn` throughout."""

    def __init__(self) -> None:
        self.turn = asyncio.Lock()

    @staticmethod
    def check_rules(password: object) -> None:
        _prepared(password)

    async def hash(self, password: object) -> str:
        """Call while holding `turn`."""
        return await asyncio.to_thread(_hash, _prepared(password))

    async def matches(self, password: object, phc: str) -> bool:
        """Call while holding `turn`. Text that could never have been accepted is simply wrong."""
        try:
            prepared = _prepared(password)
        except PasswordRejected:
            return False
        return await asyncio.to_thread(_matches, prepared, phc)

    async def spend(self, password: object) -> None:
        """The same work as a real check, for an account that does not exist."""
        async with self.turn:
            try:
                await self.hash(password)
            except PasswordRejected:
                pass
