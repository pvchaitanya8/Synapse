"""Whitelisted, bounded Cloud content for a reviewed selection export.

No personal module, private Quest overlay, Capture provenance, credential,
session, grant, historical field value or computed cache is queried here.
"""
from dataclasses import dataclass
import hashlib
import json
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import Text, cast, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.cloud_export_snapshot import EXPORT_READER_SCOPE
from backend.db.databank import DatabankCollection, DatabankRecord, DatabankView
from backend.db.models import Block, Canvas, CanvasEdge, CanvasNode, Folder, Page
from backend.schemas.cloud_exports import CloudExportSelection
from backend.schemas.databank import CollectionDefinition, PropertyDefinition
from backend.schemas.databank_views import ViewConfiguration


MAX_EXPORT_BYTES = 5 * 1024 * 1024
MAX_EXPORT_ROWS = 10000
MAX_ROOTS = 1000
SYNC = ("hlc_timestamp", "created_at", "updated_at")
PAGE = ("id", "title", "folder_id", "icon_emoji", "emoji", "exclude_from_ai", "is_pinned", "word_count", *SYNC)
BLOCK = ("id", "page_id", "block_type", "content", "content_hash", "ordering_index", "properties", *SYNC)
CANVAS = ("id", "title", "folder_id", "icon_emoji", "exclude_from_ai", "viewport_state", *SYNC)
NODE = ("id", "canvas_id", "node_type", "content", "content_hash", "position_x", "position_y", "width", "height", "color", "properties", *SYNC)
EDGE = ("id", "canvas_id", "source_node_id", "target_node_id", "label", "edge_style", "color", "properties", *SYNC)
FOLDER = ("id", "parent_folder_id", "name", *SYNC)
COLLECTION = ("id", "name", "properties", "revision", "schema_revision")
RECORD = ("page_id", "collection_id", "property_values", "revision")
VIEW = ("id", "collection_id", "name", "config", "revision", "schema_revision")
MEDIA_NODES = frozenset({"image", "video", "audio", "file", "attachment"})


@dataclass
class ReadBudget:
    rows: int = MAX_EXPORT_ROWS
    bytes: int = MAX_EXPORT_BYTES


def fields(model, names):
    return [getattr(model, name) for name in names]


async def bounded_rows(reader: AsyncSession, query, budget: ReadBudget, *, limit: int = MAX_EXPORT_ROWS):
    """Measure uncompressed selected columns before fetching their contents.

    A limit+1 probe detects overflow; it never silently truncates the export.
    The repeatable snapshot makes the subsequent fetch the same row set.
    """
    maximum = min(limit, budget.rows)
    probe = query.limit(maximum + 1).subquery()
    size = sum((func.coalesce(func.octet_length(cast(column, Text)), 0)
                for column in probe.c), 0)
    count, byte_count = (await reader.execute(select(
        func.count(), func.coalesce(func.sum(size), 0),
    ).select_from(probe))).one()
    if count > maximum or byte_count > budget.bytes:
        raise HTTPException(413, "This export is too large. Select fewer items and review again.")
    budget.rows -= count
    budget.bytes -= byte_count
    return [dict(row) for row in (await reader.execute(query)).mappings()]


def relation_included(definition: PropertyDefinition, value, pages, canvases, records) -> bool:
    if not isinstance(value, str):
        return False
    try:
        identity = UUID(value)
    except ValueError:
        return False
    if definition.target_kind == "page":
        return identity in pages
    if definition.target_kind == "canvas":
        return identity in canvases
    target = records.get(identity)
    return target is not None and target["collection_id"] == definition.target_collection_id


def property_export(definition, definitions, collections):
    data = definition.model_dump(mode="json")
    unavailable = []
    if definition.target_collection_id is not None and definition.target_collection_id not in collections:
        data["target_collection_id"] = None
        unavailable.append("target_collection_id")
    if definition.rollup and definition.rollup.target_property_id is not None:
        relation = definitions.get(definition.rollup.relation_property_id)
        target = collections.get(relation.target_collection_id) if relation is not None else None
        eligible = target is not None and any(
            item.id == definition.rollup.target_property_id
            for item in CollectionDefinition.model_validate({"properties": target["properties"]}).properties
        )
        if not eligible:
            data["rollup"].pop("target_property_id", None)
            unavailable.append("rollup.target_property_id")
    return {"definition": data, "unavailable_fields": unavailable}


def record_export(row, definitions, pages, canvases, records):
    values, redacted = {}, []
    for key, value in row["property_values"].items():
        definition = definitions.get(key)
        if definition is None or definition.kind in {"formula", "rollup"}:
            continue
        if definition.kind == "relation":
            if definition.multiple:
                source = value if isinstance(value, list) else []
                value = [item for item in source if relation_included(definition, item, pages, canvases, records)]
                if value != source or not isinstance(row["property_values"][key], list):
                    redacted.append(key)
            elif value is not None and not relation_included(definition, value, pages, canvases, records):
                value = None
                redacted.append(key)
        values[key] = value
    return {"page_id": row["page_id"], "collection_id": row["collection_id"], "revision": row["revision"],
            "values": values, "redacted_relation_properties": sorted(redacted)}


def view_export(row, collection, definitions, pages, canvases, records):
    result = {key: row[key] for key in ("id", "collection_id", "name", "revision", "schema_revision")}
    result.update(config=None, needs_review=True)
    if row["schema_revision"] != collection["schema_revision"]:
        return result
    try:
        config = ViewConfiguration.model_validate(row["config"])
    except ValidationError:
        return result
    conditions = [*config.filters, *(item for group in config.filter_groups for item in group.filters)]
    keys = [config.group_property_id, config.date_property_id, config.sort.property_id,
            *(sort.property_id for sort in config.additional_sorts), *(item.property_id for item in conditions)]
    if any(key is not None and str(key) not in definitions for key in keys):
        return result
    for item in conditions:
        definition = definitions[str(item.property_id)]
        if definition.kind == "relation" and item.value is not None:
            values = item.value if isinstance(item.value, list) else [item.value]
            if any(not relation_included(definition, value, pages, canvases, records) for value in values):
                return result
    result.update(config=config.model_dump(mode="json"), needs_review=False)
    return result


def without_document_media(content: str) -> tuple[str, int]:
    """Preserve authored text and structure while omitting supported media nodes."""
    try:
        doc = json.loads(content)
    except RecursionError:
        raise HTTPException(409, "A selected document is too deeply nested to review safely.") from None
    except ValueError:
        return content, 0  # Legacy plain text.
    if not isinstance(doc, dict) or doc.get("type") != "doc":
        return content, 0

    removed = 0
    stack = [(doc, 1)]
    while stack:
        parent, depth = stack.pop()
        if depth > 64:
            raise HTTPException(409, "A selected document is too deeply nested to review safely.")
        children = parent.get("content")
        if not isinstance(children, list):
            continue
        kept = []
        for child in children:
            if isinstance(child, dict):
                node_type = child.get("type")
                if isinstance(node_type, str) and node_type in MEDIA_NODES:
                    removed += 1
                    continue
                stack.append((child, depth + 1))
            kept.append(child)
        parent["content"] = kept
    if not removed:
        return content, 0
    return json.dumps(doc, ensure_ascii=False, separators=(",", ":"), allow_nan=False), removed


async def load_export_content(reader: AsyncSession, vault_id: UUID, actor: UUID,
                              selection: CloudExportSelection, role: str) -> dict:
    if reader.sync_session.info.get(EXPORT_READER_SCOPE) != (actor, vault_id, role):
        raise HTTPException(503, "A current restricted export snapshot is required.")
    budget = ReadBudget()
    whole = selection.scope == "vault"
    selected = {kind: {item.id for item in selection.items if item.kind == kind}
                for kind in ("page", "canvas", "collection")}
    collection_query = select(*fields(DatabankCollection, COLLECTION)).where(
        DatabankCollection.vault_id == vault_id, DatabankCollection.is_deleted.is_(False),
    ).order_by(DatabankCollection.id)
    if not whole:
        collection_query = collection_query.where(DatabankCollection.id.in_(selected["collection"]))
    collections = {row["id"]: row for row in await bounded_rows(reader, collection_query, budget, limit=MAX_ROOTS)}

    page_query = select(*fields(Page, PAGE)).where(Page.vault_id == vault_id,
        Page.is_deleted.is_(False)).order_by(Page.id)
    if not whole:
        in_collection = exists(select(DatabankRecord.page_id).where(
            DatabankRecord.page_id == Page.id, DatabankRecord.vault_id == vault_id,
            DatabankRecord.collection_id.in_(collections),
        )) if role == "owner" else False
        page_query = page_query.where(or_(Page.id.in_(selected["page"]), in_collection))
    pages = {row["id"]: row for row in await bounded_rows(reader, page_query, budget, limit=MAX_ROOTS)}
    canvas_query = select(*fields(Canvas, CANVAS)).where(Canvas.vault_id == vault_id,
        Canvas.is_deleted.is_(False)).order_by(Canvas.id)
    if not whole:
        canvas_query = canvas_query.where(Canvas.id.in_(selected["canvas"]))
    canvases = {row["id"]: row for row in await bounded_rows(reader, canvas_query, budget, limit=MAX_ROOTS)}
    folders = await bounded_rows(reader, select(*fields(Folder, FOLDER)).where(
        Folder.vault_id == vault_id, Folder.is_deleted.is_(False),
    ).order_by(Folder.id), budget, limit=MAX_ROOTS) if whole else []
    folder_ids = {row["id"] for row in folders}
    for row in [*pages.values(), *canvases.values()]:
        if row["folder_id"] not in folder_ids:
            row["folder_id"] = None
    for row in folders:
        if row["parent_folder_id"] not in folder_ids:
            row["parent_folder_id"] = None
    active_blocks = (Block.page_id.in_(pages), Block.is_deleted.is_(False))
    omitted_media = (await reader.execute(select(func.count()).select_from(Block).where(
        *active_blocks, Block.block_type.in_(MEDIA_NODES),
    ))).scalar_one()
    blocks = await bounded_rows(reader, select(*fields(Block, BLOCK)).where(
        *active_blocks, Block.block_type.not_in(MEDIA_NODES),
    ).order_by(Block.page_id, Block.ordering_index, Block.id), budget)
    for block in blocks:
        clean, omitted = without_document_media(block["content"])
        if omitted:
            block["content"] = clean
            block["content_hash"] = hashlib.sha256(clean.encode()).hexdigest()
            omitted_media += omitted
    active_nodes = (CanvasNode.canvas_id.in_(canvases), CanvasNode.is_deleted.is_(False))
    omitted_media += (await reader.execute(select(func.count()).select_from(CanvasNode).where(
        *active_nodes, CanvasNode.node_type.in_(MEDIA_NODES),
    ))).scalar_one()
    nodes = await bounded_rows(reader, select(*fields(CanvasNode, NODE)).where(
        *active_nodes, CanvasNode.node_type.not_in(MEDIA_NODES),
    ).order_by(CanvasNode.id), budget)
    safe_nodes = []
    omitted_nodes = 0
    for node in nodes:
        if node["node_type"] == "page_reference":
            try:
                target = UUID(json.loads(node["properties"])["pageId"])
            except (ValueError, TypeError, KeyError, AttributeError, RecursionError):
                target = None
            if target not in pages:
                omitted_nodes += 1
                continue
            # A canonical reference never exports cached/extra target fields.
            node["properties"] = json.dumps({"pageId": str(target)}, separators=(",", ":"))
            node["content"] = pages[target]["title"]
            node["content_hash"] = hashlib.sha256(node["content"].encode()).hexdigest()
        safe_nodes.append(node)
    node_ids = {(node["canvas_id"], node["id"]) for node in safe_nodes}
    edges = await bounded_rows(reader, select(*fields(CanvasEdge, EDGE)).where(
        CanvasEdge.canvas_id.in_(canvases), CanvasEdge.is_deleted.is_(False),
    ).order_by(CanvasEdge.id), budget)
    safe_edges = [edge for edge in edges if (edge["canvas_id"], edge["source_node_id"]) in node_ids
                  and (edge["canvas_id"], edge["target_node_id"]) in node_ids]
    record_rows = await bounded_rows(reader, select(*fields(DatabankRecord, RECORD)).where(
        DatabankRecord.vault_id == vault_id, DatabankRecord.page_id.in_(pages),
        DatabankRecord.collection_id.in_(collections),
    ).order_by(DatabankRecord.page_id), budget)
    records = {row["page_id"]: row for row in record_rows}
    definitions = {}
    try:
        for identity, collection in collections.items():
            definitions[identity] = {str(item.id): item for item in
                CollectionDefinition.model_validate({"properties": collection["properties"]}).properties}
    except ValidationError:
        raise HTTPException(409, "A selected Collection needs schema review before export.") from None
    exported_collections = []
    for identity, collection in collections.items():
        item = {key: collection[key] for key in ("id", "name", "revision", "schema_revision")}
        item["properties"] = [property_export(definition, {value.id: value for value in definitions[identity].values()}, collections)
                              for definition in definitions[identity].values()]
        exported_collections.append(item)
    exported_records = [record_export(row, definitions[row["collection_id"]], pages, canvases, records)
                        for row in record_rows]
    views = await bounded_rows(reader, select(*fields(DatabankView, VIEW)).where(
        DatabankView.vault_id == vault_id, DatabankView.collection_id.in_(collections),
        DatabankView.creator_id == actor, DatabankView.is_deleted.is_(False),
    ).order_by(DatabankView.id), budget)
    exported_views = [view_export(row, collections[row["collection_id"]],
        definitions[row["collection_id"]], pages, canvases, records) for row in views]
    return {"pages": list(pages.values()), "blocks": blocks, "canvases": list(canvases.values()),
            "nodes": safe_nodes, "edges": safe_edges, "folders": folders,
            "collections": exported_collections, "records": exported_records, "views": exported_views,
            "omitted_reference_nodes": omitted_nodes, "omitted_edges": len(edges) - len(safe_edges),
            "omitted_media": omitted_media}
