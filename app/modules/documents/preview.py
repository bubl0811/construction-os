import asyncio
import subprocess
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import select

from app.core.config import get_settings
from app.modules.auth.dependencies import CurrentUser, SessionDep
from app.modules.documents.service import document_storage_file, get_project_document
from app.modules.documents.specification import extract
from app.modules.domain.models import DocumentPage
from app.modules.projects.access import require_project_permission

router = APIRouter(tags=["drawing comparison"])
slots = asyncio.Semaphore(2)


def raster(path: Path, page: int) -> bytes:
    try:
        result = subprocess.run(
            [
                "prlimit",
                "--as=536870912",
                "--cpu=10",
                "--",
                "pdftoppm",
                "-f",
                str(page),
                "-l",
                str(page),
                "-scale-to",
                "1500",
                "-singlefile",
                "-png",
                str(path),
            ],
            capture_output=True,
            timeout=15,
            check=True,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise HTTPException(422, "Не вдалося відобразити аркуш") from error
    if not result.stdout.startswith(b"\x89PNG"):
        raise HTTPException(422, "Аркуш порожній або пошкоджений")
    return result.stdout


@router.get("/projects/{project_id}/documents/{document_id}/preview/{page}")
async def preview(
    project_id: UUID, document_id: UUID, page: int, session: SessionDep, current_user: CurrentUser
) -> Response:
    path = await page_path(project_id, document_id, page, session, current_user)
    async with slots:
        return Response(await asyncio.to_thread(raster, path, page), media_type="image/png")


async def page_path(
    project_id: UUID, document_id: UUID, page: int, session: SessionDep, current_user: CurrentUser
) -> Path:
    await require_project_permission(session, current_user, project_id)
    record = await get_project_document(session, project_id, document_id)
    if not record or not await session.scalar(
        select(DocumentPage.id).where(
            DocumentPage.document_id == document_id, DocumentPage.page_number == page
        )
    ):
        raise HTTPException(404, "Аркуш не знайдено")
    return document_storage_file(get_settings().document_storage_path, record.storage_key)


@router.get("/projects/{project_id}/documents/{document_id}/specification/{page}")
async def specification(
    project_id: UUID, document_id: UUID, page: int, session: SessionDep, current_user: CurrentUser
) -> list[dict[str, str]]:
    path = await page_path(project_id, document_id, page, session, current_user)
    async with slots:
        return await asyncio.to_thread(extract, path, page)
