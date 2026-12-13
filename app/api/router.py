from fastapi import APIRouter

from app.modules.auth.company_users import router as company_users_router
from app.modules.auth.recovery import router as recovery_router
from app.modules.auth.router import router as auth_router
from app.modules.calculations.router import router as calculations_router
from app.modules.documents.preview import router as preview_router
from app.modules.documents.revisions import router as revision_router
from app.modules.documents.router import router as documents_router
from app.modules.health.router import router as health_router
from app.modules.projects.erp import router as erp_router
from app.modules.projects.field import router as field_router
from app.modules.projects.fleet import router as fleet_router
from app.modules.projects.members_router import router as project_members_router
from app.modules.projects.reports import router as reports_router
from app.modules.projects.router import router as projects_router
from app.modules.structures.router import router as structures_router

api_router = APIRouter()
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(projects_router)
api_router.include_router(project_members_router)
api_router.include_router(structures_router)
api_router.include_router(documents_router)
api_router.include_router(calculations_router)


api_router.include_router(revision_router)

api_router.include_router(company_users_router)

api_router.include_router(reports_router)
api_router.include_router(field_router)
api_router.include_router(preview_router)
api_router.include_router(recovery_router)
api_router.include_router(fleet_router)

api_router.include_router(erp_router)
