"""Store the digest of the most recent single-use recovery code."""

import sqlalchemy as sa
from alembic import op

revision = "20261206_06"
down_revision = "20261205_05"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "recovery_digest" not in {
        col["name"] for col in sa.inspect(op.get_bind()).get_columns("users")
    }:
        op.add_column("users", sa.Column("recovery_digest", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "recovery_digest")
