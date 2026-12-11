#!/usr/bin/env python3
"""Build a CPA-native plugin archive, without credentials or development data."""
import hashlib
from pathlib import Path
import sys
import zipfile

library=Path(sys.argv[1]);goos,arch=sys.argv[2:4]
version='0.1.30';out=Path('dist')/f'client-usage_{version}_{goos}_{arch}.zip'
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
    z.write(library,library.name)
    for path in ['README_CN.md','LICENSE','THIRD_PARTY_NOTICES.md','examples/config.yaml','assets/logo.svg','assets/logo.png']:
        z.write(path,path)
digest=hashlib.sha256(out.read_bytes()).hexdigest()
out.with_suffix(out.suffix+'.sha256').write_text(digest+'  '+out.name+'\n')
checksums = []
for artifact in sorted(out.parent.glob(f'client-usage_{version}_*.zip')):
    checksums.append(hashlib.sha256(artifact.read_bytes()).hexdigest()+'  '+artifact.name+'\n')
(out.parent/'checksums.txt').write_text(''.join(checksums))
print(out)
