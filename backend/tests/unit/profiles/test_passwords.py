"""ADR 0006: what a password may be, and how it is stored."""
import asyncio
import unicodedata

import pytest

from oneshelf.profiles.passwords import PasswordRejected, Passwords


def check(password, phc):
    return asyncio.run(Passwords().matches(password, phc))


def stored(password):
    return asyncio.run(Passwords().hash(password))


def test_a_password_is_stored_as_argon2id_with_its_own_salt():
    first, second = stored("open sesame"), stored("open sesame")
    assert first.startswith("$argon2id$v=19$m=65536,t=3,p=1$") and first != second
    assert check("open sesame", first) and check("open sesame", second)
    assert not check("open sesame ", first)


@pytest.mark.parametrize("password", ["12345", "", "a" * 201, None, 123456, ["abcdef"], "abcdef\ud800"])
def test_what_cannot_be_a_password_is_refused_without_repeating_it(password):
    with pytest.raises(PasswordRejected) as refused:
        Passwords.check_rules(password)
    assert not password or str(password) not in str(refused.value)


@pytest.mark.parametrize("password", ["123456", "a" * 200, "كلمة سر", "      ", "🔑🔑🔑🔑🔑🔑", "tab\tnul\x00"])
def test_any_characters_are_allowed(password):
    Passwords.check_rules(password)


def test_the_same_word_typed_on_another_keyboard_opens_the_account():
    composed, decomposed = (unicodedata.normalize(form, "éèêëàü") for form in ("NFC", "NFD"))
    assert composed != decomposed
    assert check(decomposed, stored(composed))


def test_a_guess_that_breaks_the_rules_is_wrong_rather_than_an_error():
    phc = stored("open sesame")
    assert not any(check(guess, phc) for guess in ("x", "a" * 5000, "\ud800" * 8, 7, None))


def test_hashing_leaves_the_event_loop_free():
    """Everyone else keeps reading while somebody signs in."""
    async def scenario():
        passwords, ticks = Passwords(), 0

        async def tick():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.002)
                ticks += 1

        ticking = asyncio.create_task(tick())
        await passwords.hash("open sesame")
        ticking.cancel()
        return ticks

    assert asyncio.run(scenario()) >= 5
