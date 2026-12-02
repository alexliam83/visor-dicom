"""Descarga estudios reales anonimizados para pruebas.

- pydicom-data y pylibjpeg-data (GitHub): ~170 archivos de muchas modalidades y
  sintaxis de transferencia (JPEG, JPEG-LS, JPEG 2000, HTJ2K, RLE, big endian...).
- TCIA (The Cancer Imaging Archive, datos públicos anonimizados): una serie de
  CT, PT, MG, CR, DX y MR, guardadas como ZIP.

Uso: python3 scripts/download_test_data.py realdata
"""
import json, os, subprocess, sys, urllib.parse, urllib.request

out = sys.argv[1] if len(sys.argv) > 1 else 'realdata'
os.makedirs(os.path.join(out, 'tcia'), exist_ok=True)
for repo in ('pydicom/pydicom-data', 'pydicom/pylibjpeg-data'):
    dest = os.path.join(out, repo.split('/')[1])
    if not os.path.exists(dest):
        subprocess.run(['git', 'clone', '-q', '--depth', '1', f'https://github.com/{repo}', dest], check=True)

B = 'https://services.cancerimagingarchive.net/nbia-api/services/v1/'
def get(ep, **q):
    with urllib.request.urlopen(B + ep + '?' + urllib.parse.urlencode(q), timeout=120) as r:
        return json.load(r)

PICKS = [
    ('LIDC-IDRI', 'CT', (120, 140), 'CT_torax_LIDC'),
    ('ACRIN-NSCLC-FDG-PET', 'PT', (150, 350), 'PT_FDG'),
    ('CMMD', 'MG', (4, 4), 'MG_mamografia'),
    ('COVID-19-NY-SBU', 'CR', (1, 1), 'CR_torax'),
    ('COVID-19-NY-SBU', 'DX', (1, 1), 'DX_torax'),
    ('Prostate-MRI-US-Biopsy', 'MR', (20, 30), 'MR_prostata'),
]
for col, mod, (lo, hi), name in PICKS:
    dest = os.path.join(out, 'tcia', name + '.zip')
    if os.path.exists(dest):
        continue
    series = [x for x in get('getSeries', Collection=col, Modality=mod) if lo <= int(x.get('ImageCount', 0)) <= hi]
    uid = series[0]['SeriesInstanceUID']
    urllib.request.urlretrieve(B + 'getImage?' + urllib.parse.urlencode({'SeriesInstanceUID': uid}), dest)
    print(name, series[0].get('ImageCount'), 'imágenes')
