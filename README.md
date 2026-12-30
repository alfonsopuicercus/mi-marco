# Mi marco

Marco de fotos de tinta electrónica en español para **Seeed Studio XIAO ePaper Display Board EE04, ESP32-S3 y Spectra 6 de 7,3 pulgadas (800 × 480)**. La página y el editor se ejecutan en el marco y en el navegador del teléfono. Una vez configurado el wifi, funciona sin ordenador y sin una aplicación de pago.

## Acceso desde fuera de casa

La [web opcional en Cloudflare](cloud/README.md) ofrece una dirección fija con contraseña y una copia de los álbumes. El marco recibe los cambios por una conexión saliente. Puedes seguir usando la página local en la red de casa.

## Uso en el iPhone

Abre [Mi marco](http://photoframe.local/) en Safari desde la misma red wifi. Puedes usar Compartir → Añadir a pantalla de inicio.

- **Añadir fotos** permite elegir varias. Ajusta cada foto con **Encuadre** y **Ajustar el recorte**. Avanza con **Siguiente** y vuelve con **Anterior**. La vista previa aproxima las seis tintas del panel. Guarda el lote cuando hayas revisado la última foto.
- **Aplicar a todas** pide confirmación antes de copiar el encuadre actual a todo el lote, incluidos los recortes anteriores. Después, cada foto se puede volver a ajustar por separado.
- **Editar foto y color** abre el editor individual con controles de luz, color y recorte. El cargador rápido usa los ajustes de procesamiento guardados en el marco.
- **Álbumes** permite elegir una foto para mostrarla, fijarla o eliminarla. **Eliminar del álbum → Eliminar foto** borra la copia de ese álbum. La pantalla puede conservar la imagen hasta el próximo cambio. El original del teléfono y las demás copias se mantienen.
- **Álbumes → foto → Editar foto** abre la imagen guardada. Elige **Entera**, **Rellenar** o **Manual** y abre **Ajustar luz y color**. **Guardar copia** conserva las dos versiones. **Guardar cambios → Sustituir foto** comprueba la copia nueva antes de borrar la anterior. Necesita espacio temporal para ambas. Al terminar, pulsa **Mostrar ahora** si quieres actualizar la pantalla.
- **Conservar foto editable** está activado de forma predeterminada. Guarda en el marco una imagen reducida de hasta 1000 píxeles de lado y 150 KiB, con los ajustes y las zonas fuera del recorte. Cualquier persona que tenga acceso al álbum puede recuperar esas zonas. Desmarca la casilla si solo quieres guardar la parte visible. En fotos antiguas solo se puede trabajar a partir del recorte guardado, con menos detalle.
- **Ajustes** permite seleccionar álbumes, orden aleatorio o secuencial y horario diario o intervalo fijo.

## Botones del EE04

- **KEY1**, junto al USB-C, avanza una foto. **KEY2**, justo a su lado, vuelve a la anterior incluso en orden aleatorio. Pulsa una vez y suelta. Espera a que termine el refresco antes de volver a pulsar.
- El marco recuerda hasta 16 fotos de los álbumes, incluida la actual. Al retroceder, **KEY1** o **Siguiente** recorre de nuevo esas fotos. Si no queda ninguna anterior, **KEY2** deja la pantalla como está. Se omiten las fotos borradas y los álbumes desactivados.
- El historial empieza con la foto del álbum que está en pantalla al arrancar. Se conserva en reposo y se reinicia al cortar la alimentación o reiniciar la placa. Los botones funcionan con el cambio automático desactivado.

## Actualización por wifi

En **Ajustes → Actualizar Mi marco → Buscar**, el marco consulta la [última versión](https://github.com/alfonsopuicercus/mi-marco/releases/latest) por internet. Pulsa **Instalar** cuando estés listo. Mantén el marco enchufado y espera a que se reinicie antes de recargar la página. Deja desactivada la actualización automática si prefieres decidir cuándo instalar.

Una versión anterior a `v2.26.0-marco.5` puede apuntar al proyecto original. Para migrar desde una versión compatible con las mismas particiones, descarga **esp32-photoframe-seeedstudio_xiao_ee04.bin** desde [Versiones](https://github.com/alfonsopuicercus/mi-marco/releases). Tras guardar una copia privada del dispositivo, usa **Todos los ajustes → Instalar desde un archivo**. Este archivo contiene únicamente la aplicación para la ranura OTA. La instalación inicial de una placa vacía requiere también el cargador y las particiones.

El marco comprueba la URL del repositorio, placa, versión, tamaño y SHA-256 del archivo contra los datos de GitHub recibidos por HTTPS. La versión anterior queda como respaldo durante el arranque de prueba. La comprobación de salud dura cinco minutos. El origen de confianza es la cuenta del repositorio y su flujo de publicación. Protege el acceso a la cuenta y revisa los cambios antes de incorporarlos a `main`.

## Desarrollo

El código procede de [ESP32 PhotoFrame v2.26.0](https://github.com/aitjcize/esp32-photoframe/tree/4a1a3b9b6fcfca4a9a710a3ea800f2b327267212) de Wei-Ning Huang. Conserva su [licencia MIT](LICENSE) y la [documentación original](README.upstream.md). Las descargas de firmware del proyecto original sustituyen esta versión en español.

| Ruta | Contenido |
| --- | --- |
| `marco/app.js`, `marco/page.html` | Inicio, importación, álbumes y horarios |
| `webapp/src-es/` | Editor y ajustes avanzados en español |
| `webapp/src/` | Interfaz original y componentes comunes |
| `main/` | Servidor, pantalla, rotación y actualización |
| [Flujo de publicación](.github/workflows/mi-marco.yml) | Entorno de compilación, pruebas y publicación para EE04 |

Con Node 22 y las dependencias de desarrollo de Canvas instaladas, ejecuta desde la raíz del proyecto los siguientes comandos. Las pruebas del navegador usan un marco simulado.

```sh
(cd webapp && npm ci && npm test && npm run build && npx playwright install chromium webkit)
node marco/build.mjs
node --test --test-concurrency=1 marco/*.test.mjs
MARCO_WEBKIT=1 node --test --test-concurrency=1 marco/*.test.mjs
make test-host
make check-tla
```

Regenera `marco/index.html` con `node marco/build.mjs` después de cambiar la página. Prueba los cambios en una rama antes de fusionarla. Al subir cambios de firmware a `main`, [GitHub Actions](https://github.com/alfonsopuicercus/mi-marco/actions) compila la aplicación con ESP-IDF, ejecuta las pruebas y publica una versión si se cumplen las comprobaciones. La marca `[no firmware release]` ejecuta las comprobaciones sin publicar el binario. El número de compilación es el número de ejecución del flujo más cinco. Una ejecución fallida puede dejar un salto en la numeración. Para volver a una versión del código, revierte el cambio en un nuevo commit de `main` y deja que se genere una versión superior.

La compilación usa archivos del repositorio. Mantén fuera de Git las copias completas de la memoria flash, fotos personales, contraseñas y ajustes privados. Usa el marco solo dentro de una red de confianza.
