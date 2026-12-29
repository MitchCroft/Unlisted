"""Ask an installed upstream package what it knows about every place it supports, and print it as JSON.

Usage: python3 -I -B probe.py UPSTREAM_DIRECTORY AS_OF

UPSTREAM_DIRECTORY holds the unpacked `fuck_data_brokers` package. AS_OF (YYYY-MM-DD) is the date upstream is told it
is. Nothing leaves this machine: every connection that is not to the machine itself is refused and reported, and proxies
are ignored, because one on this machine would pass a request on. Upstream is imported
and used as it is; the person is made up and lives in a temporary folder that is deleted afterwards.
"""

import calendar
import hashlib
import json
import os
import socket
import sys
import tempfile
import time
import urllib.request

DAY = 86400
YEARS_CHECKED = 3
LOOPBACK = ('localhost', '127.0.0.1', '::1')
PERSON = {
    'name': 'Alex Sample',
    'email': 'alex.sample@example.org',
    'city': 'Sampletown',
    'region': '',
    'country': '',
}
SAME_REFERENCE = 'req-00000000'


def forget_surroundings():
    """Drop everything inherited, proxies and mailbox settings included, however this script was started."""
    os.environ.clear()
    urllib.request.getproxies = dict  # without this, macOS and Windows fall back to the system's proxy settings


def block_network(blocked):
    """Refuse and record every attempt to look up or connect to another machine."""

    def refuse(host):
        blocked.add(str(host))
        raise OSError('blocked by probe.py: ' + str(host))

    def guard(real, host_of):
        def guarded(*args, **kwargs):
            host = host_of(*args, **kwargs)
            return real(*args, **kwargs) if host in LOOPBACK else refuse(host)

        return guarded

    real_socket = socket.socket

    class GuardedSocket(real_socket):
        def connect(self, address):
            return super().connect(address) if self.is_local(address) else refuse(address[0])

        def connect_ex(self, address):
            return super().connect_ex(address) if self.is_local(address) else refuse(address[0])

        def sendto(self, data, *rest):
            return super().sendto(data, *rest) if self.is_local(rest[-1]) else refuse(rest[-1][0])

        def sendmsg(self, buffers, ancdata=(), flags=0, address=None):
            if address is None:  # already connected, which was checked
                return super().sendmsg(buffers, ancdata, flags)
            return super().sendmsg(buffers, ancdata, flags, address) if self.is_local(address) else refuse(address[0])

        def is_local(self, address):
            return self.family == getattr(socket, 'AF_UNIX', None) or address[0] in LOOPBACK

    socket.socket = GuardedSocket
    socket.getaddrinfo = guard(socket.getaddrinfo, lambda host, *_, **__: host)
    for lookup in ('gethostbyname', 'gethostbyname_ex', 'gethostbyaddr'):
        setattr(socket, lookup, guard(getattr(socket, lookup), lambda host: host))
    socket.getnameinfo = guard(socket.getnameinfo, lambda address, flags: address[0])
    socket.create_connection = guard(socket.create_connection, lambda address, *_, **__: address[0])


def sample_letter(run_tool, storage, place):
    """The first ordinary letter upstream writes for a new person in this place, or None if it writes none."""
    with tempfile.TemporaryDirectory(prefix='unlisted-probe-') as home:
        os.environ['FDB_HOME'] = home
        run_tool('fdb_setup', {**PERSON, 'place': place})
        run_tool('fdb_import_brokers', {})
        written = run_tool('fdb_write_letters', {'limit': 1, 'accept_warning': 'yes'})['letters']
        if not written:
            return None
        ref = written[0]['ref']
        request = storage.load()['requests'][ref]
        return (request['subject'] + '\n\n' + request['body']).replace(ref, SAME_REFERENCE)


def change_dates(laws, set_day, law, first_day, days):
    """The days on which the legal wording of this law's letter differs from the day before."""
    changes, previous = [], None
    for number in range(days + 1):
        stamp = first_day + number * DAY
        set_day(stamp)
        text = laws.request_text(law)
        if previous is not None and text != previous:
            changes.append(time.strftime('%Y-%m-%d', time.gmtime(stamp)))
        previous = text
    set_day(first_day)
    return changes


def main():
    upstream, as_of = sys.argv[1], sys.argv[2]
    blocked = set()
    forget_surroundings()
    block_network(blocked)
    sys.path.insert(0, upstream)
    import fuck_data_brokers
    from fuck_data_brokers import clock, laws, storage
    from fuck_data_brokers.mcp_server import run_tool

    # Midday UTC, so that it is the same calendar day in every place whose law upstream dates by local time.
    first_day = calendar.timegm(time.strptime(as_of, '%Y-%m-%d')) + DAY // 2
    now = [first_day]
    clock.now = lambda: now[0]

    def set_day(stamp):
        now[0] = stamp

    days = YEARS_CHECKED * 365
    places = []
    for key, (name, law) in laws.PLACES.items():
        regulator, route = laws.REGULATOR[law]
        letter = sample_letter(run_tool, storage, key)
        changes = change_dates(laws, set_day, law, first_day, days) if letter else []
        places.append({
            'key': key,
            'name': name,
            'law': law,
            'lawName': laws.LAW_NAME[law],
            'lawInEffect': laws.applicable(law),
            'deadlineDays': laws.DEADLINE_DAYS[law],
            'regulator': regulator or None,
            'regulatorRoute': route,
            'letter': 'written' if letter else 'none',
            'letterSha256': hashlib.sha256(letter.encode('utf-8')).hexdigest() if letter else None,
            'dateDependent': bool(changes),
            'letterChangesOn': changes,
        })
    result = {
        'export': {
            'upstreamVersion': fuck_data_brokers.VERSION,
            'asOf': as_of,
            'datesCheckedUntil': time.strftime('%Y-%m-%d', time.gmtime(first_day + days * DAY)),
            'places': places,
        },
        'blockedHosts': sorted(blocked),
    }
    print(json.dumps(result))


main()
