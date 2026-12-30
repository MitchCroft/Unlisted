"""Ask an installed upstream package how it reads some broker replies, and print the answers as JSON.

Usage: classify.py < TEXTS

run-classifier.ts starts it in the sandbox, where the unpacked `fuck_data_brokers` package can be imported. TEXTS is a
JSON array of texts. Upstream is imported and used as it is: only its built-in and shared rules apply, not rules a
person taught it. Every use of the network is refused, and nothing is sent or saved.
"""

import json
import sys


def refuse_network(event, _args):
    if event.startswith('socket.') and event != 'socket.__new__':
        raise OSError('refused by classify.py: ' + event)


def main():
    sys.addaudithook(refuse_network)
    import fuck_data_brokers
    from fuck_data_brokers import replies

    texts = json.load(sys.stdin.buffer)
    print(json.dumps({
        'upstreamVersion': fuck_data_brokers.VERSION,
        'classes': [replies.classify(text) for text in texts],
    }))


main()
