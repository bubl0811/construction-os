"""Add energy project plans, shift records and drawings."""

from alembic import op

from app.modules.domain.models import FieldRecord

revision = "20261205_05"
down_revision = "20261007_04"
branch_labels = None
depends_on = None


def upgrade() -> None:
    FieldRecord.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    op.drop_table("field_records")
