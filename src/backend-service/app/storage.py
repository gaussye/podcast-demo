"""Azure Storage access — Blob (documents/audio) and Table (job state).

All access uses Microsoft Entra credentials (managed identity in production,
``DefaultAzureCredential`` for local development) via ``azure-identity``.
Account keys are never used or exposed. Downloads are granted through
short-lived user-delegation SAS URLs generated on demand — containers
themselves are never public.
"""
from __future__ import annotations

import datetime
import logging

from azure.core.exceptions import ResourceNotFoundError
from azure.data.tables import TableClient, UpdateMode
from azure.identity import DefaultAzureCredential, ManagedIdentityCredential
from azure.storage.blob import (
    BlobSasPermissions,
    BlobServiceClient,
    generate_blob_sas,
)

from .config import Settings

logger = logging.getLogger("podcast_studio.storage")


def build_credential(settings: Settings):
    if settings.storage_identity_client_id:
        return ManagedIdentityCredential(client_id=settings.storage_identity_client_id)
    return DefaultAzureCredential()


class BlobStore:
    def __init__(self, settings: Settings):
        self._settings = settings
        self._credential = build_credential(settings)
        self._client = BlobServiceClient(
            account_url=settings.storage_account_url, credential=self._credential
        )

    def upload(self, container: str, blob_name: str, content: bytes, content_type: str) -> None:
        container_client = self._client.get_container_client(container)
        container_client.upload_blob(
            name=blob_name,
            data=content,
            overwrite=True,
            content_settings={"content_type": content_type},
        )

    def generate_download_url(self, container: str, blob_name: str) -> str:
        """Mint a short-lived user-delegation SAS so the caller can download
        the blob without ever receiving an account key, and without the
        container being publicly accessible."""
        expiry = datetime.datetime.utcnow() + datetime.timedelta(
            minutes=self._settings.sas_expiry_minutes
        )
        start = datetime.datetime.utcnow() - datetime.timedelta(minutes=5)
        delegation_key = self._client.get_user_delegation_key(start, expiry)
        sas_token = generate_blob_sas(
            account_name=self._client.account_name,
            container_name=container,
            blob_name=blob_name,
            user_delegation_key=delegation_key,
            permission=BlobSasPermissions(read=True),
            expiry=expiry,
            start=start,
        )
        blob_url = self._client.get_blob_client(container, blob_name).url
        return f"{blob_url}?{sas_token}"


class JobStore:
    def __init__(self, settings: Settings):
        self._settings = settings
        credential = build_credential(settings)
        self._client = TableClient(
            endpoint=settings.storage_table_url,
            table_name=settings.jobs_table,
            credential=credential,
        )
        try:
            self._client.create_table()
        except Exception:  # noqa: BLE001 - table already exists is the common case
            pass

    _PARTITION = "job"

    def find_by_idempotency_key(self, idempotency_key: str) -> dict | None:
        results = self._client.query_entities(
            f"PartitionKey eq '{self._PARTITION}' and IdempotencyKey eq '{idempotency_key}'"
        )
        for entity in results:
            return dict(entity)
        return None

    def create(self, job_id: str, idempotency_key: str) -> dict:
        entity = {
            "PartitionKey": self._PARTITION,
            "RowKey": job_id,
            "IdempotencyKey": idempotency_key,
            "Status": "queued",
            "ProgressPercent": 0,
            "AudioUrl": "",
            "Error": "",
        }
        self._client.create_entity(entity)
        return entity

    def update(self, job_id: str, **fields) -> None:
        entity = {"PartitionKey": self._PARTITION, "RowKey": job_id, **fields}
        self._client.update_entity(entity, mode=UpdateMode.MERGE)

    def get(self, job_id: str) -> dict | None:
        try:
            entity = self._client.get_entity(self._PARTITION, job_id)
            return dict(entity)
        except ResourceNotFoundError:
            return None
