"""Create launch arguments for the upstream Direct TCP mode without launching anything."""

from ipaddress import IPv4Address


def validate_port(port):
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Expected a TCP port from 1 to 65535")
    return port


def host_arguments(session, port=None):
    resolved = validate_port(session["defaultPort"] if port is None else port)
    return [f"{session['hostFlag']}={resolved}"]


def join_arguments(session, address, port=None):
    ip = IPv4Address(address)
    if ip.is_unspecified or ip.is_multicast or ip.is_reserved:
        raise ValueError("Expected a usable IPv4 address")
    resolved = validate_port(session["defaultPort"] if port is None else port)
    return [f"{session['joinFlag']}={ip}:{resolved}"]
