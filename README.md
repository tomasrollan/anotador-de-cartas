# Anotador de cartas

Anotador de puntos para truco, escoba de 15, estratega, chinchón y chancho.

Sitio estático: los archivos están en `public/` y se publican en Cloudflare con `npx wrangler deploy`.
Al publicar una versión nueva, cambiar el número de `VERSION` en `public/sw.js`.

## Club de amigos

`src/worker.js` atiende `/api/` y guarda jugadores e historial en la base D1 `anotador-de-cartas`.
No hay cuentas: el código de 8 letras del club es la llave. Tablas: `clubs`, `players`, `matches`, `limits`.
