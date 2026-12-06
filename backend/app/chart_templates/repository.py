"""SQLite repository managing Phase 11 Chart Templates (`chart_templates`)."""

from __future__ import annotations

import json
import sqlite3
import uuid

from app.chart_templates.schemas import (
    ChartTemplateConfigSchema,
    ChartTemplateIndicatorSpec,
    ChartTemplateSchema,
)
from app.core.errors import ConflictError, FieldValidationError, NotFoundError
from app.core.timeframes import format_iso_utc, parse_iso_utc, utc_now
from app.db.connection import SQLiteConnectionManager
from app.indicators.registry import DEFAULT_INDICATOR_REGISTRY, IndicatorRegistry


class ChartTemplateRepository:
    """CRUD and default resolution for saved chart appearance templates."""

    def __init__(
        self,
        conn_mgr: SQLiteConnectionManager,
        registry: IndicatorRegistry | None = None,
    ) -> None:
        self._conn_mgr = conn_mgr
        self._registry = registry or DEFAULT_INDICATOR_REGISTRY

    def _normalize_config(self, config: ChartTemplateConfigSchema) -> ChartTemplateConfigSchema:
        normalized_indicators: list[ChartTemplateIndicatorSpec] = []
        for idx, spec in enumerate(config.indicators):
            try:
                calc = self._registry.get(spec.indicator_type)
            except KeyError as exc:
                raise FieldValidationError(
                    f"Unknown indicator_type {spec.indicator_type!r} in chart template.",
                    details={"indicator_type": spec.indicator_type, "index": idx},
                ) from exc
            params, styles, name = calc.normalize_params_and_styles(
                spec.params, spec.styles, spec.name
            )
            normalized_indicators.append(
                ChartTemplateIndicatorSpec(
                    indicator_type=calc.definition.indicator_type,
                    name=name,
                    params=params,
                    styles=styles,
                    visible=bool(spec.visible),
                    z_order=int(spec.z_order),
                )
            )
        return ChartTemplateConfigSchema(
            scale_mode=config.scale_mode,
            auto_scale=bool(config.auto_scale),
            invert_scale=bool(config.invert_scale),
            indicators=normalized_indicators,
            colors=config.colors,
            legend=config.legend,
        )

    @staticmethod
    def _row_to_template(row: sqlite3.Row) -> ChartTemplateSchema:
        raw_cfg = json.loads(str(row["config_json"] or "{}"))
        return ChartTemplateSchema(
            id=str(row["id"]),
            schema_version=int(row["schema_version"]),
            name=str(row["name"]),
            config=ChartTemplateConfigSchema.model_validate(raw_cfg),
            is_default=bool(int(row["is_default"])),
            created_at_utc=parse_iso_utc(str(row["created_at_utc"])),
            updated_at_utc=parse_iso_utc(str(row["updated_at_utc"])),
        )

    def list_templates(self) -> list[ChartTemplateSchema]:
        """Return all saved chart templates (default first, then alphabetical)."""
        with self._conn_mgr.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM chart_templates ORDER BY is_default DESC, LOWER(name) ASC;"
            ).fetchall()
        return [self._row_to_template(r) for r in rows]

    def get_template(self, template_id: str) -> ChartTemplateSchema | None:
        """Fetch one chart template by ID, or None."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                "SELECT * FROM chart_templates WHERE id = ?;", (template_id,)
            ).fetchone()
        return self._row_to_template(row) if row is not None else None

    def get_template_or_raise(self, template_id: str) -> ChartTemplateSchema:
        """Fetch one chart template by ID or raise NotFoundError."""
        tpl = self.get_template(template_id)
        if tpl is None:
            raise NotFoundError(
                f"Chart template {template_id!r} not found.",
                details={"template_id": template_id},
            )
        return tpl

    def get_default_template(self) -> ChartTemplateSchema | None:
        """Return the active default chart template if one is set."""
        with self._conn_mgr.connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM chart_templates
                WHERE is_default = 1
                ORDER BY updated_at_utc DESC
                LIMIT 1;
                """
            ).fetchone()
        return self._row_to_template(row) if row is not None else None

    def create_template(
        self,
        *,
        name: str,
        config: ChartTemplateConfigSchema,
        is_default: bool = False,
        template_id: str | None = None,
    ) -> ChartTemplateSchema:
        """Validate and persist a new chart template."""
        cleaned = name.strip()
        if not cleaned:
            raise FieldValidationError(
                "Chart template name must not be empty.",
                details={"field": "name"},
            )
        norm_cfg = self._normalize_config(config)
        now = format_iso_utc(utc_now())
        tid = (template_id or "").strip() or f"ctpl_{uuid.uuid4().hex[:12]}"

        with self._conn_mgr.transaction() as conn:
            dup = conn.execute(
                "SELECT id FROM chart_templates WHERE LOWER(name) = LOWER(?);",
                (cleaned,),
            ).fetchone()
            if dup is not None:
                raise ConflictError(
                    f"Chart template name {cleaned!r} already exists.",
                    api_code="CHART_TEMPLATE_DUPLICATE",
                    details={"name": cleaned},
                )
            if is_default:
                conn.execute("UPDATE chart_templates SET is_default = 0;")
            conn.execute(
                """
                INSERT INTO chart_templates (
                    id, schema_version, name, config_json, is_default,
                    created_at_utc, updated_at_utc
                ) VALUES (?, 1, ?, ?, ?, ?, ?);
                """,
                (
                    tid,
                    cleaned,
                    norm_cfg.model_dump_json(),
                    1 if is_default else 0,
                    now,
                    now,
                ),
            )
        return self.get_template_or_raise(tid)

    def update_template(
        self,
        template_id: str,
        *,
        name: str | None = None,
        config: ChartTemplateConfigSchema | None = None,
        is_default: bool | None = None,
    ) -> ChartTemplateSchema:
        """Rename, replace config, or change default flag on an existing chart template."""
        existing = self.get_template_or_raise(template_id)
        now = format_iso_utc(utc_now())
        new_name = existing.name
        if name is not None:
            new_name = name.strip()
            if not new_name:
                raise FieldValidationError(
                    "Chart template name must not be empty.",
                    details={"field": "name"},
                )
        norm_cfg = self._normalize_config(config) if config is not None else existing.config
        new_default = existing.is_default if is_default is None else bool(is_default)

        with self._conn_mgr.transaction() as conn:
            dup = conn.execute(
                "SELECT id FROM chart_templates WHERE LOWER(name) = LOWER(?) AND id != ?;",
                (new_name, template_id),
            ).fetchone()
            if dup is not None:
                raise ConflictError(
                    f"Chart template name {new_name!r} already exists.",
                    api_code="CHART_TEMPLATE_DUPLICATE",
                    details={"name": new_name},
                )
            if is_default is True:
                conn.execute(
                    "UPDATE chart_templates SET is_default = 0 WHERE id != ?;", (template_id,)
                )
            conn.execute(
                """
                UPDATE chart_templates
                SET name = ?, config_json = ?, is_default = ?, updated_at_utc = ?
                WHERE id = ?;
                """,
                (
                    new_name,
                    norm_cfg.model_dump_json(),
                    1 if new_default else 0,
                    now,
                    template_id,
                ),
            )
        return self.get_template_or_raise(template_id)

    def delete_template(self, template_id: str) -> bool:
        """Delete a chart template without altering sessions/charts that previously applied it."""
        with self._conn_mgr.transaction() as conn:
            cursor = conn.execute(
                "DELETE FROM chart_templates WHERE id = ?;",
                (template_id,),
            )
        return cursor.rowcount > 0
