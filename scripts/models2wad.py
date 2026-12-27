#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Pack 3D models into one PWAD that Doom Legacy (and the page: a room hands its PWADs to everyone in it) can load.

    scripts/models2wad.py SOURCE... OUT.wad [--sprites TROO,POSS,...]

SOURCE is a directory, or a .pk3/.zip: a model pack for GZDoom (MODELDEF, with MD2 and MD3 models), or an old Legacy one
(md2.dat and md2/). A later SOURCE wins. --sprites: only the models of these sprites, for a smaller file.

What Doom Legacy cannot use is left out, and named: other kinds of models, and definitions without a sprite of theirs.
Skins that are not PCX, PNG or TGA are converted when Pillow is installed (python-pillow on Arch).
See doco/browser/10-models.md.
"""
import io
import os
import re
import struct
import sys
import zipfile

LIMIT = 32 * 1024 * 1024        # of one file, as in src/r_model.c


def read_source(path):
    files = {}
    if os.path.isdir(path):
        for d, _, names in os.walk(path):
            for n in names:
                p = os.path.join(d, n)
                files[os.path.relpath(p, path).replace(os.sep, '/')] = (lambda p=p: open(p, 'rb').read())
    else:
        z = zipfile.ZipFile(path)
        for i in z.infolist():
            if not i.is_dir() and i.file_size <= LIMIT:
                files[i.filename.replace('\\', '/')] = (lambda i=i: z.read(i))
    return files


def base(p):
    return re.split(r'[/\\]', p)[-1]


def stem(p):
    return re.sub(r'\.[^./\\]*$', '', p)


class Files:
    def __init__(self, sources):
        self.by_path = {}
        for s in sources:
            for p, f in read_source(s).items():
                self.by_path[p.lower()] = f

    def find(self, path, name, kinds):
        """The file, as GZDoom looks for it, and then more freely: by its name in any directory, without its extension."""
        name = name.replace('\\', '/').lower()
        path = path.replace('\\', '/').lower().strip('/')
        for p in ('%s/%s' % (path, name), name, '%s/%s' % (path, base(name))):
            if p.strip('/') in self.by_path:
                return p.strip('/')
        for p in sorted(self.by_path):
            if stem(base(p)) == stem(base(name)) and os.path.splitext(p)[1] in kinds and (not path or p.startswith(path)):
                return p
        for p in sorted(self.by_path):
            if stem(base(p)) == stem(base(name)) and os.path.splitext(p)[1] in kinds:
                return p
        return None

    def read(self, p):
        return self.by_path[p]()


TOKEN = re.compile(r'\s*(?:(//[^\n]*|/\*.*?\*/)|"([^"\n]*)"?|([{}])|([^\s{}"]+))', re.S)


def tokens(text):
    """(token, is it the last of its line, quoted)."""
    out, pos = [], 0
    while True:
        m = TOKEN.match(text, pos)
        if not m:
            return out
        pos = m.end()
        if m.group(1) is None:
            t = m.group(2) if m.group(2) is not None else m.group(3) or m.group(4)
            rest = text[pos:].split('\n', 1)[0].strip()
            out.append((t, not rest or rest.startswith('//'), m.group(2) is not None))


KINDS_MODEL = ('.md2', '.md3')
KINDS_SKIN = ('.pcx', '.png', '.tga', '.jpg', '.jpeg', '.dds', '.bmp', '.gif', '.webp')


class Packer:
    def __init__(self, files, only):
        self.files, self.only = files, only
        self.lumps, self.names, self.text, self.left_out = [], {}, [], []

    def lump(self, p, skin):
        """The lump for a file, made once. None when it cannot be used."""
        if p in self.names:
            return self.names[p]
        data = self.files.read(p)
        kind = data[:4]
        if skin and not (data[:8] == b'\x89PNG\r\n\x1a\n' and data[28:29] == b'\0' or data[:1] == b'\n' and data[2:4] == b'\1\x08' and data[65:66] == b'\1' or p.endswith('.tga')):
            try:
                from PIL import Image
                b = io.BytesIO()
                Image.open(io.BytesIO(data)).convert('RGBA').save(b, 'PNG')
                data = b.getvalue()
            except ImportError:
                self.left_out.append('%s: not a PCX, PNG or TGA (with Pillow installed it is converted)' % p)
                data = None
            except Exception as e:
                self.left_out.append('%s: %s' % (p, e))
                data = None
        elif not skin and kind not in (b'IDP2', b'IDP3'):
            self.left_out.append('%s: not MD2 or MD3' % p)
            data = None
        name = None
        if data is not None:
            name = 'MDL%05d' % len(self.lumps)
            self.lumps.append((name, data, p))
        self.names[p] = name
        return name

    def own_skins(self, p):
        """The names of the skins that the model itself has, by surface."""
        d = self.files.read(p)
        text = lambda b: b.split(b'\0', 1)[0].decode('latin-1')
        out = []
        try:
            if d[:4] == b'IDP2':
                n, o = struct.unpack_from('<i', d, 20)[0], struct.unpack_from('<i', d, 44)[0]
                out = [text(d[o:o + 64]) if n > 0 else '']
            elif d[:4] == b'IDP3':
                pos = struct.unpack_from('<i', d, 100)[0]
                for _ in range(min(64, struct.unpack_from('<i', d, 84)[0])):
                    n, o, end = (struct.unpack_from('<i', d, pos + k)[0] for k in (76, 92, 104))
                    out.append(text(d[pos + o:pos + o + 64]) if n > 0 else '')
                    pos += end
        except struct.error:
            pass
        return out

    def modeldef(self, where, text, depth=0):
        t = tokens(text)
        i = 0
        while i < len(t):
            word = t[i][0].lower()
            if word == '#include' and i + 1 < len(t):
                p = self.files.find('', t[i + 1][0], ('.txt', ''))
                if p and depth < 8:
                    self.modeldef(p, self.files.read(p).decode('latin-1'), depth + 1)
                i += 2
                continue
            if word != 'model' or i + 2 >= len(t) or t[i + 2][0] != '{':
                self.left_out.append('%s: the rest of it, from "%s": not understood' % (where, t[i][0]))
                return
            end = i + 3
            while end < len(t) and not (t[end][0] == '}' and not t[end][2]):
                end += 1
            self.block(where, t[i + 1][0], t[i + 3:end])
            i = end + 1

    def block(self, where, cls, t):
        path, models, skins, out, sprites, i = '', {}, {}, [], set(), 0
        while i < len(t):
            word, args = t[i][0].lower(), [x[0] for x in t[i + 1:i + 5]]
            if word == 'path' and args:
                path, i = args[0], i + 2
            elif word == 'model' and len(args) > 1:
                models[args[0]], i = args[1], i + 3
            elif word == 'skin' and len(args) > 1:
                skins[(args[0], None)], i = args[1], i + 3
            elif word == 'surfaceskin' and len(args) > 2:
                skins[(args[0], args[1])], i = args[2], i + 4
            elif word in ('frameindex', 'frame') and len(args) > 3:
                if not self.only or args[0].upper() in self.only:
                    out.append('%s %s %s %s "%s"' % (t[i][0], args[0], args[1], args[2], args[3]) if word == 'frame'
                               else '%s %s %s %s %s' % (t[i][0], *args))
                    sprites.add(args[0].upper())
                i += 5
            else:
                line = [t[i][0]]
                while not t[i][1] and i + 1 < len(t):
                    i += 1
                    line.append(t[i][0])
                out.append(' '.join(line))
                i += 1
        if not sprites or not models:
            return
        head = []
        for n, name in sorted(models.items()):
            p = self.files.find(path, name, KINDS_MODEL)
            lump = self.lump(p, False) if p else None
            if not lump:
                self.left_out.append('%s: model %s (%s): %s' % (where, cls, ' '.join(sorted(sprites)), '%s is not there' % name if not p else 'left out'))
                return
            head.append('Model %s "%s"' % (n, lump))
            own = self.own_skins(p)
            for s, skin in enumerate(own):
                named = skins.get((n, str(s))) or skins.get((n, None))
                f = self.files.find(path, named or skin, KINDS_SKIN) if (named or skin) else None
                lump = self.lump(f, True) if f else None
                if lump:
                    head.append(('Skin %s "%s"' % (n, lump)) if len(own) == 1 else 'SurfaceSkin %s %d "%s"' % (n, s, lump))
                else:
                    self.left_out.append('%s: no skin %s (it will be grey)' % (p, named or skin or '-'))
        self.text.append('Model %s\n{\n%s\n}\n' % (cls, '\n'.join('    ' + s for s in head + out)))

    def md2dat(self, where, text):
        folder = os.path.dirname(where)
        for line in text.splitlines():
            w = line.split()
            if len(w) < 4 or w[0].startswith('#') or self.only and w[0].upper() not in self.only:
                continue
            p = self.files.find(folder if folder.endswith('md2') else (folder + '/md2').strip('/'), w[1], ('.md2',))
            if not p or not self.lump(p, False):
                self.left_out.append('%s: %s (%s) is not there' % (where, w[1], w[0]))
                continue
            d = self.files.read(p)
            n = max(1, struct.unpack_from('<i', d, 40)[0]) if len(d) >= 44 else 1
            # as parse_md2dat of src/r_model.c
            s = float(w[2]) / 2
            t = 'Model 0 "%s" Scale %g %g %g\nZOffset %g\n' % (p, s, s, s, float(w[3]))
            t += '\n'.join('FrameIndex %s %s 0 %d' % (w[0], chr(65 + k), k % n) for k in range(26))
            self.block(where, w[0], tokens(t))


def main(argv):
    only = set()
    if '--sprites' in argv:
        i = argv.index('--sprites')
        only = {s.upper() for s in argv[i + 1].split(',')} if i + 1 < len(argv) else set()
        del argv[i:i + 2]
    if len(argv) < 3 or argv[1].startswith('-') or not argv[-1].lower().endswith('.wad') or os.path.isdir(argv[-1]):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    files = Files(argv[1:-1])
    pk = Packer(files, only)
    included = set()
    defs = [p for p in files.by_path if stem(base(p)) == 'modeldef' or base(p) == 'modeldef']
    for p in defs:
        for m in re.finditer(r'#include\s+"([^"]+)"', files.read(p).decode('latin-1')):
            included.add(m.group(1).replace('\\', '/').lower())
    for p in sorted(files.by_path):
        if base(p) == 'md2.dat':
            pk.md2dat(p, files.read(p).decode('latin-1'))
    for p in sorted(defs):
        if p not in included:
            pk.modeldef(p, files.read(p).decode('latin-1'))
    for s in sorted(set(pk.left_out)):
        print('left out: ' + s)
    if not pk.text:
        print('no models that Doom Legacy can use', file=sys.stderr)
        return 1
    data, directory = b'', b''
    for name, b, _ in [('MODELDEF', '\n'.join(pk.text).encode('latin-1'), '')] + pk.lumps:
        directory += struct.pack('<ii8s', 12 + len(data), len(b), name.encode())
        data += b
    with open(argv[-1], 'wb') as f:
        f.write(struct.pack('<4sii', b'PWAD', len(pk.lumps) + 1, 12 + len(data)) + data + directory)
    print('%s: %d definitions, %d models and skins, %.1f MB' % (argv[-1], len(pk.text), len(pk.lumps), (len(data) + 12) / 1e6))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
