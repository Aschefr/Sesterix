# app/services/bank_sync/virtual_keyboard.py
"""Clavier virtuel de Banque Populaire et Caisse d'Épargne : reconnaître les chiffres à leur dessin.

Woob compare l'empreinte du fichier PNG qu'il vient d'enregistrer. Depuis que Pillow compresse avec zlib-ng, la même
image donne un autre fichier : aucune empreinte de la liste de woob ne correspond plus. Les pixels, eux, n'ont pas
changé. Dessins de référence identifiés avec les empreintes de woob, images réenregistrées par un Pillow d'avant.
"""
import io

WIDTH, HEIGHT = 22, 32
# Deux chiffres de référence diffèrent d'au moins 62 points. Un doute = refus : un mot de passe faux envoyé à la
# banque peut bloquer l'accès du client.
MAX_DIFFERENCE = 20
MIN_MARGIN = 30

# Un bit par point, noir = 1, ligne par ligne
_DRAWINGS = {
    "0": "0000000000000000003f0001ef000c0e0070180180700c00c0300300c00e0300180c0060300181c006060018"
         "1c0060300180c0060300180c00e0300300c00c0180700701800c0e003cf0003f800000000000000000000000",
    "1": "0000000000000000000300001c0000f000078000f20007080010200000c0000300000c0000300000c0000300"
         "000c0000300000c0000300000c0000300000c0000300000c0000300000c00007000000000000000000000000",
    "2": "000000000000000000ff0007de00301c0080380000600001800006000018000060000300000c000060000300"
         "00180000c00006000030000180000e00003000018000060000300000fffc03fff00000000000000000000000",
    "3": "000000000000000000ff000ffe00101c00003800006000018000060000180000c00007000070000f80003f80"
         "000700000600001c0000300000c0000300000c000030000180200e00fbf003ff000000000000000000000000",
    "4": "00000000000000000000c0000700003c0001b0000cc0002300018c000c300060c00183000c0c0030300180c0"
         "040300300c0080300700e81fffe0000c0000300000c0000300000c0000300000c00000000000000000000000",
    "5": "000000000000000000ffe003ff800c0000300000c0000300000c0000300000c0000300000f00003fc00003c0"
         "000380000600000c0000300000c0000300000c000030000180200e00fbf001ff000000000000000000000000",
    "6": "00000000000000000000e0001fc001e0000e000070000380000c0000600001800006000030e000fff003c0e0"
         "0c00c0300300c0060300180c006030018060060180300700c00e06001e70003f800000000000000000000000",
    "7": "000000000000000003fff00fffc00003000008000060000300001c000060000180000c000030000180000600"
         "00300000c00003000018000060000180000e0000300000c0000300000c000070000000000000000000000000",
    "8": "0000000000000000003f8003cf001c0600601c0300300c00c0300300c00c0180300601800e0c001e60007f00"
         "030f00180e00e01c0300300c00e0300180c0060300300e00c01806003c78007f800000000000000000000000",
    "9": "0000000000000000007f0003de001c0e00e0180300600c00c0300300c00c0300300c00c0300300e00c01c0f0"
         "03ffc001e300000c000070000180000e000030000180001e0001e0007f0001c0000000000000000000000000",
}
DIGITS = {digit: int(drawing, 16) for digit, drawing in _DRAWINGS.items()}


def _drawing(data: bytes):
    """Image en noir et blanc sur un entier, None si elle n'a pas la taille attendue ou n'est pas une image."""
    from PIL import Image
    try:
        image = Image.open(io.BytesIO(data)).convert("L")
    except Exception:
        return None
    if image.size != (WIDTH, HEIGHT):
        return None
    return int("".join("1" if point < 128 else "0" for point in image.tobytes()), 2)


def read_digits(code_to_filedata: dict):
    """{chiffre: code de la banque} si les dix images sont dix chiffres différents, reconnus sans doute ; sinon None."""
    if len(code_to_filedata) != len(DIGITS):
        return None
    found = {}
    for code, data in code_to_filedata.items():
        drawing = _drawing(data)
        if drawing is None:
            return None
        (first, digit), (second, _) = sorted(((drawing ^ ref).bit_count(), d) for d, ref in DIGITS.items())[:2]
        if first > MAX_DIFFERENCE or second - first < MIN_MARGIN or digit in found:
            return None
        found[digit] = code
    return found


def digit_png(digit: str) -> bytes:
    """Le chiffre de référence en fichier PNG, enregistré par le Pillow présent."""
    from PIL import Image
    bits = f"{DIGITS[digit]:0{WIDTH * HEIGHT}b}"
    image = Image.frombytes("L", (WIDTH, HEIGHT), bytes(0 if bit == "1" else 255 for bit in bits))
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


def install():
    """SplitKeyboard de woob lit d'abord le dessin des chiffres ; toute autre image garde les empreintes du module."""
    from woob.tools.captcha.virtkeyboard import SplitKeyboard
    if getattr(SplitKeyboard, "_sesterix_drawings", False):
        return
    original = SplitKeyboard.__init__

    def __init__(self, code_to_filedata):
        digits = read_digits(code_to_filedata)
        if digits is not None and set(self.char_to_hash or ()) == set(digits):
            self.char_to_code = digits
            return
        original(self, code_to_filedata)

    SplitKeyboard.__init__ = __init__
    SplitKeyboard._sesterix_drawings = True
