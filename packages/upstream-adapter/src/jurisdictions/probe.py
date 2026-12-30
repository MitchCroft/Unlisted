"""Ask an installed upstream package what it knows about every place it supports, and print it as JSON.

Usage: probe.py UPSTREAM_DIRECTORY AS_OF [PLACE ...]

UPSTREAM_DIRECTORY holds the unpacked `fuck_data_brokers` package. AS_OF (YYYY-MM-DD) is the date upstream is told it
is. run-probe.ts starts this in the sandbox, where no connection can be made at all. The script itself refuses every
connection that is not to this machine too, and reports it: that is how the export knows whom upstream wanted to reach.
Proxies are ignored, because one on this machine would pass a request on. Upstream is imported and used as it is; the
person is made up and lives in a temporary folder that is deleted afterwards.

With places, it prints something else: how many letters and forms upstream really makes in each, for local brokers and
for each choice of brokers. That takes much longer, and checks the numbers in the export.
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
PEOPLE_SEARCH = 'people-search'  # upstream's own name for the type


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


def new_person(run_tool, storage, place, count_brokers, count_companies):
    """The first ordinary letter upstream writes for a new person in this place, or None if it writes none, the number of
    local brokers on that person's list, and the number of companies for each choice of brokers."""
    with tempfile.TemporaryDirectory(prefix='unlisted-probe-') as home:
        os.environ['FDB_HOME'] = home
        run_tool('fdb_setup', {**PERSON, 'place': place})
        run_tool('fdb_import_brokers', {})
        state = storage.load()
        local = count_brokers(place, state)
        companies = {'peopleSearch': count_companies(state, PEOPLE_SEARCH), 'all': count_companies(state, '')}
        letter = first_letter(run_tool, storage)
        # Only now, because the first letter could be one to such a seller.
        run_tool('fdb_business', {'on': 'yes'})
        companies['allWithWorkContacts'] = count_companies(storage.load(), '')
        return letter, local, companies


def first_letter(run_tool, storage):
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


def really_written(run_tool, storage, place):
    """Has upstream make every first letter and form for a new person in this place, for one choice of brokers after the
    other. Counts them, and those to local brokers."""

    def write(kind):
        while run_tool('fdb_write_letters', {'limit': 500, 'accept_warning': 'yes', 'type': kind})['letters']:
            pass
        run_tool('fdb_forms', {'limit': 500, 'type': kind})
        return storage.load()

    with tempfile.TemporaryDirectory(prefix='unlisted-probe-') as home:
        os.environ['FDB_HOME'] = home
        run_tool('fdb_setup', {**PERSON, 'place': place})
        run_tool('fdb_import_brokers', {})
        companies = {'peopleSearch': len(write(PEOPLE_SEARCH)['requests'])}
        run_tool('fdb_business', {'on': 'yes'})
        companies['peopleSearchWithWorkContacts'] = len(write(PEOPLE_SEARCH)['requests'])
        run_tool('fdb_business', {'on': 'no'})
        state = write('')
        companies['all'] = len(state['requests'])
        local = {'email': 0, 'form': 0}
        for request in state['requests'].values():
            if 'only' in state['brokers'][request['broker']]:
                local['form' if request.get('via') == 'form' else 'email'] += 1
        run_tool('fdb_business', {'on': 'yes'})
        companies['allWithWorkContacts'] = len(write('')['requests'])
        return {'localBrokers': local, 'companies': companies}


def count_eligible(kinds, tracker, state, kind):
    """Companies on this person's list that upstream's own check lets through for a first letter or a form."""
    return sum(
        1
        for key, broker in state['brokers'].items()
        if kinds.fits(key, broker, kind)
        and any(tracker.eligible_first(state, key, broker, '', forms) for forms in (False, True))
    )


def count_local(laws, regions, telecom, place, state):
    """Brokers that upstream lists for this place and not for every place. Left out are phone companies, which upstream
    writes to only after the person says that one is theirs, and brokers that it holds back from this place. Sellers of work contacts are counted apart,
    because upstream writes to none of them until the person asks for it."""
    counts = {'email': 0, 'form': 0, 'workContacts': 0}
    for key, broker in state['brokers'].items():
        if key.startswith(telecom.PREFIX) or not regions.visible(state, key):
            continue
        if ('only' in broker or broker.get('regional')) and laws.covers(place, broker, key):
            way = 'workContacts' if regions.sells_work(broker) else 'email' if broker.get('email') else 'form'
            counts[way] += 1
    return counts


def all_countries(coverage, laws, regions):
    """Every country upstream knows, with the names it accepts for each. The four regional places are not in its list of
    countries, so their names come from the places."""
    names = {code: [] for code in coverage.markets()['countries']}
    for name, code in coverage.country_names().items():
        names[code].append(name)
    countries = [
        {'code': code, 'name': name, 'otherNames': [n for n in names[code] if n not in (code.lower(), coverage.plain(name))]}
        for code, name in coverage.markets()['countries'].items()
    ]
    for place, code in regions.PLACES.items():
        countries.append({'code': code.upper(), 'name': laws.PLACES[place][0], 'otherNames': list(regions.COUNTRIES[place])})
    return countries


def countries_of(coverage, regions, place):
    """The countries upstream accepts together with this place, or 'any' for the choice that fits all others."""
    if place in regions.PLACES:
        return [regions.PLACES[place].upper()]
    if place == 'other':
        return 'any'
    return [code for code in coverage.markets()['countries'] if accepts(coverage, place, code, '')]


def all_regions(coverage, laws):
    """The states and provinces that decide the place: where upstream works out one that is smaller than its country."""
    found = []
    for code in coverage.STATES:
        places = [place for place in laws.US_PLACES if accepts(coverage, place, 'US', code)]
        found.append({'country': 'US', 'code': code, 'name': coverage.label('US-' + code), 'place': only_one(places, code)})
    for place in laws.PLACES:
        if place not in laws.US_PLACES and accepts(coverage, place, '', ''):
            market = coverage.resolve(place, '', '')
            if '-' in market:
                country, code = market.split('-')
                found.append({'country': country, 'code': code, 'name': coverage.label(market), 'place': place})
    return found


def accepts(coverage, place, country, region):
    """Whether upstream's own check of a person's address lets this combination through."""
    try:
        coverage.resolve(place, country, region)
    except coverage.errors.Oops:
        return False
    return True


def only_one(places, state):
    if len(places) != 1:
        raise SystemExit('upstream accepts ' + str(len(places)) + ' places for the state ' + state)
    return places[0]


def main():
    upstream, as_of = sys.argv[1], sys.argv[2]
    blocked = set()
    forget_surroundings()
    block_network(blocked)
    sys.path.append(upstream)
    import fuck_data_brokers
    from fuck_data_brokers import clock, coverage, kinds, laws, regions, storage, telecom, tracker
    from fuck_data_brokers.mcp_server import run_tool

    # Midday UTC, so that it is the same calendar day in every place whose law upstream dates by local time.
    first_day = calendar.timegm(time.strptime(as_of, '%Y-%m-%d')) + DAY // 2
    now = [first_day]
    clock.now = lambda: now[0]

    if sys.argv[3:]:
        print(json.dumps({place: really_written(run_tool, storage, place) for place in sys.argv[3:]}))
        return

    def set_day(stamp):
        now[0] = stamp

    def count_brokers(place, state):
        return count_local(laws, regions, telecom, place, state)

    def count_companies(state, kind):
        return count_eligible(kinds, tracker, state, kind)

    days = YEARS_CHECKED * 365
    places = []
    for key, (name, law) in laws.PLACES.items():
        regulator, route = laws.REGULATOR[law]
        letter, local_brokers, companies = new_person(run_tool, storage, key, count_brokers, count_companies)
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
            'countries': countries_of(coverage, regions, key),
            'localBrokers': local_brokers,
            'companies': companies,
        })
    result = {
        'export': {
            'upstreamVersion': fuck_data_brokers.VERSION,
            'asOf': as_of,
            'datesCheckedUntil': time.strftime('%Y-%m-%d', time.gmtime(first_day + days * DAY)),
            'places': places,
            'countries': all_countries(coverage, laws, regions),
            'regions': all_regions(coverage, laws),
        },
        'blockedHosts': sorted(blocked),
    }
    print(json.dumps(result))


main()
