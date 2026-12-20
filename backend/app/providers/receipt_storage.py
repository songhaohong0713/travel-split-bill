"""Private CloudBase PG Storage; service credentials never leave the backend."""

import os
import re
from urllib.parse import quote, urljoin, urlparse

import httpx


class ReceiptStorageError(Exception):
    pass


class StorageFileIdPrefixUnset(ReceiptStorageError):
    pass


# PG mode: cloudPath and fileID start with the bucket name. The private
# originals stay in bucket receipts. Client uploads and member view copies
# use bucket receipt-share, because receipts is closed to anon/authenticated.
SHARE_BUCKET = "receipt-share"
SHARE_PREFIX = SHARE_BUCKET + "/"

# cloud://<env>[.<id>]/receipt-share/inbox/<uuid v4>.jpg|jpeg|png
_INBOX_FILE_ID = re.compile(
    r"^cloud://(?P<host>[A-Za-z0-9][A-Za-z0-9_.-]{0,120})/receipt-share/inbox/"
    r"(?P<name>[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})"
    r"\.(?P<ext>jpg|jpeg|png)$"
)


def inbox_object_path(file_id: str, env_id: str) -> str:
    """Accept only an inbox object in this environment. Return its storage path."""
    match = _INBOX_FILE_ID.match(file_id)
    if match is None:
        raise ReceiptStorageError("invalid receipt file id")
    host = match.group("host")
    if host != env_id and not host.startswith(env_id + "."):
        raise ReceiptStorageError("receipt file id is for another environment")
    return f"{SHARE_BUCKET}/inbox/{match.group('name')}.{match.group('ext')}"


class ReceiptStorage:
    def __init__(
        self, env_id: str, api_key: str, *, client: httpx.AsyncClient | None = None
    ):
        self.origin = f"https://{env_id}.api.tcloudbasegateway.com"
        self.env_id = env_id
        self._api_key = api_key
        self.file_id_prefix = (
            os.getenv("CLOUDBASE_STORAGE_FILE_ID_PREFIX", "").strip().rstrip("/")
        )
        self._client = client
        self._owns_client = client is None

    @classmethod
    def from_environment(cls):
        # CLOUDBASE_ENV_ID selects the database. Storage stays on that env
        # unless CLOUDBASE_STORAGE_ENV_ID names a different storage env.
        env = os.getenv("CLOUDBASE_STORAGE_ENV_ID") or os.getenv("CLOUDBASE_ENV_ID")
        key = os.getenv("CLOUDBASE_APIKEY") or os.getenv("CLOUDBASE_API_KEY")
        if not env or not key:
            raise ReceiptStorageError("Receipt storage is not configured")
        return cls(env, key)

    async def aclose(self):
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None

    def _path(self, key: str, *, signed: bool = False):
        return (
            "/v1/storages/object/"
            + ("sign/" if signed else "")
            + "receipts/"
            + quote(key, safe="/")
        )

    async def _request(self, method, path, *, missing_ok=False, **kwargs):
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=30.0)
        try:
            response = await self._client.request(
                method,
                self.origin + path,
                headers={
                    "Authorization": f"Bearer {self._api_key}",
                    **kwargs.pop("headers", {}),
                },
                **kwargs,
            )
        except httpx.HTTPError as exc:
            raise ReceiptStorageError("Receipt storage is unavailable") from exc
        if missing_ok and response.status_code == 404:
            return response
        if response.is_error:
            # Never return a platform response body: it may include credentials or URLs.
            raise ReceiptStorageError(
                f"Receipt storage is unavailable (HTTP {response.status_code})"
            )
        return response

    async def upload(self, key: str, image: bytes, content_type: str = "image/jpeg"):
        await self._request(
            "POST",
            self._path(key),
            content=image,
            headers={
                "Content-Type": content_type,
                "x-upsert": "false",
                "Cache-Control": "no-store",
            },
        )

    async def exists(self, key: str) -> bool:
        return (
            await self._request("HEAD", self._path(key), missing_ok=True)
        ).status_code != 404

    async def download(self, key: str) -> tuple[bytes, str]:
        response = await self._request("GET", self._path(key), missing_ok=True)
        if response.status_code == 404:
            raise FileNotFoundError("Receipt original is missing")
        data = response.content
        if not data or len(data) > 5_000_000:
            raise ReceiptStorageError("Receipt image size is invalid")
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return data, "image/png"
        if data.startswith(b"\xff\xd8"):
            return data, "image/jpeg"
        raise ReceiptStorageError("Receipt image format is invalid")

    async def signed_url(self, key: str) -> str:
        response = await self._request(
            "POST", self._path(key, signed=True), json={"expiresIn": 300}
        )
        try:
            data = response.json()
            raw = data.get("fullSignedURL") or data.get("signedURL")
            if not isinstance(raw, str) or not raw:
                raise ValueError("missing signed URL")
            url = urljoin(self.origin + "/", raw)
            parsed = urlparse(url)
            if (
                parsed.scheme != "https"
                or parsed.netloc != urlparse(self.origin).netloc
                or not parsed.path.startswith("/v1/storages/object/sign/receipts/")
            ):
                raise ValueError("invalid signed URL")
        except (ValueError, TypeError, AttributeError) as exc:
            raise ReceiptStorageError(
                "Receipt storage returned an invalid URL"
            ) from exc
        return url

    def _object_url_path(self, object_path: str) -> str:
        return "/v1/storages/object/" + quote(object_path, safe="/")

    async def read_inbox(self, file_id: str) -> bytes:
        path = inbox_object_path(file_id, self.env_id)
        if self.file_id_prefix and not file_id.startswith(self.file_id_prefix + "/"):
            raise ReceiptStorageError("receipt file id is for another environment")
        response = await self._request(
            "GET", self._object_url_path(path), missing_ok=True
        )
        if response.status_code == 404:
            raise FileNotFoundError("Receipt upload is missing")
        data = response.content
        if not data or len(data) > 5_000_000:
            raise ReceiptStorageError("Receipt image size is invalid")
        return data

    async def delete_inbox(self, file_id: str) -> None:
        path = inbox_object_path(file_id, self.env_id)
        await self._request("DELETE", self._object_url_path(path), missing_ok=True)

    async def publish_member_read(
        self, openid: str, image_id: str, extension: str, image: bytes
    ) -> str:
        """Copy bytes to receipts/view/<openid>/ so that member's cloud rules can read them."""
        if not self.file_id_prefix:
            raise StorageFileIdPrefixUnset("STORAGE_FILE_ID_PREFIX_UNSET")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", openid):
            raise ReceiptStorageError("invalid viewer id")
        if not re.fullmatch(
            r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
            image_id,
        ):
            raise ReceiptStorageError("invalid image id")
        if extension not in {"jpg", "png"}:
            raise ReceiptStorageError("invalid image extension")
        name = f"view/{openid}/{image_id}.{extension}"
        if await self.shared_exists(name):
            return f"{self.file_id_prefix}/{SHARE_BUCKET}/{name}"
        await self._request(
            "POST",
            self._object_url_path(f"{SHARE_BUCKET}/{name}"),
            content=image,
            headers={
                "Content-Type": "image/png" if extension == "png" else "image/jpeg",
                "x-upsert": "true",
                "Cache-Control": "no-store",
            },
        )
        return f"{self.file_id_prefix}/{SHARE_BUCKET}/{name}"

    def view_object_name(self, openid: str, image_id: str, extension: str) -> str:
        return f"view/{openid}/{image_id}.{extension}"

    async def shared_exists(self, name: str) -> bool:
        return (
            await self._request(
                "HEAD",
                self._object_url_path(f"{SHARE_BUCKET}/{name}"),
                missing_ok=True,
            )
        ).status_code != 404

    async def delete_shared(self, name: str) -> None:
        await self._request(
            "DELETE",
            self._object_url_path(f"{SHARE_BUCKET}/{name}"),
            missing_ok=True,
        )

    async def list_inbox(self) -> list[dict]:
        rows: list[dict] = []
        offset = 0
        while offset <= 5000:
            response = await self._request(
                "POST",
                f"/v1/storages/object/list/{SHARE_BUCKET}",
                json={"prefix": "inbox/", "limit": 100, "offset": offset},
            )
            data = response.json()
            if isinstance(data, list):
                page = [row for row in data if isinstance(row, dict)]
            elif isinstance(data, dict) and isinstance(data.get("data"), list):
                page = [row for row in data["data"] if isinstance(row, dict)]
            else:
                page = []
            rows.extend(page)
            if len(page) < 100:
                break
            offset += 100
        return rows

    async def delete(self, key: str):
        if key.startswith(SHARE_PREFIX):
            await self.delete_shared(key[len(SHARE_PREFIX) :])
            return
        await self._request("DELETE", self._path(key), missing_ok=True)
