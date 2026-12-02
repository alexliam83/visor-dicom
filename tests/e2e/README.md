# Pruebas de extremo a extremo

Lanzan la app real con Playwright (en Linux sin pantalla, con `xvfb-run`).

```bash
python3 scripts/gen_test_data.py /home/user/testdata         # datos sintéticos
python3 scripts/download_test_data.py /home/user/realdata    # datos reales anonimizados
npm run build
xvfb-run -a node tests/e2e/run.js /tmp/capturas              # flujo general
xvfb-run -a node tests/e2e/zipdrop.js /tmp/capturas/zip.png  # ZIP y arrastrar
xvfb-run -a node tests/e2e/tcia.js /tmp/capturas             # series TCIA + MPR
```

`decode.js` y `visual.js` reciben una lista JSON de archivos (ver el script que la genera en el historial).
Las rutas de datos están fijadas a `/home/user/...`; ajústalas si las ejecutas en otro sitio.
