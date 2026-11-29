"""Add server-owned Gmail OAuth connections and receipt records.

Revision ID: e1f2a3b4c5d6
Revises: d8a6b94f2c13
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "e1f2a3b4c5d6"
down_revision = "d8a6b94f2c13"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("mail_connections", sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True), sa.Column("google_email", sa.String(320), nullable=False), sa.Column("refresh_token_ciphertext", sa.Text(), nullable=False), sa.Column("scopes", sa.Text(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False), sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False))
    op.create_table("mail_oauth_states", sa.Column("state_hash", sa.String(64), primary_key=True), sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("verifier_ciphertext", sa.Text(), nullable=False), sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_mail_oauth_states_user_id", "mail_oauth_states", ["user_id"])
    op.create_table("mail_receipts", sa.Column("receipt_id", postgresql.UUID(as_uuid=True), primary_key=True), sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False), sa.Column("tool", sa.String(40), nullable=False), sa.Column("status", sa.String(20), nullable=False), sa.Column("provider_resource_id", sa.String(255), nullable=True), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))
    op.create_index("ix_mail_receipts_user_id", "mail_receipts", ["user_id"])


def downgrade():
    op.drop_table("mail_receipts")
    op.drop_table("mail_oauth_states")
    op.drop_table("mail_connections")
