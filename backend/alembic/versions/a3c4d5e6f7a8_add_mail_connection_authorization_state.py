"""Persist a safe Gmail authorization status.

Revision ID: a3c4d5e6f7a8
Revises: f2a3b4c5d6e7
"""
from alembic import op
import sqlalchemy as sa


revision = "a3c4d5e6f7a8"
down_revision = "f2a3b4c5d6e7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mail_connections",
        sa.Column("authorization_state", sa.String(length=24), nullable=False, server_default="active"),
    )
    op.alter_column("mail_connections", "authorization_state", server_default=None)


def downgrade() -> None:
    op.drop_column("mail_connections", "authorization_state")
