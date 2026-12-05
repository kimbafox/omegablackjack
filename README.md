# Blackjack para OMEGANETICS

Este servicio sirve el juego en `/blackjack/`. El blackjack se calcula en el
servidor y **no tiene apuestas ni modifica OmegaCoin**. No conecta a PostgreSQL,
no necesita `DATABASE_URL`, no crea tablas y no recibe contraseñas. El juego y
sus estadísticas se guardan temporalmente en memoria: se pierden al reiniciar.
Al abrir directamente la raíz de este servicio, se redirige a `/blackjack/`.

## Integración obligatoria

El backend de OMEGANETICS debe existir y gestionar el inicio de sesión y las
cookies. En el mismo origen HTTPS, configura un proxy inverso para que:

* `/blackjack` y `/blackjack/*` lleguen a este servicio conservando el prefijo y
  la cabecera `Host` pública.
* `/api/me`, `/api/profile/wallet` y `/login` lleguen **al backend de
  OMEGANETICS**, no al servicio de blackjack.

La cookie de sesión de OMEGANETICS debe ser válida para ese host y para `/api`
(normalmente `Path=/`), con `HttpOnly`, `Secure` y una política `SameSite`
apropiada. El servidor de OMEGANETICS debe validar cada sesión y devolver datos
solo del usuario autenticado, sin aceptar un ID de usuario proporcionado por el
cliente. Sus respuestas privadas deben incluir `Cache-Control: no-store`. El
inicio de sesión debe aceptar `/login?next=%2Fblackjack%2F` y validar `next`
como ruta local para evitar redirecciones externas.

La página llama primero a `GET /api/me`: admite un usuario con `id` o
`{ "user": { "id": "..." } }`; `401`, `403` o `{ "user": null }` indican que
hay que iniciar sesión. Después solicita `GET /api/profile/wallet`, que debe
devolver `{ "balance": "123", "movements": [] }`. Cada movimiento debe incluir
`amount`, `reason` y `created_at`; balance y amount pueden ser números o cadenas
decimales. Si el contrato real difiere, adapta la integración al contrato real;
no uses saldos de prueba como sustituto. Los errores se muestran y no se habilita
el juego desde la página hasta comprobar sesión y billetera.

La ruta de juego no constituye una autorización de cuenta: el juego es público
y sin valor económico, y su cookie es independiente de la de OMEGANETICS.
Bloquear botones en el navegador no protege operaciones sensibles. Para
operaciones futuras con monedas, el servidor autorizado debe validar la sesión
y las reglas, actualizar la billetera y registrar `omega_movements` en una
transacción atómica; nunca confiar en el resultado enviado por el navegador.

## Railway

Sube esta carpeta a un repositorio y crea un servicio Railway desde él. Railway
ejecuta `npm start` y proporciona `PORT`; configura `NODE_ENV=production` para
que la cookie del juego use `Secure`. Configura el proxy anterior y HTTPS en el
dominio compartido. El servicio de OMEGANETICS es el único que debe recibir sus
propias variables de conexión a PostgreSQL; mantenlas privadas en Railway.
Publicar este servicio directamente en un dominio distinto **no comparte la
sesión**. Para dominios distintos se requiere una integración autorizada,
preferiblemente OpenID Connect con Authorization Code y PKCE, gestionada por
ambos backends; no se deben copiar cookies ni tokens privados entre sitios.

## Desarrollo y pruebas

Con Node.js 20 o superior:

```powershell
npm start
npm test
```

El servicio escucha en `0.0.0.0` en `PORT` (3000 por defecto). Para probar la
integración real localmente, utiliza un proxy local que enrute las rutas como
se indica arriba y un backend de OMEGANETICS de desarrollo. Sin ese backend la
página informará del error y no mostrará un saldo ficticio.
