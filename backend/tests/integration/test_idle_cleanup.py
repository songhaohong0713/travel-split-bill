"""An instance nobody is using must not query the database, or the database
never pauses and is billed around the clock."""

import asyncio
from types import SimpleNamespace

from app.core import receipt_files
from app.main import app
from app.worker import receipt_cleanup
from fastapi.testclient import TestClient


class Queue:
    """Stands in for the CloudBase table of files waiting to be deleted."""

    def __init__(self, keys=()):
        self.keys = list(keys)
        self.reads = 0

    async def request(self, method, path, params=None, payload=None):
        assert path == "/receipt_cleanup"
        if method == "GET":
            self.reads += 1
            return [{"object_key": k, "attempts": 0} for k in self.keys[:20]]
        if method == "DELETE":
            self.keys.remove(params["object_key"].removeprefix("eq."))
        return []


class Storage:
    def __init__(self, failing=False):
        self.failing = failing
        self.deleted = []

    async def list_inbox(self):
        self.listed = getattr(self, "listed", 0) + 1
        return []

    async def delete(self, key):
        if self.failing:
            raise receipt_files.ReceiptStorageError("down")
        self.deleted.append(key)


async def run(state, rounds):
    task = asyncio.create_task(receipt_cleanup.cleanup_loop(state, interval=0))
    for _ in range(rounds * 20):
        await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


def state(queue, storage):
    return SimpleNamespace(
        state=SimpleNamespace(cloudbase_pg=queue, receipt_storage=storage)
    )


def test_an_idle_instance_reads_the_queue_once_after_start():
    queue, storage = Queue(["a"]), Storage()

    asyncio.run(run(state(queue, storage), rounds=30))

    assert storage.deleted == ["a"]
    assert queue.reads == 1


def test_a_write_makes_the_next_round_read_the_queue_again():
    queue, storage = Queue(), Storage()
    application = state(queue, storage)

    async def scenario():
        task = asyncio.create_task(
            receipt_cleanup.cleanup_loop(application, interval=0)
        )
        for _ in range(200):
            await asyncio.sleep(0)
        assert queue.reads == 1
        queue.keys.append("b")
        application.state.cleanup_due = True
        for _ in range(200):
            await asyncio.sleep(0)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    asyncio.run(scenario())

    assert storage.deleted == ["b"]
    assert queue.reads == 2


def test_a_failed_deletion_is_tried_again_without_a_new_write():
    queue, storage = Queue(["a"]), Storage(failing=True)

    asyncio.run(run(state(queue, storage), rounds=30))

    assert queue.reads > 2
    assert queue.keys == ["a"]


def test_a_full_batch_is_followed_by_another_read():
    queue, storage = Queue([f"k{i}" for i in range(25)]), Storage()

    asyncio.run(run(state(queue, storage), rounds=30))

    assert len(storage.deleted) == 25
    assert queue.reads == 2  # 20 rows, then the 5 left


def test_only_writes_ask_for_a_cleanup_round():
    with TestClient(app) as client:
        app.state.cleanup_due = False
        client.get("/healthz")
        client.get("/v1/capabilities")
        assert app.state.cleanup_due is False
        client.post("/v1/trips", json={})
        assert app.state.cleanup_due is True


def test_the_inbox_is_listed_after_start_and_then_only_after_a_write(monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(receipt_cleanup.time, "monotonic", lambda: clock[0])
    storage = Storage()
    application = state(Queue(), storage)

    async def rounds():
        for _ in range(200):
            await asyncio.sleep(0)

    async def scenario():
        task = asyncio.create_task(
            receipt_cleanup.cleanup_loop(application, interval=0)
        )
        await rounds()
        assert storage.listed == 1
        clock[0] += 3 * 3600  # idle for hours: nothing is listed
        await rounds()
        assert storage.listed == 1
        application.state.last_write = clock[0]
        await rounds()
        assert storage.listed == 2
        clock[0] += 599  # not yet ten minutes
        await rounds()
        assert storage.listed == 2
        clock[0] += 1
        await rounds()
        assert storage.listed == 3
        clock[0] += 2 * 3600  # the two hours after the write are over
        await rounds()
        assert storage.listed == 3
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    asyncio.run(scenario())
