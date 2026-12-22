"""Lecture des fichiers envoyés, avec une taille maximale : un fichier énorme épuiserait la mémoire du serveur."""
from fastapi import HTTPException, UploadFile

MAX_IMPORT_BYTES = 25 * 1024 * 1024


async def read_upload(file: UploadFile, limit: int = MAX_IMPORT_BYTES) -> bytes:
    content = await file.read(limit + 1)
    if len(content) > limit:
        raise HTTPException(status_code=413, detail=f"Fichier trop volumineux ({limit // (1024 * 1024)} Mo au maximum).")
    return content
