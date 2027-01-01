"""The home network this computer is on, so that nobody has to know its numbers to let a phone in.

Only ever a proposal: a network counts as home when a manager says so. It is read from the kernel's own table of
routes, so nothing is asked of anybody. Where there is no such table (Windows, macOS) nothing is proposed.
"""
from __future__ import annotations

import ipaddress
from pathlib import Path

ROUTES = Path("/proc/net/route")
CONTAINER_MARKS = (Path("/.dockerenv"), Path("/run/.containerenv"))

HOME_RANGES = tuple(ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))
# A home is at most this wide. A wider route is a company's or a provider's, and is left to somebody who knows it.
WIDEST = 16
# What Docker and Podman give a container of its own. Everybody would arrive there from one address, so whoever gets in
# from anywhere would count as being at home.
CONTAINER_RANGES = tuple(ipaddress.ip_network(n) for n in ("172.16.0.0/12", "10.88.0.0/15", "10.0.2.0/24"))


def _address(written: str) -> ipaddress.IPv4Address:
    """The kernel writes an address as hexadecimal in the computer's own byte order, which is little-endian here."""
    return ipaddress.IPv4Address(int.from_bytes(bytes.fromhex(written), "little"))


def _within(network: ipaddress.IPv4Network, ranges) -> bool:
    return any(network.subnet_of(each) for each in ranges)


def home_networks(routes: Path = ROUTES, *, in_container: bool | None = None) -> list[str]:
    """The private networks the way out of this house leads through: those with the router in them. A virtual network
    beside them (containers, machines, a tunnel) has no router of the house, and is not proposed."""
    if in_container is None:
        in_container = any(mark.exists() for mark in CONTAINER_MARKS)
    try:
        rows = [line.split() for line in routes.read_text(encoding="ascii").splitlines()[1:]]
        table = [(row[0], ipaddress.ip_network((_address(row[1]), str(_address(row[7])))), _address(row[2])) for row in rows]
    except (OSError, ValueError, IndexError):
        return []
    routers = [(interface, gateway) for interface, network, gateway in table if network.prefixlen == 0]
    found = [network for interface, network, gateway in table
             if int(gateway) == 0 and network.prefixlen >= WIDEST and _within(network, HOME_RANGES)
             and any(interface == way and router in network for way, router in routers)
             and not (in_container and _within(network, CONTAINER_RANGES))]
    return list(dict.fromkeys(str(network) for network in found))
