"""Small offline issuer example. Run with uv run --with wasmtime tools/cards/prepare.py."""
import hashlib
import json
from pathlib import Path

from wasmtime import Engine, Instance, Module, Store

ROOT = Path(__file__).resolve().parents[2]


def unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("Duplicate member")
    return result


def invoke(card_use, request=None):
    """Return UTF-8 bytes. Keep the Bundle out of Python's floating-point JSON writer."""
    index = json.loads((ROOT / "preparation.json").read_bytes())
    pin = index["modules"][card_use]
    data = (ROOT / "web/generated/wasm/prepare" / pin["file"]).read_bytes()
    if len(data) != pin["bytes"] or hashlib.sha256(data).hexdigest() != pin["sha256"]:
        raise ValueError("Wrong preparation module")
    engine = Engine()
    store = Store(engine)
    exports = Instance(store, Module(engine, data), []).exports(store)
    memory = exports["memory"]
    if request is None:
        size = exports["describe"](store)
    else:
        json.loads(request, object_pairs_hook=unique)
        address = exports["input"](store, len(request))
        if not address:
            raise ValueError("Request size outside the module limit")
        memory.write(store, request, address)
        size = exports["apply"](store)
    start = exports["output_ptr"](store)
    result = bytes(memory.read(store, start, start + size))
    if len(result) != size:
        raise ValueError("Invalid result length")
    decoded = json.loads(result)
    if "error" in decoded:
        raise ValueError(decoded["error"])
    return result


if __name__ == "__main__":
    modules = json.loads((ROOT / "preparation.json").read_bytes())["modules"]
    for name in modules:
        description = json.loads(invoke(name))
        assert description["abi"] == 1 and description["cardUse"] == name
        print(name, len(description["operations"]))
    bundle = (ROOT / "cards/order/cycle-log-v1.fixture.json").read_bytes()
    request = (b'{"operation":"cycle-log/v1","parameters":{"incidental":true,'
               b'"addresses":"resource-index"},"bundle":' + bundle + b'}')
    response = invoke("cycle-log", request)
    assert b'"value":1.50' in response
    result = json.loads(response)
    assert result["changed"] and result["receipt"]["sourceIndices"] == [1, 4, 2, 3, 0]
    print("Verified cycle ordering and exact decimal spelling")
