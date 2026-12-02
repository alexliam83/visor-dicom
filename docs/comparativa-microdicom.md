# Comparativa con MicroDicom

Fuente: resumen del manual de MicroDicom 2026.3 y de su historial de versiones hasta la 2026.5 (noviembre de 2026), obtenidos a través de un buscador. La web de MicroDicom no se pudo leer directamente, así que puede faltar algún detalle fino.

Estado del Visor DICOM a fecha 2 de diciembre de 2026.

| Área | Función de MicroDicom | Visor DICOM |
|---|---|---|
| Abrir | Archivos DICOM, carpetas, CD/DVD | Sí |
| Abrir | DICOMDIR | Parcial: se abre la carpeta y se escanean todos los archivos; no se lee el índice DICOMDIR |
| Abrir | ZIP | Sí, también ZIP dentro de ZIP |
| Abrir | ZIP con contraseña | No |
| Abrir | JPEG, PNG, TIFF y otras imágenes normales | No |
| Abrir | Arrastrar a la ventana, doble clic en el explorador | Arrastrar: sí. Doble clic: asociación `.dcm` en el instalador, sin probar |
| Base de datos | Base de datos local de estudios importados | No: los estudios se olvidan al cerrar |
| Visualización | Ventana/nivel con presets, zoom, desplazar, rotar, voltear, invertir, cine | Sí |
| Visualización | Ventana/nivel por región (ROI W/L) | No (Cornerstone lo trae: `WindowLevelRegionTool`) |
| Visualización | Comparar estudios distintos en pantalla dividida | Sí: arrastrando series de varios estudios a la rejilla |
| Visualización | Cursor 3D / localizador entre series | Parcial: cruz en MPR; falta en la rejilla |
| Visualización | Ocultar zonas de la imagen | No |
| Medidas | Distancia, ángulo, Cobb, elipse, mano alzada, flecha | Sí |
| Medidas | Texto libre | Parcial: solo con flecha |
| Medidas | Etiquetado de columna | No |
| Medidas | Densidad en HU | Sí (sonda y ROI) |
| Medidas | SUVbw en PET (y ventana en SUV) | No: el PET se muestra en valores crudos |
| 3D | MPR | Sí |
| 3D | MIP / MinIP / media en MPR | MIP y MinIP: sí. Media: no |
| 3D | Volumen 3D con presets y barra de herramientas | Sí, sin verificar con GPU real |
| 3D | Fusión PET/TC (también en 3D) | No |
| 3D | Quitar la mesa del TC | No |
| 3D | Exportar modelo STL | No |
| Exportar | JPEG, PNG, TIFF, BMP | Solo PNG |
| Exportar | Vídeo MP4, AVI, WMV | No |
| Exportar | Etiquetas a texto, CSV, JSON | Texto y JSON: sí. CSV: no |
| Exportar | Imagen normal → DICOM | No |
| Exportar | DICOM monocromo | No |
| Exportar | Captura de pantalla o de una selección | Parcial: captura del visor activo |
| Anonimizar | Anonimizador DICOM | No |
| Etiquetas | Visor de etiquetas | Sí: búsqueda, secuencias, privadas, cambios entre cortes |
| Etiquetas | Editor de etiquetas y favoritas | No |
| Red | DICOMweb: QIDO-RS, WADO-RS, STOW-RS | Sí |
| Red | DIMSE: C-ECHO, C-FIND, C-MOVE, C-GET, C-STORE | No |
| Red | Configuración de nodos DICOM | Solo servidores DICOMweb |
| Opciones | Vista de inicio y preferencias | Solo el tema |
| Idiomas | 44 idiomas, también de derecha a izquierda | Solo español |

## Propuesta de orden

1. **DIMSE (C-ECHO, C-FIND, C-MOVE/C-GET, C-STORE)**: la mayoría de los PACS de hospital todavía no tienen DICOMweb.
2. **Base de datos local**: que los estudios abiertos o descargados sigan ahí al reabrir la app.
3. **Anonimizador y exportación** a JPEG/TIFF, vídeo MP4 y DICOMDIR o CD con visor.
4. **PET**: SUVbw, ventana en SUV y fusión PET/TC.
5. **Medidas pendientes**: texto libre, etiquetado de columna, W/L por región, cursor 3D en la rejilla, MPR en modo media.
6. **Editor de etiquetas**, CSV, imagen normal → DICOM.
7. **3D avanzado**: quitar la mesa, exportar STL.
8. **Preferencias e idiomas**.

## Limitaciones de decodificación conocidas

Probado con 167 archivos reales: se decodifican 155. Fallan solo formatos poco habituales:
- datos de 32 bits en RLE o big endian;
- segmentaciones de 1 bit en RLE, big endian o con la compresión Deflate por fotograma;
- un mapa paramétrico en coma flotante de 64 bits.
