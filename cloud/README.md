# Mi marco en la nube

La dirección de la web pertenece al Worker. Se puede guardar en Safari con **Compartir → Añadir a pantalla de inicio**. Entra con la contraseña familiar. La dirección del marco en la red local puede cambiar.

**Enviar al marco** selecciona una imagen. **Añadir fotos** guarda las imágenes en el álbum y permite enviar la primera. El estado **Pendiente de sincronizar** indica que la selección está guardada. **Recibida por el marco** indica que el dispositivo confirmó la imagen. Si se corta la conexión, al volver se recoge la última selección pendiente. La pantalla tarda unos segundos en refrescarse.

En **Ajustes**, elige los álbumes, la hora de Madrid o el intervalo y el orden. Para dejar una foto fija, desactiva los cambios automáticos en la web. Los controles de red y de firmware siguen en la página local del EE04.

## Arquitectura

- El Worker protege las fotos y los álbumes en D1 mediante una sesión firmada. Los originales locales existentes y los álbumes de la nube son independientes. Se almacena cada pareja de panel comprimido y JPEG. El JPEG editable puede contener zonas fuera del recorte. El administrador de la cuenta puede leer los datos.
- El EE04 abre una conexión WebSocket saliente con TLS a `/events`. Un Durable Object con hibernación envía el estado al autenticarse y al cambiar la selección, el horario o los álbumes. El marco obtiene la imagen pendiente en `/frame` y confirma el ETag tras el refresco. Las reconexiones usan esperas crecientes. Los mensajes de mantenimiento de la conexión no descargan imágenes.
- El reloj del marco activa cada cambio programado. Mientras siga encendido y tenga el horario en memoria, si falla la petición puede elegir una imagen local que coincida con una de las primeras 48 fotos activas del último listado. La coincidencia usa un prefijo del resumen de los bytes del panel. Si no encuentra una copia, conserva la imagen. Los cambios remotos requieren servicio. Tras un reinicio hace falta conexión para recuperar el horario.
- Mantén el marco en una red privada de confianza. Su API local puede mostrar la configuración y la clave del dispositivo. No publiques esa API ni abras puertos en el router.

## Compilación y pruebas

Desde la raíz, con Node 24, las dependencias de Canvas para el sistema y Python 3, ejecuta los comandos siguientes. Las pruebas utilizan datos sintéticos.

```sh
(cd webapp && npm ci && npm run build && npx --no-install playwright install chromium webkit)
node cloud/ui/build.mjs
node --test --test-concurrency=1 cloud/*.test.mjs cloud/ui/*.test.mjs
python3 -B -m unittest discover -s scripts/album_export
make test-host
make test-scripts
```

## Despliegue

El [flujo de la web](../.github/workflows/mi-marco-cloud.yml) prueba los cambios de la interfaz y del servicio en `main`. El trabajo de despliegue usa únicamente los archivos compilados y los módulos del Worker. Usa los secretos de Actions `CLOUDFLARE_API_TOKEN` (edición de este Worker), `CLOUDFLARE_ACCOUNT_ID` y `MI_MARCO_D1_ID`. El flujo conserva los secretos del Worker y los datos. No ejecuta migraciones de fotos ni instala firmware. La publicación del firmware tiene su propio [flujo](../.github/workflows/mi-marco.yml).

Al preparar una instancia nueva, crea una base D1, aplica `cloud/schema.sql` y usa `wrangler.toml` como plantilla. Sustituye el identificador de ejemplo solo en la copia privada `wrangler.live.toml`. Configura en Cloudflare `FAMILY_CODE` con una contraseña larga y exclusiva y genera dos secretos independientes de alta entropía de al menos 40 caracteres para `SESSION_KEY` y `FRAME_TOKEN`. No los incluyas en el código, en los registros ni en los comandos del historial.

Para importar una colección, revisa [la exportación local](../scripts/album_export/README.md). El importador admite `--verify-only` para comparar el contenido y `--select-current` para incluir la selección. Los conflictos detienen la importación. Conserva una copia privada antes de modificar el dispositivo.

En el EE04 con esta versión, configura una sola fuente URL con la dirección `https://mi-marco.<subdominio>.workers.dev/frame` y el token del dispositivo. Deja desactivados el reposo profundo, la descarga al álbum y la gestión remota de la configuración. Deja vacías las cabeceras personalizadas. La rotación de la **configuración local** debe estar activa para conectar el servicio. El firmware reconoce esta fuente y sustituye el temporizador local por las órdenes de la nube. Elige la frecuencia de las fotos en la **web de la nube**. Al volver al modo de almacenamiento local se desconecta el servicio.
