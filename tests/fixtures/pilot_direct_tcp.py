"""Synthetic socket and wallet fixture. It does not implement the mod protocol."""

import argparse
import json
import socket
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def host(ready):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(4)
        pending = ready.with_suffix(".tmp")
        pending.write_text(str(listener.getsockname()[1]), encoding="ascii")
        pending.rename(ready)
        connection, _ = listener.accept()
        connection.settimeout(4)
        with connection, connection.makefile("rwb") as wire:
            yield wire


def run_host(ready):
    with host(ready) as wire:
        request = json.loads(wire.readline())
        if request != {"op": "sell-fixture"}:
            raise ValueError("Unexpected test request")
        wallet = 25 + 7
        wire.write(json.dumps({"wallet": wallet}).encode() + b"\n")
        wire.flush()
        print(wallet, flush=True)


def run_client(endpoint):
    address, port = endpoint.rsplit(":", 1)
    if address != "127.0.0.1":
        raise ValueError("Fixture must use loopback")
    with socket.create_connection((address, int(port)), timeout=4) as connection, connection.makefile("rwb") as wire:
        wire.write(b'{"op":"sell-fixture"}\n')
        wire.flush()
        print(json.loads(wire.readline())["wallet"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--coop-host-direct", action="store_true")
    group.add_argument("--coop-join-direct")
    parser.add_argument("--ready-file", type=Path)
    arguments = parser.parse_args()
    if arguments.coop_host_direct:
        run_host(arguments.ready_file)
    else:
        run_client(arguments.coop_join_direct)
