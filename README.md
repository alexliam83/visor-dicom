# Visor DICOM

Visor DICOM de escritorio para Windows y macOS, hecho con Electron, Vite y Cornerstone3D.

## Qué hace (versión 0.1)

- Abre archivos sueltos, carpetas, CD/DVD o ZIP (también ZIP dentro de ZIP) con Ctrl+O / Ctrl+Mayús+O o arrastrándolos a la ventana.
- Lista de estudios con buscador y miniaturas de series; arrastra una serie a cualquier visor.
- Disposiciones 1×1, 1×2, 2×2, 2×3 y 3×3; doble clic para maximizar un visor.
- Ventana/nivel, desplazar, zoom, recorrer cortes (rueda), lupa.
- Medidas: longitud, ángulo, Cobb, ROI elíptica/rectangular/a mano alzada (media, DE, área, mín/máx), sonda, flecha con texto, bidireccional.
- Invertir, rotar, voltear, restablecer; presets de ventana/nivel (teclas 1–8).
- Cine con FPS ajustables y barra de corte; sincronización de posición y W/L entre series.
- MPR (axial, sagital, coronal) con cruz de referencia, MIP/MinIP con grosor de slab, y volumen 3D con presets.
- Ventana de etiquetas DICOM: búsqueda, categorías, secuencias anidadas, privadas, cambios entre imágenes, exportar TXT/JSON.
- Exportar captura PNG con anotaciones y textos.
- PACS clásico DICOM (solo escritorio): verificar (C-ECHO), buscar (C-FIND), descargar con C-MOVE (con servidor de recepción local) o C-GET, y enviar con C-STORE. Para C-MOVE hay que dar de alta este equipo en el PACS con su AE Title (por defecto `VISORDICOM`), su IP y el puerto de recepción (por defecto 11112).
- Cliente DICOMweb (Ctrl+P o botón PACS): varios servidores, autenticación básica o token (credenciales cifradas con el almacén del sistema), búsqueda QIDO-RS por paciente, ID, accession, descripción, modalidad y fechas, descarga WADO-RS serie a serie con progreso y caché local, y envío del estudio abierto con STOW-RS.
- Tema claro, oscuro o del sistema.

## Desarrollo

```bash
npm install
npm run dev      # Vite + Electron con recarga en caliente
npm start        # compila y abre la app
```

Datos de prueba sintéticos (necesita Python con `pydicom` y `numpy`):

```bash
python3 scripts/gen_test_data.py testdata
```

## Instaladores

- Windows: `npm run dist:win` (genera instalador NSIS y versión portable en `release/`).
- macOS: `npm run dist:mac` (genera `.dmg`, sin firmar).
- Cada push a `main` compila los instaladores de Windows y macOS en GitHub Actions; se descargan desde la pestaña *Actions* → ejecución → *Artifacts*.

## iPad y iPhone

La misma interfaz se empaqueta como app nativa de iOS con Capacitor (carpeta `ios/`).

```bash
npm run build && npx cap sync ios
npx cap open ios      # abre el proyecto en Xcode (necesita un Mac)
```

En iOS no hay rutas de disco: los estudios se abren desde la app Archivos (también ZIP) o por DICOMweb, y las capturas se guardan con la hoja de compartir. Gestos: pellizcar con dos dedos para zoom y mover, tres dedos para recorrer cortes, doble toque para maximizar.

Cada push compila la app para el simulador de iPad en GitHub Actions (flujo *iOS*) y prueba la versión web con WebKit, el motor de Safari. Las capturas quedan en *Artifacts*.

Para instalarla en un iPad real hace falta una cuenta de Apple Developer y firmar desde Xcode.

## Probar el cliente DICOMweb

Cualquier servidor DICOMweb sirve (Orthanc, dcm4chee, Google Healthcare, Azure…). Para probar rápido, el PACS público de demostración de Orthanc:
`https://orthanc.uclouvain.be/demo/dicom-web` (sin autenticación).

## Atajos

W ventana/nivel · P desplazar · Z zoom · S cortes · M lupa · L longitud · A ángulo · E elipse · R rectángulo · F mano alzada · O sonda · T flecha · I invertir · H/V voltear · Inicio/Esc restablecer · Espacio cine · ↑/↓ corte · ←/→ visor activo · 1–8 presets · Ctrl+T etiquetas · Ctrl+P PACS · Ctrl+S captura.

La carpeta `design/` guarda la propuesta de interfaz.

Aviso: software en desarrollo, no certificado como producto sanitario; no usar para diagnóstico.

## Requisitos en Linux

Electron necesita estas librerías del sistema (Ubuntu 24.04 o posterior):

```bash
sudo apt install libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libgtk-3-0t64 libgbm1 libasound2t64 libxss1 libxtst6
```
