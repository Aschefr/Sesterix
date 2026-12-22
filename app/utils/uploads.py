"""Lecture des fichiers envoyés, avec une taille maximale : un fichier énorme épuiserait la mémoire du serveur."""
from fastapi import HTTPException, UploadFile

MAX_IMPORT_BYTES = 25 * 1024 * 1024


async def read_upload(file: UploadFile, limit: int = MAX_IMPORT_BYTES) -> bytes:
    content = await file.read(limit + 1)
    if len(content) > limit:
        raise HTTPException(status_code=413, detail=f"Fichier trop volumineux ({limit // (1024 * 1024)} Mo au maximum).")
    return content


MAX_SHEET_COLUMNS = 500
MAX_SHEET_ROWS = 200_000
MAX_SHEET_CELLS = 5_000_000
MAX_UNPACKED_BYTES = 200 * 1024 * 1024


def check_workbook(content: bytes) -> None:
    """Refuse un classeur Excel qui, déplié, épuiserait la mémoire : une seule cellule placée au bout de la feuille
    fait lire des milliards de cases vides."""
    if not content.startswith(b"PK"):
        return  # .xls : la taille d'une feuille y est limitée par le format
    from io import BytesIO
    from xml.parsers import expat
    import zipfile
    from openpyxl.utils import column_index_from_string

    def refuse():
        raise HTTPException(status_code=413, detail="Ce classeur est trop grand pour un relevé : gardez seulement "
                                                    "la feuille et les colonnes utiles.")

    try:
        archive = zipfile.ZipFile(BytesIO(content))
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Classeur Excel illisible.")
    with archive:
        if sum(info.file_size for info in archive.infolist()) > MAX_UNPACKED_BYTES:
            refuse()
        for info in archive.infolist():
            size = {"rows": 0, "columns": 0}
            at = {"row": 0, "column": 0}

            def start(tag, attributes):
                # Seules les cases comptent : une ligne vide mise en forme tout en bas de la feuille est courante
                name = tag.rpartition(":")[2]
                where = attributes.get("r", "")
                if name == "row":
                    at["row"] = int(where[:9]) if where.isdigit() else at["row"] + 1
                    at["column"] = 0
                elif name == "c":
                    letters = where.rstrip("0123456789")
                    if letters.isalpha() and len(letters) <= 3:
                        at["column"] = column_index_from_string(letters)
                        at["row"] = int(where[len(letters):][:9] or at["row"])
                    else:
                        at["column"] += 1
                    size["rows"] = max(size["rows"], at["row"])
                    size["columns"] = max(size["columns"], at["column"])
                    if (size["rows"] > MAX_SHEET_ROWS or size["columns"] > MAX_SHEET_COLUMNS
                            or size["rows"] * size["columns"] > MAX_SHEET_CELLS):
                        refuse()

            parser = expat.ParserCreate()
            parser.StartElementHandler = start
            try:
                with archive.open(info) as part:
                    parser.ParseFile(part)
            except (expat.ExpatError, zipfile.BadZipFile, ValueError):
                continue  # image ou partie abîmée : la lecture du classeur dira laquelle
