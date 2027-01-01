"""The network proposed as home in the first setup: read from the routes, private, and never more than a proposal."""
import pytest

from oneshelf.auth.home_network import home_networks

HEAD = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"


def hexed(address: str) -> str:
    return bytes(int(part) for part in reversed(address.split("."))).hex().upper()


def table(tmp_path, *routes):
    """Each route: interface, destination, gateway, mask."""
    path = tmp_path / "route"
    path.write_text(HEAD + "".join(f"{i}\t{hexed(d)}\t{hexed(g)}\t0003\t0\t0\t100\t{hexed(m)}\t0\t0\t0\n" for i, d, g, m in routes))
    return path


ROUTER = ("eth0", "0.0.0.0", "192.168.8.1", "0.0.0.0")
HOME = ("eth0", "192.168.8.0", "0.0.0.0", "255.255.255.0")


def test_it_is_the_network_the_router_is_in(tmp_path):
    assert home_networks(table(tmp_path, ROUTER, HOME), in_container=True) == ["192.168.8.0/24"]


def test_networks_without_the_router_of_the_house_are_not_proposed(tmp_path):
    beside = [("docker0", "172.17.0.0", "0.0.0.0", "255.255.0.0"), ("virbr0", "192.168.122.0", "0.0.0.0", "255.255.255.0"),
              ("tun0", "10.8.0.0", "0.0.0.0", "255.255.255.0"), ("tun0", "0.0.0.0", "0.0.0.0", "0.0.0.0")]
    assert home_networks(table(tmp_path, *beside, ROUTER, HOME), in_container=False) == ["192.168.8.0/24"]
    assert home_networks(table(tmp_path, *beside, HOME), in_container=False) == []           # no way out, nothing known


@pytest.mark.parametrize("gateway,network,mask", [
    ("203.0.113.1", "203.0.113.0", "255.255.255.0"),         # a server with a public address
    ("100.64.0.1", "100.64.0.0", "255.255.0.0"),             # a provider's own range
    ("10.0.0.1", "10.0.0.0", "255.0.0.0"),                   # far wider than a home
])
def test_only_a_private_network_of_the_size_of_a_home_is_proposed(tmp_path, gateway, network, mask):
    routes = table(tmp_path, ("eth0", "0.0.0.0", gateway, "0.0.0.0"), ("eth0", network, "0.0.0.0", mask))
    assert home_networks(routes, in_container=False) == []


def test_the_network_a_container_has_to_itself_is_not_a_home(tmp_path):
    """Everybody arrives there from one address, a visitor from the internet included."""
    routes = table(tmp_path, ("eth0", "0.0.0.0", "172.18.0.1", "0.0.0.0"), ("eth0", "172.18.0.0", "0.0.0.0", "255.255.0.0"))
    assert home_networks(routes, in_container=True) == []
    assert home_networks(routes, in_container=False) == ["172.18.0.0/16"]


def test_without_a_table_of_routes_nothing_is_proposed(tmp_path):
    assert home_networks(tmp_path / "none") == []
    (tmp_path / "odd").write_text(HEAD + "eth0\tnonsense\n")
    assert home_networks(tmp_path / "odd") == []
