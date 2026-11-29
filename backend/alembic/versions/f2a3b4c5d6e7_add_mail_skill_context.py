"""Add durable metadata-only Mail skill follow-up context.

Revision ID: f2a3b4c5d6e7
Revises: e1f2a3b4c5d6
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "f2a3b4c5d6e7"
down_revision = "e1f2a3b4c5d6"
branch_labels = None
depends_on = None

def upgrade():
    op.create_table("mail_skill_contexts", sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True), sa.Column("version", sa.Integer(), nullable=False), sa.Column("recent_items", postgresql.JSONB(), nullable=False), sa.Column("pending_reply", postgresql.JSONB(), nullable=True), sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False))
    op.create_table("mail_skill_events", sa.Column("user_id", postgresql.UUID(as_uuid=True), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True), sa.Column("request_id", sa.String(100), primary_key=True), sa.Column("payload_hash", sa.String(64), nullable=False), sa.Column("result", postgresql.JSONB(), nullable=False), sa.Column("created_at", sa.DateTime(timezone=True), nullable=False))

def downgrade():
    op.drop_table("mail_skill_events")
    op.drop_table("mail_skill_contexts")
