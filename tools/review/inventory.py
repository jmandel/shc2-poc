"""Compare committed trees without checking them out. Use the same rules for all."""
import collections
import json
import pathlib
import subprocess
import sys
import tarfile


def group(name):
    p = pathlib.PurePosixPath(name)
    if 'fsh-generated' in p.parts or p.parts[0] == 'measurements':
        return 'Generated profiles and measurements'
    if p.suffix not in {'.ts', '.tsx', '.js', '.jsx', '.css', '.html', '.py', '.rs', '.sh', '.mjs', '.fsh'}:
        return 'Other tracked files'
    if '.test.' in name or 'tests' in p.parts or p.stem == 'proptests':
        return 'Tests'
    return {'src': 'Library', 'web': 'Website', 'tools': 'Tools', 'crates': 'Rust engine and tools',
            'codecs': 'Card code and FSH', 'verify': 'Verification'}.get(p.parts[0], 'Other source')


def count(ref):
    counts = collections.defaultdict(lambda: [0, 0, 0])
    with subprocess.Popen(['git', 'archive', ref], stdout=subprocess.PIPE) as git:
        with tarfile.open(fileobj=git.stdout, mode='r|') as tree:
            for entry in tree:
                if not entry.isfile():
                    continue
                data = tree.extractfile(entry).read()
                row = counts[group(entry.name)]
                row[0] += 1
                row[1] += len(data.splitlines()) if b'\0' not in data else 0
                row[2] += len(data)
                if entry.name == 'package.json':
                    package = json.loads(data)
        if git.wait():
            raise SystemExit('archive failed')
    return counts, package


refs = sys.argv[1:] or ['944c887', 'cdd1db7', 'HEAD']
trees = [count(ref) for ref in refs]
print('| Group | ' + ' | '.join(refs) + ' |')
print('|---|' + '---:|' * len(refs))
for key in sorted(set().union(*(counts for counts, _ in trees))):
    print('|', key, '|', ' | '.join(' / '.join(f'{x:,}' for x in counts[key]) for counts, _ in trees), '|')
for key in ('dependencies', 'devDependencies', 'scripts'):
    print('|', key, '|', ' | '.join(str(len(p.get(key, {}))) for _, p in trees), '|')
