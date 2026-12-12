"""Stage only the verified teaching release for Netlify."""
import hashlib
from pathlib import Path
import shutil
import sys
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "scripts"))
from package_release import release_files

stage = root / "data/derived/netlify"
tools = root / ".tools"
def write(name, blob):
    dest = stage / name
    dest.parent.mkdir(exist_ok=True, parents=True)
    dest.write_bytes(blob)

files = release_files()
for folder in ("demo","starter","queries","runtime","data","functions","public"):
    if (stage / folder).exists():
        shutil.rmtree(stage / folder)
for key, blob in files.items():
    if key.startswith("demo/public/"):
        if key.endswith("index.html"):
            blob = blob.replace(b"<body>", b'<body data-edition="starter" data-hosted>')
        write(key[5:], blob)
        if key == "demo/public/ui.js":
            write(key[:-3]+".mjs", blob)
    elif key.startswith(("starter/", "queries/")):
        write(key, blob)
        write("public/" + key, blob)
    elif key.startswith("demo/") or key.startswith("data/curated/") and key.endswith("-protocol.json"):
        if key == "demo/teaching-case.mjs":
            blob = blob.replace(b"./public/ui.js", b"./public/ui.mjs")
        write(key, blob)
binary = (tools / "relate-linux-amd64").read_bytes()
if hashlib.sha256(binary).hexdigest() != "b4c5e0884d93d4ecc4af15e4e618dc3750814c7861f021aa60dcf13b7ff90c93":
    raise ValueError("Invalid Linux Relate 1.6.0")
write("runtime/relate",binary)
for lib in ["ld-linux-x86-64.so.2","libm.so.6","libc.so.6"]:
    write("runtime/"+lib,(tools / "libc/lib/x86_64-linux-gnu" / lib).read_bytes())
write("functions/graph.mjs",(root/"deploy/graph.mjs").read_bytes())
write("netlify.toml",(root/"deploy/netlify.toml").read_bytes())
write("demo/package.json", b'{"type":"module"}')
