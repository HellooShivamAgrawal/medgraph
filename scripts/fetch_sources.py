"""Fetch the pinned upstream files into separate local source directories."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import platform
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MONDO = "https://github.com/monarch-initiative/mondo/releases/download/v2026-12-01"
HPO = "https://github.com/obophenotype/human-phenotype-ontology/releases/download/v2026-09-01"
RELATE = "https://github.com/relatedb/relate/releases/download/v1.6.0"
DDXPLUS = "https://huggingface.co/datasets/aai530-group6/ddxplus/resolve/2ad986acc1ec62fb4a94171acc43f4fdd5bfde53"
DDX_FILES = ("release_conditions.json", "release_evidences.json", "train.csv", "validate.csv", "test.csv")
ONTOLOGIES = {
    "mondo.obo": f"{MONDO}/mondo.obo",
    "hp.obo": f"{HPO}/hp.obo",
    "phenotype.hpoa": f"{HPO}/phenotype.hpoa",
}
SOURCE_HASHES = {
    "mondo.obo": "925a531c463303ea2c00e00ba9c9b36a9651ffcea288134f0bc5c40ee50d65b9",
    "hp.obo": "93dace952fcb3ec4728818857f6ba76bc2d5312f4d83266519b8694b8e798f22",
    "phenotype.hpoa": "e89aa39c8f97bf5a52c5d160f9250a603681d630ade8ec2679d84ac5aece1f72",
    "release_conditions.json": "61e16706a2ab78efb997bab8a865c83b46151b10b0377b63530745f1e18e71a8",
    "release_evidences.json": "281c78b044ae60514e28ecc9052d08a8225dd3e2db3f00f8788b99c47b05e0c0",
    "test.csv": "f7ac3eae934c85780fc9b109a6cac5771540619a02690bee6fc0ab402baec186",
    "train.csv": "93933e9a9a7a00d618a931deda7767485af299fe4635bf189a7c63b510e8b172",
    "validate.csv": "b84733533bff01daa1d47d27a0cd4d684bb54a0fc20d80aaee1250ff8ff989ed",
}
SIGNER = (
    "relate-release ssh-ed25519 "
    "AAAAC3NzaC1lZDI1NTE5AAAAIHgv/GHY5mtv/HopH/J/T7KrTT7eOVFEG2ueT4iRKwbK"
)


# Verbatim v1.6.0 release files. Keeping this signed list alongside the key
# lets a first run fetch just the executable and later runs work offline.
RELATE_SUMS = b"""# relate-release-version: v1.6.0
b4c5e0884d93d4ecc4af15e4e618dc3750814c7861f021aa60dcf13b7ff90c93  relate-linux-amd64
166cdc73305e44ec147217394dba749cb5d70b38be22118ade14ad6459ca4193  relate-linux-arm64
05503052e16476c746db4a63d755fb904e1cb8b174142854749a63a2eecf89fb  relate-darwin-amd64
95e71a754ec01b482e787b3e8ebc79eb2849683978412a7f03515dec5680f16b  relate-darwin-arm64
1c0d660395a977741d90779481a255c396a6bff8f0288136a1b9637e5bf41d19  relate-windows-amd64.exe
ee2c82f1f5dc5e7cb81bd6b4461ec45b041151694db2fbe25dfd1775a9ba7c01  assets.json
"""
RELATE_SIGNATURE = b"""-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgeC/8Ydjma2/8eikf8n9PsqtNPt
45UUQba55PiJErBsoAAAAOcmVsYXRlLXJlbGVhc2UAAAAAAAAABnNoYTUxMgAAAFMAAAAL
c3NoLWVkMjU1MTkAAABAG9ZtcAaiSJfHulF+4XD/COJbnryPKbovcJiQ+qBtWWew1e/aLa
nmwagsMDcfNmAk5Nru8Kxz051Y9ONlwugJCg==
-----END SSH SIGNATURE-----
"""


def digest(path):
    hasher = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def check_source(path, expected=None):
    expected = expected or SOURCE_HASHES.get(path.name)
    if expected and digest(path) != expected:
        raise ValueError(f"Source checksum mismatch: {path}")


def download(url, path, expected=None):
    if path.is_file():
        check_source(path, expected)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as directory:
        incoming = Path(directory) / path.name
        subprocess.run([
            "curl", "-fsSL", "--connect-timeout", "12", "--max-time", "300",
            "--retry", "1", url, "-o", str(incoming),
        ], check=True)
        check_source(incoming, expected)
        incoming.replace(path)
        print(f"Saved {path.relative_to(ROOT)}", flush=True)


def verify_relate_signature():
    with tempfile.TemporaryDirectory() as directory:
        allowed = Path(directory) / "allowed_signers"
        allowed.write_text(SIGNER + "\n", encoding="utf-8")
        signature = Path(directory) / "SHA256SUMS.sig"
        signature.write_bytes(RELATE_SIGNATURE)
        subprocess.run([
            "ssh-keygen", "-Y", "verify", "-f", str(allowed), "-I", "relate-release",
            "-n", "relate-release", "-s", str(signature),
        ], input=RELATE_SUMS, check=True)


def fetch_relate():
    """Install one verified executable or check the cached copy without network access."""
    system = platform.system().lower()
    machine = platform.machine().lower()
    architecture = {"x86_64": "amd64", "aarch64": "arm64"}.get(machine, machine)
    extension = ".exe" if system == "windows" else ""
    asset = f"relate-{system}-{architecture}{extension}"
    lines = RELATE_SUMS.decode("ascii").splitlines()
    if lines[0] != "# relate-release-version: " + RELATE.rsplit("/", 1)[1]:
        raise ValueError("Relate manifest version mismatch")
    binaries = {name: checksum for checksum, name in (line.split() for line in lines[1:])}
    if asset not in binaries:
        raise ValueError(f"No pinned Relate executable for {system}/{architecture}. Set RELATE_BIN to a compatible CLI.")
    binary = ROOT / ".tools" / ("relate" + extension)
    if not binary.is_file():
        verify_relate_signature()
    # The download helper checks the digest before publishing the executable.
    download(f"{RELATE}/{asset}", binary, expected=binaries[asset])
    if not binary.stat().st_mode & 0o111:
        binary.chmod(0o755)
    return binary


def main():
    subprocess.run([str(fetch_relate()), "--version"], check=True)
    jobs = [(url, ROOT / "data/raw" / name) for name, url in ONTOLOGIES.items()]
    jobs.extend((f"{DDXPLUS}/{name}", ROOT / "data/raw/ddxplus" / name) for name in DDX_FILES)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda job: download(*job), jobs))


if __name__ == "__main__":
    main()
