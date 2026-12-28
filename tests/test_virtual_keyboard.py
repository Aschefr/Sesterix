"""Clavier virtuel : les chiffres se reconnaissent à leur dessin, et jamais au hasard."""
import io

import pytest
from PIL import Image
from woob.tools.captcha.virtkeyboard import SplitKeyboard, VirtKeyboardError

from app.services.bank_sync import virtual_keyboard as vk
from app.services.bank_sync.woob_adapter import clean_error_message

vk.install()


class Keyboard(SplitKeyboard):
    char_to_hash = {d: "0" * 32 for d in "0123456789"}  # empreintes périmées, comme avec un Pillow récent
    codesep = " "


def png(drawing, level=6, size=(vk.WIDTH, vk.HEIGHT)):
    bits = f"{drawing:0{vk.WIDTH * vk.HEIGHT}b}"
    image = Image.frombytes("L", (vk.WIDTH, vk.HEIGHT), bytes(0 if b == "1" else 255 for b in bits))
    out = io.BytesIO()
    image.resize(size).save(out, format="PNG", compress_level=level)
    return out.getvalue()


def keyboard(**changes):
    """Codes de la banque dans le désordre : le chiffre 0 porte le code K7, etc."""
    return {f"K{(int(d) * 3 + 7) % 10}": changes.get(f"d{d}", png(ref)) for d, ref in vk.DIGITS.items()}


def test_password_becomes_bank_codes():
    assert Keyboard(keyboard()).get_string_code("0190") == "K7 K0 K4 K7"


def test_file_compression_does_not_matter():
    assert Keyboard(keyboard(**{f"d{d}": png(ref, level=1) for d, ref in vk.DIGITS.items()})).get_string_code("35") == "K6 K2"


def test_a_few_different_points_are_accepted():
    noisy = vk.DIGITS["4"] ^ sum(1 << i for i in range(0, 200, 20))
    assert Keyboard(keyboard(d4=png(noisy))).get_string_code("4") == "K9"


@pytest.mark.parametrize("wrong", [
    png(vk.DIGITS["3"]),                                  # deux fois le même chiffre
    png(vk.DIGITS["5"] ^ ((1 << 400) - (1 << 370))),      # trop différent
    png(0),                                               # image vide
    png(vk.DIGITS["5"], size=(30, 40)),                   # autre taille
    b"pas une image",
])
def test_any_doubt_stops_before_the_bank(wrong):
    with pytest.raises(VirtKeyboardError) as error:
        Keyboard(keyboard(d5=wrong))
    message = clean_error_message(error.value)
    assert "clavier virtuel" in message and "woob_session" not in message


def test_missing_image_is_refused():
    images = keyboard()
    images.popitem()
    with pytest.raises(VirtKeyboardError):
        Keyboard(images)
